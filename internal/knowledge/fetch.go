// Package knowledge reads user-selected documents and Git snapshots as data.
package knowledge

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html"
)

type Document struct{ Title, Path, Text string }
type Snapshot struct {
	Version   string
	Documents []Document
	Skipped   int
}

const maxFile = 8 << 20

// Only use the Git SSH transport for explicit git@host:owner/repository links.
var sshRepo = regexp.MustCompile(`^git@[A-Za-z0-9][a-zA-Z0-9.-]*:[a-zA-Z0-9_.-]+(/[a-zA-Z0-9_.-]+)+$`)
var gitPath = regexp.MustCompile(`^/[a-zA-Z0-9_.-]+(/[a-zA-Z0-9_.-]+)+$`)

func larkHost(u *url.URL) bool {
	host := "." + strings.ToLower(u.Hostname())
	return (strings.HasSuffix(host, ".feishu.cn") || strings.HasSuffix(host, ".larksuite.com") || strings.HasSuffix(host, ".larkoffice.com") || strings.HasSuffix(host, ".doubao.com"))
}
func lark(u *url.URL) bool {
	return larkHost(u) && (strings.HasPrefix(u.Path, "/docx/") || strings.HasPrefix(u.Path, "/wiki/"))
}

func Normalize(link, kind string) (string, string, error) {
	link = strings.TrimSpace(link)
	if kind == "codebase" || kind == "codebase_repo" {
		return normalizeCodebase(link, kind)
	}
	if kind == "lark" || kind == "lark_dir" {
		u, err := url.Parse(link)
		if err != nil || len(link) > 1500 || u.Scheme != "https" || u.User != nil || u.Port() != "" || !larkHost(u) {
			return "", "", errors.New("请粘贴飞书 HTTPS 链接")
		}
		u.Host = strings.ToLower(u.Host)
		u.Path = strings.TrimSuffix(u.Path, "/")
		u.RawPath = ""
		u.RawQuery = ""
		u.Fragment = ""
		u.ForceQuery = false
		folder := strings.HasPrefix(u.Path, "/drive/folder/") && strings.Count(u.Path, "/") == 3
		if !tokenPattern.MatchString(path.Base(u.Path)) || !(lark(u) && strings.Count(u.Path, "/") == 2 || kind == "lark_dir" && folder) {
			return "", "", errors.New("单篇支持飞书 docx 或 Wiki，目录支持 Wiki 节点或云盘文件夹")
		}
		if kind == "lark" {
			kind = "doc"
		}
		return u.String(), kind, nil
	}
	bad := errors.New("请使用不含凭证的 HTTPS 文档、Git 仓库链接、git@ 地址或本机 Git 仓库绝对路径")
	if len(link) > 1500 || link == "" || strings.ContainsAny(link, "\r\n\x00") || kind != "" && kind != "auto" && kind != "git" && kind != "doc" {
		return "", "", bad
	}
	if sshRepo.MatchString(link) && !strings.Contains(link, "..") {
		return link, "git", nil
	}
	if filepath.IsAbs(link) && !strings.HasPrefix(link, "//") {
		return filepath.Clean(link), "git", nil
	}
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || u.Port() != "" && u.Port() != "443" {
		return "", "", bad
	}
	u.Host = strings.ToLower(u.Host)
	u.Fragment = ""
	params, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return "", "", bad
	}
	for k := range params {
		if strings.Contains(strings.ToLower(k), "token") || strings.Contains(strings.ToLower(k), "secret") || strings.Contains(strings.ToLower(k), "signature") || strings.EqualFold(k, "sign") || strings.EqualFold(k, "auth") || strings.Contains(strings.ToLower(k), "password") || strings.HasSuffix(strings.ToLower(k), "key") {
			return "", "", bad
		}
	}
	if lark(u) {
		u.RawQuery = ""
		return u.String(), "doc", nil
	}
	trimmed := strings.TrimSuffix(u.Path, "/")
	if kind == "git" || kind != "doc" && (strings.HasSuffix(trimmed, ".git") || strings.Count(trimmed, "/") == 2 && (u.Host == "github.com" || u.Host == "gitlab.com" || strings.HasPrefix(u.Host, "code.") || strings.HasPrefix(u.Host, "git."))) {
		if !gitPath.MatchString(trimmed) || strings.Contains(trimmed, "..") || u.RawQuery != "" {
			return "", "", bad
		}
		u.Path = trimmed
		u.RawPath = ""
		return u.String(), "git", nil
	}
	if u.Host == "github.com" && strings.Contains(u.Path, "/blob/") {
		u.Host = "raw.githubusercontent.com"
		u.Path = strings.Replace(u.Path, "/blob/", "/", 1)
		u.RawPath = ""
	}
	return u.String(), "doc", nil
}

func Fetch(ctx context.Context, link, kind string) (Snapshot, error) {
	link, kind, err := Normalize(link, kind)
	if err != nil {
		return Snapshot{}, err
	}
	if kind == "codebase_repo" {
		return fetchCodebase(ctx, link)
	}
	if IsScope(kind) {
		return Snapshot{}, errors.New("需先展开目录或仓库列表")
	}
	if kind == "git" {
		return repository(ctx, link)
	}
	u, _ := url.Parse(link)
	if lark(u) {
		return fetchLark(ctx, link)
	}
	return fetchWeb(ctx, u)
}

func publicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
		return false
	}
	for _, p := range []string{"100.64.0.0/10", "0.0.0.0/8", "198.18.0.0/15", "240.0.0.0/4", "64:ff9b::/96", "2002::/16"} {
		if netip.MustParsePrefix(p).Contains(ip) {
			return false
		}
	}
	return true
}

func fetchWeb(ctx context.Context, u *url.URL) (Snapshot, error) {
	// Resolve and check the actual dial target on every redirect.
	tr := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil || port != "443" {
			return nil, errors.New("仅允许 HTTPS")
		}
		ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
		if err != nil {
			return nil, err
		}
		dial := net.Dialer{Timeout: 6 * time.Second}
		for _, ip := range ips {
			if publicIP(ip) {
				c, e := dial.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if e == nil {
					return c, nil
				}
			}
		}
		return nil, errors.New("无法访问公网地址")
	}}
	client := http.Client{Transport: tr, Timeout: 35 * time.Second, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 4 || r.URL.Scheme != "https" || r.URL.User != nil {
			return errors.New("重定向无效")
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return Snapshot{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return Snapshot{}, errors.New("无法访问网页，请检查公网 HTTPS 地址或改用飞书链接")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return Snapshot{}, fmt.Errorf("文档读取失败 HTTP %d", resp.StatusCode)
	}
	body, err := limited(resp.Body, maxFile)
	if err != nil {
		return Snapshot{}, err
	}
	doc, err := parseDocument(ctx, body, resp.Header.Get("Content-Type"), path.Base(u.Path))
	if err != nil {
		return Snapshot{}, err
	}
	return Snapshot{Documents: []Document{doc}}, nil
}

func limited(r io.Reader, n int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, n+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > n {
		return nil, errors.New("文档过大，请拆分后再导入")
	}
	return b, nil
}

func parseDocument(ctx context.Context, body []byte, ct, title string) (d Document, err error) {
	d.Title = title
	switch {
	case bytes.HasPrefix(body, []byte("%PDF")):
		cmd := exec.CommandContext(ctx, "pdftotext", "-layout", "-", "-")
		cmd.Stdin = bytes.NewReader(body)
		b, e := output(cmd, maxFile)
		if e != nil {
			return d, errors.New("PDF 需要本机 pdftotext，且必须含可提取文字")
		}
		d.Text = string(b)
	case strings.HasSuffix(strings.ToLower(title), ".docx") || strings.Contains(ct, "wordprocessingml"):
		d.Text, err = wordText(body)
	case strings.Contains(ct, "text/html") || strings.HasPrefix(http.DetectContentType(body), "text/html"):
		d.Title, d.Text, err = webText(body, title)
	case strings.HasPrefix(ct, "text/") || strings.HasPrefix(http.DetectContentType(body), "text/plain"):
		d.Text = string(body)
	default:
		return d, errors.New("无法解析此格式，请提供 HTML、Markdown、TXT、DOCX 或文字 PDF")
	}
	if err != nil {
		return d, err
	}
	if strings.ContainsRune(d.Text, 0) || !utf8.ValidString(d.Text) || strings.TrimSpace(d.Text) == "" {
		return d, errors.New("未读取到 UTF-8 正文，请检查登录状态或提供文字版文档")
	}
	return d, nil
}

func webText(b []byte, title string) (string, string, error) {
	root, err := html.Parse(bytes.NewReader(b))
	if err != nil {
		return "", "", err
	}
	var main, article *html.Node
	var find func(*html.Node)
	find = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.Data {
			case "title":
				if n.FirstChild != nil {
					title = n.FirstChild.Data
				}
			case "main":
				main = n
			case "article":
				if article == nil {
					article = n
				}
			case "input":
				for _, a := range n.Attr {
					if a.Key == "type" && a.Val == "password" {
						err = errors.New("页面要求登录，请提供可读取的正文链接")
					}
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			find(c)
		}
	}
	find(root)
	if err != nil {
		return "", "", err
	}
	if main != nil {
		root = main
	} else if article != nil {
		root = article
	}
	var buf strings.Builder
	var read func(*html.Node)
	read = func(n *html.Node) {
		if n.Type == html.TextNode {
			buf.WriteString(n.Data)
			return
		}
		if n.Type == html.ElementNode {
			switch n.Data {
			case "head", "script", "style", "noscript", "nav", "footer", "aside", "svg", "template", "form", "iframe":
				return
			case "h1", "h2", "h3", "h4", "h5", "h6":
				buf.WriteString("\n" + strings.Repeat("#", int(n.Data[1]-'0')) + " ")
				defer buf.WriteByte('\n')
			case "p", "div", "br", "li", "tr", "pre", "section":
				buf.WriteByte('\n')
				defer buf.WriteByte('\n')
			case "td", "th":
				buf.WriteByte(' ')
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			read(c)
		}
	}
	read(root)
	return title, buf.String(), nil
}

func wordText(b []byte) (string, error) {
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return "", err
	}
	for _, f := range z.File {
		if f.Name != "word/document.xml" {
			continue
		}
		r, err := f.Open()
		if err != nil {
			return "", err
		}
		defer r.Close()
		dec := xml.NewDecoder(io.LimitReader(r, 16<<20))
		var s strings.Builder
		for {
			t, e := dec.Token()
			if e == io.EOF {
				return s.String(), nil
			}
			if e != nil {
				return "", e
			}
			switch n := t.(type) {
			case xml.StartElement:
				if n.Name.Local == "t" {
					var str string
					if e = dec.DecodeElement(&str, &n); e != nil {
						return "", e
					}
					s.WriteString(str)
				}
			case xml.EndElement:
				if n.Name.Local == "p" {
					s.WriteByte('\n')
				}
			}
		}
	}
	return "", errors.New("缺少 Word 正文")
}

func output(c *exec.Cmd, limit int64) ([]byte, error) {
	c.WaitDelay = 3 * time.Second
	pipe, err := c.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = c.Start(); err != nil {
		return nil, err
	}
	b, err := limited(pipe, limit)
	if err != nil {
		_ = c.Process.Kill()
	}
	if e := c.Wait(); err == nil {
		err = e
	}
	return b, err
}
func fetchLark(ctx context.Context, link string) (Snapshot, error) {
	var r struct {
		Document struct {
			Content  string
			Revision int64 `json:"revision_id"`
		}
		Markdown, Title string
	}
	if err := larkCommand(ctx, &r, "docs", "+fetch", "--doc", link, "--doc-format", "markdown"); err != nil {
		return Snapshot{}, err
	}
	text := r.Document.Content
	if text == "" {
		text = r.Markdown
	}
	if len(text) > maxFile {
		return Snapshot{}, errors.New("飞书文档过大，请拆分后再导入")
	}
	if strings.TrimSpace(text) == "" {
		return Snapshot{}, errors.New("飞书文档无正文或没有阅读权限")
	}
	return Snapshot{Version: fmt.Sprint(r.Document.Revision), Documents: []Document{{Title: r.Title, Text: text}}}, nil
}

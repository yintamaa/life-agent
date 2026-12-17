package knowledge

import (
	"archive/zip"
	"bytes"
	"context"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestLibraryGit(t *testing.T) {
	d := t.TempDir()
	run := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = d
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v", b, err)
		}
	}
	run("init", "-q")
	write := func(file, s string) {
		if err := os.WriteFile(filepath.Join(d, file), []byte(s), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("README.md", "# 安装\n稳定版\n## 使用\n示例")
	write(".env", "never-index")
	write("main.go", "never-index")
	run("add", "-f", ".")
	run("-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "init")
	write("README.md", "never-index")
	s, err := Fetch(context.Background(), d, "auto")
	if err != nil || s.Version == "" {
		t.Fatal(err)
	}
	p, err := Split(s)
	if err != nil || len(p) != 3 || p[0].Topic != "安装与交付" || p[0].Text != "稳定版" || !strings.Contains(p[2].Text, "main.go") {
		t.Fatal(p, err)
	}
	for _, part := range p {
		if strings.Contains(part.Text, "never-index") {
			t.Fatal(part)
		}
	}
}

func TestLibraryDocs(t *testing.T) {
	for _, link := range []string{"https://github.com/org/project", "git@code.example.org:org/team/project.git", "https://example.org/team/abc.git"} {
		if _, kind, e := Normalize(link, ""); kind != "git" || e != nil {
			t.Fatal(link, e)
		}
	}
	for _, link := range []string{"https://person:pw@example.org/doc", "file:///etc/passwd", "http://foo.bar", "https://example.org/doc?access_token=abc", "git@-foo:x/y"} {
		if _, _, e := Normalize(link, "auto"); e == nil {
			t.Fatal(link)
		}
	}
	for _, ip := range []string{"::1", "127.0.0.1", "169.254.1.1", "::ffff:10.0.0.1", "100.64.0.1"} {
		if publicIP(netip.MustParseAddr(ip)) {
			t.Fatal(ip)
		}
	}
	ctx := context.Background()
	doc, err := parseDocument(ctx, []byte("<title>手册</title><aside>无关</aside><main><h2>部署</h2><script>无关</script><p>分阶段发布</p></main>"), "text/html", "")
	if err != nil || doc.Title != "手册" || !strings.Contains(doc.Text, "部署") || strings.Contains(doc.Text, "无关") {
		t.Fatal(doc, err)
	}
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	f, _ := z.Create("word/document.xml")
	f.Write([]byte("<w:p><w:t>文档测试</w:t></w:p>"))
	z.Close()
	doc, err = parseDocument(ctx, buf.Bytes(), "", "test.docx")
	if err != nil || strings.TrimSpace(doc.Text) != "文档测试" {
		t.Fatal(doc, err)
	}
	d := t.TempDir()
	if err = os.WriteFile(filepath.Join(d, "lark-cli"), []byte("#!/bin/sh\n"+`test "$2" = "+fetch" && printf '%s\n' '{"data":{"document":{"revision_id":22,"content":"# 接口说明\n长文测试"}}}'`), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", d)
	s, err := Fetch(ctx, "https://team.feishu.cn/wiki/test?from=copy", "auto")
	if err != nil || s.Version != "22" || !strings.Contains(s.Documents[0].Text, "长文测试") {
		t.Fatal(s, err)
	}
	p, err := Split(Snapshot{Documents: []Document{{Text: "# 并发\n" + strings.Repeat("中文a", 4000)}}})
	if err != nil || len(p) < 4 {
		t.Fatal(err, len(p))
	}
	for _, part := range p {
		if !utf8.ValidString(part.Text) {
			t.Fatal("broken utf8")
		}
	}
}

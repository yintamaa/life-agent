package dialog

import (
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
)

// Image references are checked against a single stored reply, never a
// concatenated transcript. Support inline destinations, including angle
// brackets, percent escapes, parenthesized file names and optional titles.
var imageLink = regexp.MustCompile(`\[[^\]\r\n]*\]\([ \t]*(?:<([^<>\r\n]+)>|((?:[^\s()<>]|\([^()\s]*\))+))(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'))?[ \t]*\)`)
var inlineCode = regexp.MustCompile("`+[^`]*`+")

// ReferencesImage only matches a destination, never a loose path in prose.
// A link shown as a code example does not grant access to the file.
func ReferencesImage(text, ref string) bool {
	if !imageName(ref) || !strings.Contains(text, ref) {
		return false
	}
	var fence string
	for line := range strings.SplitSeq(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if fence != "" {
			if strings.HasPrefix(trimmed, fence) && strings.Trim(trimmed, fence[:1]) == "" {
				fence = ""
			}
			continue
		}
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			fence = trimmed[:len(trimmed)-len(strings.TrimLeft(trimmed, trimmed[:1]))]
			continue
		}
		if !strings.Contains(line, ref) || strings.HasPrefix(line, "    ") || strings.HasPrefix(line, "\t") {
			continue
		}
		if strings.Contains(line, "`") {
			line = inlineCode.ReplaceAllString(line, "")
		}
		for _, parts := range imageLink.FindAllStringSubmatch(line, -1) {
			if parts[1] == ref || parts[2] == ref {
				return true
			}
		}
	}
	return false
}

func imageName(name string) bool {
	if len(name) > 2048 || strings.ContainsAny(name, ":\\?#") || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return false
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return true
	}
	return false
}

const MaxImageBytes = 12 << 20

var ErrImage = errors.New("图片不存在或不允许预览")

// ImageType also validates responses returned by a different machine.
func ImageType(data []byte) string {
	if len(data) <= MaxImageBytes {
		switch mime := http.DetectContentType(data); mime {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
			return mime
		}
	}
	return ""
}

// ReadImage reads a regular raster image in an already authorized directory.
// Callers must establish the directory independently of the Markdown.
func ReadImage(dir, ref string) ([]byte, error) {
	name, err := url.PathUnescape(ref)
	if err != nil || !imageName(name) || !filepath.IsAbs(dir) || filepath.Dir(dir) == dir {
		return nil, ErrImage
	}
	if filepath.IsAbs(name) {
		name = strings.TrimPrefix(name, dir+string(filepath.Separator))
	}
	name = strings.TrimPrefix(name, "./")
	if !fs.ValidPath(name) || !filepath.IsLocal(name) {
		return nil, ErrImage
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, ErrImage
	}
	defer root.Close()
	var path string
	for part := range strings.SplitSeq(name, "/") {
		if strings.HasPrefix(part, ".") {
			return nil, ErrImage
		}
		path = filepath.Join(path, part)
		fi, err := root.Lstat(path)
		if err != nil || fi.Mode()&os.ModeSymlink != 0 {
			return nil, ErrImage
		}
		if path == filepath.FromSlash(name) && (!fi.Mode().IsRegular() || fi.Size() > MaxImageBytes) {
			return nil, ErrImage
		}
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, ErrImage
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > MaxImageBytes {
		return nil, ErrImage
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxImageBytes+1))
	if err != nil || ImageType(data) == "" {
		return nil, ErrImage
	}
	return data, nil
}

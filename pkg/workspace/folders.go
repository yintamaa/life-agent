package workspace

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Folder describes the actual directory on the executing computer. A
// container can hold projects but cannot itself be registered as a project.
type Folder struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	Container bool   `json:"container,omitempty"`
}

type Page struct {
	Folder
	Parent  string   `json:"parent"`
	Folders []Folder `json:"folders"`
	Next    string   `json:"next,omitempty"`
}

// Folders accepts canonical absolute roots from its host. Clients only send
// back paths already displayed. Resolve against the live allowlist on every
// call, including after a config change, instead of trusting a previous list.
type Folders struct {
	Roots []Folder
	// Protected trees, e.g. application state. A dedicated container inside
	// one is usable only through that explicit root.
	Protected []string
}

var (
	errFolder = errors.New("文件夹不可用，请返回上一级或刷新电脑上的项目目录")
	errScope  = errors.New("请选择这台电脑已开放的项目目录")
)

func childName(name string) bool {
	return ValidName(name) && !strings.HasPrefix(name, ".") && !strings.HasSuffix(name, ".") &&
		!strings.ContainsAny(name, `:<>|"?*`) && filepath.IsLocal(name)
}

func inside(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && filepath.IsLocal(rel)
}

func (f Folders) protected(root Folder, path string) bool {
	for _, dir := range f.Protected {
		if root.Container && inside(dir, root.Path) {
			continue
		}
		// A differently cased path may refer to the same state directory on
		// case-insensitive volumes. Exclude that spelling on every platform.
		if inside(strings.ToLower(dir), strings.ToLower(path)) {
			return true
		}
	}
	return false
}

func (f Folders) open(path string) (*os.Root, Folder, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || !plain(path) {
		return nil, Folder{}, errScope
	}
	var root Folder
	for _, candidate := range f.Roots {
		if inside(candidate.Path, path) && len(candidate.Path) > len(root.Path) {
			root = candidate
		}
	}
	if root.Path == "" || f.protected(root, path) {
		return nil, Folder{}, errScope
	}
	rel, err := filepath.Rel(root.Path, path)
	if err != nil || filepath.Join(root.Path, rel) != path {
		return nil, Folder{}, errScope
	}
	canonical, err := filepath.EvalSymlinks(root.Path)
	if err != nil || canonical != root.Path {
		return nil, Folder{}, errFolder
	}
	// Match the actual protected directory as well, including volume-
	// specific Unicode normalization and aliases.
	for _, protected := range f.Protected {
		if root.Container && inside(protected, root.Path) {
			continue
		}
		state, err := os.Stat(protected)
		if err != nil {
			return nil, Folder{}, errFolder
		}
		for parent := path; ; parent = filepath.Dir(parent) {
			info, err := os.Lstat(parent)
			if err != nil || os.SameFile(info, state) {
				return nil, Folder{}, errScope
			}
			if filepath.Dir(parent) == parent {
				break
			}
		}
	}
	dir, err := os.OpenRoot(root.Path)
	if err != nil {
		return nil, Folder{}, errFolder
	}
	if rel == "." {
		return dir, root, nil
	}
	for _, name := range strings.Split(rel, string(filepath.Separator)) {
		if !childName(name) {
			dir.Close()
			return nil, Folder{}, errScope
		}
		info, err := dir.Lstat(name)
		if err != nil || !info.IsDir() {
			dir.Close()
			return nil, Folder{}, errFolder
		}
		next, err := dir.OpenRoot(name)
		dir.Close()
		if err != nil {
			return nil, Folder{}, errFolder
		}
		dir = next
	}
	if canonical, err := filepath.EvalSymlinks(path); err != nil || canonical != path {
		dir.Close()
		return nil, Folder{}, errFolder
	}
	return dir, root, nil
}

const pageSize = 100

// Browse returns one level, never file names or contents. An empty path
// lists project roots. Keep at most one page plus a lookahead in memory.
func (f Folders) Browse(ctx context.Context, path, after string) (Page, error) {
	out := Page{Folders: []Folder{}}
	if path == "" {
		for _, root := range f.Roots {
			if dir, _, err := f.open(root.Path); err == nil {
				dir.Close()
				out.Folders = append(out.Folders, root)
			}
		}
		return out, ctx.Err()
	}
	dir, root, err := f.open(path)
	if err != nil {
		return Page{}, err
	}
	defer dir.Close()
	out.Folder = root
	if path != root.Path {
		out.Folder = Folder{Name: filepath.Base(path), Path: path}
		out.Parent = filepath.Dir(path)
	}
	list, err := dir.Open(".")
	if err != nil {
		return Page{}, errFolder
	}
	defer list.Close()
	for {
		if err := ctx.Err(); err != nil {
			return Page{}, err
		}
		batch, err := list.ReadDir(128)
		if err == io.EOF {
			break
		}
		if err != nil {
			return Page{}, errFolder
		}
		for _, entry := range batch {
			name := entry.Name()
			if !entry.IsDir() || name <= after || !childName(name) {
				continue
			}
			child := filepath.Join(path, name)
			if f.protected(root, child) {
				continue
			}
			index, _ := slices.BinarySearchFunc(out.Folders, name, func(item Folder, name string) int {
				return strings.Compare(item.Name, name)
			})
			if index <= pageSize {
				out.Folders = slices.Insert(out.Folders, index, Folder{Name: name, Path: child})
				out.Folders = out.Folders[:min(len(out.Folders), pageSize+1)]
			}
		}
	}
	if len(out.Folders) > pageSize {
		out.Folders = out.Folders[:pageSize]
		out.Next = out.Folders[pageSize-1].Name
	}
	return out, nil
}

// Check restricts registration and later execution to the same roots.
func (f Folders) Check(path string) error {
	dir, root, err := f.open(path)
	if err != nil {
		return err
	}
	dir.Close()
	if path == root.Path && root.Container {
		return errors.New("请选择项目文件夹，或在这里新建项目")
	}
	return nil
}

// Create adds exactly one new directory. It never adopts an existing path,
// initializes Git, overwrites files or tries to recursively clean up on error.
func (f Folders) Create(ctx context.Context, parent, name string) (string, error) {
	if !childName(name) {
		return "", errors.New("请填写单层项目名称，不能以点开头或包含路径分隔符")
	}
	dir, root, err := f.open(parent)
	if err != nil {
		return "", err
	}
	defer dir.Close()
	path := filepath.Join(parent, name)
	if f.protected(root, path) {
		return "", errScope
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := dir.Mkdir(name, 0700); err != nil {
		if errors.Is(err, os.ErrExist) {
			return "", errors.New("已有同名文件或文件夹。可换一个名称，或刷新后选择已有文件夹。")
		}
		return "", errors.New("无法新建文件夹，请检查执行电脑的写入权限或换个位置")
	}
	return path, f.Check(path)
}

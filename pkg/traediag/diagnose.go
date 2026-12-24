// Package traediag distinguishes TRAE IDE artifacts from unverified CLI
// candidates using file metadata only. It never starts a candidate.
package traediag

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/yintamaa/life-agent/pkg/toolcmd"
)

type Report struct {
	Status       string       `json:"status"`
	IDEBundle    bool         `json:"ide_bundle_layout"`
	Launcher     bool         `json:"bundled_launcher"`
	Hits         []Hit        `json:"path_hits"`
	Incomplete   bool         `json:"incomplete"`
	Gap          string       `json:"gap"`
	Recovery     []string     `json:"recovery"`
	Capabilities Capabilities `json:"capabilities"`
}

type Hit struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
}

// Capabilities describes what this integration exposes, not vendor features.
type Capabilities struct {
	DiscoverSessions bool `json:"discover_sessions"`
	Read             bool `json:"read"`
	Create           bool `json:"create"`
	Resume           bool `json:"resume"`
	Send             bool `json:"send"`
	Interrupt        bool `json:"interrupt"`
	Approve          bool `json:"approve"`
}

// Diagnose checks absolute PATH entries and macOS application directories.
// Names are search hypotheses, never a registry of supported executables.
func Diagnose(path string, appDirs ...string) Report {
	return DiagnoseWithFilter(path, nil, appDirs...)
}

func DiagnoseWithFilter(path string, accept func(string) bool, appDirs ...string) Report {
	r := Report{Status: "missing", Hits: []Hit{}, Gap: "仅检查公网独立版 traecli 的安装线索，未验证发行来源或数据可读性。"}
	stat := func(p string) os.FileInfo {
		f, err := os.Stat(p)
		if err != nil && !os.IsNotExist(err) {
			r.Incomplete = true
		}
		return f
	}
	executable := toolcmd.Native
	var launchers []os.FileInfo
	for _, dir := range appDirs {
		if !filepath.IsAbs(dir) {
			continue
		}
		for _, app := range []string{"Trae CN.app", "Trae.app", "TRAE.app", "TRAE CN.app"} {
			contents := filepath.Join(dir, app, "Contents")
			resources := filepath.Join(contents, "Resources", "app")
			cli := stat(filepath.Join(resources, "out", "cli.js"))
			if cli == nil || !cli.Mode().IsRegular() || !executable(stat(filepath.Join(contents, "MacOS", "Electron"))) {
				continue
			}
			r.IDEBundle = true
			for _, name := range []string{"trae-cn", "trae", "code", "marscode"} {
				p := filepath.Join(resources, "bin", name)
				// A bundled link could point out of the IDE to an unrelated program.
				if f, err := os.Lstat(p); err == nil && executable(f) {
					launchers = append(launchers, f)
				} else if err != nil && !os.IsNotExist(err) {
					r.Incomplete = true
				}
			}
		}
	}
	r.Launcher = len(launchers) > 0
	candidate, blocked := false, false
	for _, name := range []string{"traecli", "trae", "trae-cn", "trae-cli", "traecn", "trae-agent", "trae-solo", "solo-cli", "solo"} {
		for _, dir := range filepath.SplitList(path) {
			if !filepath.IsAbs(dir) {
				continue
			}
			path := filepath.Join(dir, name)
			if runtime.GOOS == "windows" {
				if found, err := exec.LookPath(path); err == nil {
					path = found
				}
			}
			f := stat(path)
			if f == nil {
				continue
			}
			// Diagnostics stay metadata-only. The launcher is validated
			// separately before use, never executed during discovery.
			shim := runtime.GOOS == "windows" && f.Mode().IsRegular() && strings.EqualFold(filepath.Ext(path), ".cmd")
			if !executable(f) && !shim {
				blocked = true
				r.Hits = append(r.Hits, Hit{name, "not_executable"})
				continue
			}
			kind := "unverified_candidate"
			for _, l := range launchers {
				if os.SameFile(f, l) {
					kind = "ide_launcher"
					break
				}
			}
			real, err := filepath.EvalSymlinks(path)
			if kind == "unverified_candidate" && (name != "traecli" || err != nil || accept != nil && !accept(real)) {
				kind = "other_program"
			}
			if kind == "unverified_candidate" {
				candidate = true
			}
			r.Hits = append(r.Hits, Hit{name, kind})
			break
		}
	}
	switch {
	case candidate:
		r.Status = "candidate_unverified"
		r.Recovery = append(r.Recovery, "用官方发行清单核对命令来源和版本。同名文件可能属于其他产品，不要直接运行。")
	case blocked:
		r.Status = "not_executable"
		r.Recovery = append(r.Recovery, "检查 PATH 顺序和发行包完整性，不要直接给同名文件加执行权限。")
	case r.Launcher:
		r.Status = "ide_launcher_only"
		r.Recovery = append(r.Recovery, "IDE 启动器不能证明已接入 Agent。核对独立 CLI 的官方发行说明。")
	case r.IDEBundle:
		r.Status = "ide_only"
		r.Recovery = append(r.Recovery, "仅发现 IDE 目录结构。核对独立 CLI 的发行包与命令名。")
	default:
		r.Recovery = append(r.Recovery, "核对官方命令名与节点进程的绝对 PATH 目录，确认已安装的版本属于独立 CLI。")
	}
	if r.Incomplete {
		if r.Status == "missing" {
			r.Status = "inconclusive"
		}
		r.Recovery = append(r.Recovery, "部分元数据检查失败。检查目录可访问性及链接循环，在原权限下重试。")
	}
	r.Recovery = append(r.Recovery, "核对节点 PATH 中的公网独立版 traecli。已有离线数据可用 lifeagent trae --root <绝对目录> list 检查，无需启动 CLI。")
	return r
}

package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/yintamaa/life-agent/pkg/t3read"
	_ "modernc.org/sqlite"
)

func runT3(args []string, out, diag io.Writer) error {
	fs := flag.NewFlagSet("lifeagent t3", flag.ContinueOnError)
	fs.SetOutput(diag)
	fs.Usage = func() {
		fmt.Fprintln(diag, "lifeagent t3 --project <项目根目录> [--thread <ID>]\n只读本地历史，可能落后于服务。不会启动或连接 T3。")
		fs.PrintDefaults()
	}
	counts := fs.Bool("counts", false, "只输出脱敏计数，详情需指定 --thread")
	project := fs.String("project", "", "T3 项目根目录（导入 JSON 时填项目 ID）")
	thread := fs.String("thread", "", "从列表复制线程 ID 查看最近消息")
	list := fs.String("list-json", "", "已有的官方 thread list JSON 文件")
	show := fs.String("show-json", "", "已有的官方 thread show JSON 文件（需同时提供列表和线程 ID）")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return errors.New("请运行 lifeagent t3 --help")
	}
	if strings.TrimSpace(*project) == "" {
		return t3read.ErrProject
	}
	invalid := false
	fs.Visit(func(f *flag.Flag) {
		if strings.TrimSpace(f.Value.String()) == "" {
			invalid = true
		}
	})
	if invalid || fs.NArg() != 0 || (*show != "" && *list == "") || (*list != "" && (*thread == "") != (*show == "")) {
		return errors.New("参数不匹配，请运行 lifeagent t3 --help")
	}
	var h t3read.History
	var err error
	if *list != "" {
		data, e := readT3JSON(*list)
		if e != nil {
			return e
		}
		var detail []byte
		if *show != "" {
			detail, e = readT3JSON(*show)
			if e != nil {
				return e
			}
		}
		h, err = t3read.Decode(*project, *thread, data, detail)
	} else {
		h, err = t3Snapshot(*project, *thread, diag)
	}
	if err != nil {
		return err
	}
	if *counts {
		fmt.Fprintf(out, "threads=%d", len(h.Threads))
		if *thread != "" {
			fmt.Fprintf(out, " messages=%d", len(h.Messages))
		}
		fmt.Fprintln(out)
		return nil
	}
	if *thread == "" {
		if len(h.Threads) == 0 {
			fmt.Fprintln(out, "当前数据中没有可见线程，请核对项目、归档状态及导出或快照时间")
			return nil
		}
		for _, t := range h.Threads {
			title := t.Title
			if title == "" {
				title = "（无标题）"
			}
			fmt.Fprintf(out, "%q  %q  %q\n", t.ID, t.Status, title)
		}
		fmt.Fprintln(out, "再次运行时追加 --thread <ID> 查看最近消息。导入时另加 --show-json <文件>。")
	} else {
		if len(h.Messages) == 0 {
			fmt.Fprintln(out, "当前数据中没有可见文本消息，请核对线程、导出消息数和快照时间")
		}
		for _, m := range h.Messages {
			fmt.Fprintf(out, "[%s] %q\n", m.Role, *m.Text)
		}
	}
	return nil
}

func readT3JSON(path string) ([]byte, error) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > t3read.MaxBytes {
		return nil, t3read.ErrData
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, t3read.ErrData
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, t3read.MaxBytes+1))
	if err != nil {
		return nil, t3read.ErrData
	}
	return data, nil
}

func t3Snapshot(project, thread string, diag io.Writer) (t3read.History, error) {
	var empty t3read.History
	root, err := filepath.Abs(project)
	if err != nil {
		return empty, t3read.ErrProject
	}
	if _, err := exec.LookPath("t3"); err != nil {
		fmt.Fprintln(diag, "找不到 t3 命令，请核对安装和 PATH。仍可读取已有历史。")
	}
	home := os.Getenv("T3CODE_HOME")
	if home == "" {
		dir, err := os.UserHomeDir()
		if err != nil {
			return empty, t3read.ErrSnapshot
		}
		home = filepath.Join(dir, ".t3")
	}
	if !filepath.IsAbs(home) {
		return empty, t3read.ErrSnapshot
	}
	dir := filepath.Join(home, "userdata")
	fmt.Fprintln(diag, t3ServiceState(filepath.Join(dir, "server-runtime.json")))
	path := filepath.Join(dir, "statev2.sqlite")
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return empty, fmt.Errorf("未配置本地快照，请指定已有 T3CODE_HOME 或导入 JSON。%w", t3read.ErrSnapshot)
	}
	if err != nil || !info.Mode().IsRegular() {
		return empty, t3read.ErrSnapshot
	}
	if err := checkT3Sidecars(path); err != nil {
		return empty, err
	}
	fmt.Fprintln(diag, "只读本地快照，不代表在线状态。最多显示最近 20 条文本。")
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&immutable=1&_pragma=query_only(1)&_pragma=temp_store(2)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return empty, t3read.ErrSnapshot
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	h, err := t3read.Snapshot(ctx, db, root, thread)
	if sideErr := checkT3Sidecars(path); sideErr != nil {
		return empty, sideErr
	}
	current, statErr := os.Lstat(path)
	if statErr != nil || !sameT3Snapshot(info, current) {
		return empty, errors.New("读取时 T3 快照已变化，请稍后重试")
	}
	return h, err
}

// immutable=1 never replays WAL. Refuse before opening and before publishing
// any result, including no rows. Never open the source SHM or checkpoint it.
func checkT3Sidecars(path string) error {
	for _, suffix := range []string{"-wal", "-journal"} {
		info, err := os.Lstat(path + suffix)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() || info.Size() != 0 {
			return errors.New("检测到 WAL 或回滚日志，无法确认本地历史完整，已停止读取。请改用已有一致快照或 --list-json 导出文件，不要删除日志")
		}
	}
	return nil
}

func sameT3Snapshot(a, b os.FileInfo) bool {
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime() == b.ModTime()
}

func t3ServiceState(path string) string {
	const offline = "记录中的进程已退出，服务可能离线，请在 T3 Code 核对运行状态。仍可读取已有快照。"
	const unknown = "服务状态未验证，请在 T3 Code 核对运行状态。"
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return "未找到本地运行记录，无法判断服务是否离线。请核对 T3CODE_HOME 或在 T3 Code 查看状态。"
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 16384 {
		return unknown
	}
	f, err := os.Open(path)
	if err != nil {
		return unknown
	}
	defer f.Close()
	var state struct{ PID int32 }
	data, err := io.ReadAll(io.LimitReader(f, 16385))
	if err != nil || len(data) > 16384 || json.Unmarshal(data, &state) != nil || state.PID <= 0 {
		return unknown
	}
	proc, err := os.FindProcess(int(state.PID))
	if err != nil {
		return unknown
	}
	defer proc.Release()
	// Signal zero checks PID existence without delivering a signal, like T3.
	err = proc.Signal(syscall.Signal(0))
	if errors.Is(err, os.ErrProcessDone) || errors.Is(err, syscall.ESRCH) {
		return offline
	}
	if err != nil {
		return unknown
	}
	return "发现运行进程，服务可达性未验证。"
}

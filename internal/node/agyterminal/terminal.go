// Package agyterminal pairs a Life Agent node with a user-launched, interactive
// agy. Adapted from nwverse/persona adb7866e8a, server/internal/node/{agyoutside,
// agyinput}.go (MIT, see LICENSE). Never inspect other processes' environments.
package agyterminal

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/yintamaa/life-agent/internal/agent"
)

const Channel = "agy-terminal"

type request struct{ ID, Action, Text string }

var unavailable = errors.New("原 agy 终端不可用，请检查原窗口")
var uncertain = errors.New("未确认原终端是否收到，请核对原窗口，勿重复提交")

func Run(args []string) error {
	dir := os.Getenv("ANTIGRAVITY_CLI_CONFIG_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		dir = filepath.Join(home, ".gemini", "antigravity-cli")
	}
	root := filepath.Join(dir, "life-agent")
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	if fi, err := os.Lstat(root); err != nil || !fi.IsDir() || fi.Mode().Perm()&0077 != 0 {
		return errors.New("agy 连接目录必须仅本人可用")
	}
	// Only this launcher and its own child share this ephemeral local credential.
	var b [32]byte
	rand.Read(b[:])
	key := hex.EncodeToString(b[:])
	cmd := exec.Command("agy", args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.Env = append(os.Environ(), "ANTIGRAVITY_SERVER_CSRF_TOKEN="+key)
	if err := cmd.Start(); err != nil {
		return err
	}
	pid := cmd.Process.Pid
	path := filepath.Join(root, fmt.Sprintf("%d-%s.sock", pid, rand.Text()))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(signals)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case sig := <-signals:
				// Terminal Ctrl-C goes to the whole foreground process group.
				if sig != os.Interrupt {
					cmd.Process.Signal(sig)
				}
			}
		}
	}()
	ln, err := net.Listen("unix", path)
	if err == nil {
		defer ln.Close()
		err = os.Chmod(path, 0600)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Life Agent 无法建立本机连接，保留普通终端模式")
	} else {
		go serve(ctx, ln, dir, pid, key)
	}
	return cmd.Wait()
}

func serve(ctx context.Context, ln net.Listener, dir string, pid int, key string) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		conn.SetDeadline(time.Now().Add(9 * time.Second))
		var r request
		reply := "offline"
		if json.NewDecoder(io.LimitReader(conn, 512<<10)).Decode(&r) == nil {
			attempt, cancel := context.WithTimeout(ctx, 8*time.Second)
			err := dispatch(attempt, dir, pid, key, r)
			cancel()
			if err == nil {
				reply = "ok"
			} else if errors.Is(err, uncertain) {
				reply = "unknown"
			}
		}
		json.NewEncoder(conn).Encode(reply)
		conn.Close()
	}
}

// A session might change in the terminal between listing and clicking send.
// Require a single writer, and a presence lock held by this exact child.
func Holder(ctx context.Context, dir, id string) int {
	if !agent.ValidAgyID(id) {
		return 0
	}
	lock := filepath.Join(dir, "presence", id+".lock")
	db := filepath.Join(dir, "conversations", id+".db")
	for _, p := range []string{lock, db} {
		if fi, err := os.Lstat(p); err != nil || !fi.Mode().IsRegular() {
			return 0
		}
	}
	out, err := lsof(ctx, "-Fpn", "--", lock, db)
	if err != nil {
		return 0
	}
	pid := 0
	locked := false
	for _, line := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(line, "p") {
			n, err := strconv.Atoi(line[1:])
			if err != nil || n <= 0 || pid != 0 && pid != n {
				return 0
			}
			pid = n
		}
		if strings.HasPrefix(line, "n") && filepath.Base(line[1:]) == id+".lock" {
			locked = true
		}
	}
	if !locked {
		return 0
	}
	return pid
}

func lsof(ctx context.Context, args ...string) ([]byte, error) {
	path, err := exec.LookPath("lsof")
	if err != nil {
		path = "/usr/sbin/lsof"
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, path, args...).Output()
}

func dispatch(ctx context.Context, dir string, pid int, key string, r request) error {
	if pid <= 0 || !agent.ValidAgyID(r.ID) {
		return unavailable
	}
	if r.Action != "probe" && r.Action != "interrupt" && (r.Action != "send" || strings.TrimSpace(r.Text) == "" || len(r.Text) > 64<<10) {
		return unavailable
	}
	// Only consider loopback listeners of our own child. Never send a token on
	// a health check, to a redirect, a configured proxy or a caller-provided URL.
	out, err := lsof(ctx, "-nP", "-a", "-p", strconv.Itoa(pid), "-iTCP", "-sTCP:LISTEN", "-Fn")
	if err != nil {
		return unavailable
	}
	for _, line := range strings.Split(string(out), "\n") {
		addr, ok := strings.CutPrefix(line, "n")
		host, _, err := net.SplitHostPort(addr)
		if !ok || err != nil || !net.ParseIP(host).IsLoopback() {
			continue
		}
		client := &http.Client{Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		probe, cancel := context.WithTimeout(ctx, time.Second)
		req, err := http.NewRequestWithContext(probe, "GET", "http://"+addr+"/healthz", nil)
		if err != nil {
			cancel()
			continue
		}
		res, err := client.Do(req)
		if err != nil {
			cancel()
			continue
		}
		io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
		res.Body.Close()
		cancel()
		if res.StatusCode != 200 {
			continue
		}
		if Holder(ctx, dir, r.ID) != pid {
			return unavailable
		}
		if r.Action == "probe" {
			return nil
		}
		return call(ctx, client, addr, key, r)
	}
	return unavailable
}

func call(ctx context.Context, client *http.Client, addr, key string, r request) error {
	method := "CancelCascadeInvocation"
	body := map[string]any{"cascadeId": r.ID}
	if r.Action == "send" {
		method = "SendUserCascadeMessage"
		body["items"] = []map[string]string{{"text": r.Text}}
	} else if r.Action != "interrupt" {
		return unavailable
	}
	data, err := json.Marshal(body)
	if err != nil {
		return unavailable
	}
	defer clear(data)
	req, err := http.NewRequestWithContext(ctx, "POST", "http://"+addr+"/exa.language_server_pb.LanguageServerService/"+method, bytes.NewReader(data))
	if err != nil {
		return unavailable
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Connect-Protocol-Version", "1")
	req.Header.Set("X-Codeium-Csrf-Token", key)
	req.Header.Set("X-Antigravity-Csrf-Token", key)
	res, err := client.Do(req)
	if err != nil {
		return uncertain
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return uncertain
	}
	return nil
}

func Act(ctx context.Context, path, id, action, text string) error {
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", path)
	if err != nil {
		return unavailable
	}
	defer conn.Close()
	deadline := time.Now().Add(10 * time.Second)
	if end, ok := ctx.Deadline(); ok && end.Before(deadline) {
		deadline = end
	}
	conn.SetDeadline(deadline)
	if err := json.NewEncoder(conn).Encode(request{id, action, text}); err != nil {
		return uncertain
	}
	var reply string
	if json.NewDecoder(conn).Decode(&reply) != nil {
		return uncertain
	}
	switch reply {
	case "ok":
		return nil
	case "offline":
		return unavailable
	}
	return uncertain
}

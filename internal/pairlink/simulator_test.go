//go:build mobiletest

package pairlink

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/api"
	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/internal/push"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"github.com/yintamaa/life-agent/internal/work"
	"github.com/yintamaa/life-agent/pkg/memory"
	"github.com/yintamaa/life-agent/pkg/pairing"
	"github.com/yintamaa/life-agent/pkg/priority"
	"github.com/yintamaa/life-agent/pkg/todo"
)

// TestPhoneSimulator runs only in the isolated client test jobs. The paired
// workbench and TLS handshake are real. The desktop confirmation, tasks,
// model catalog and quota are fixtures. Never serve a user's database or shell,
// and never bind this one-use test invitation to a network interface.
func TestPhoneSimulator(t *testing.T) {
	platform := os.Getenv("MOBILE_TEST_PLATFORM")
	host, code := "127.0.0.1", "ZZZZZ0000000"
	switch platform {
	case "android":
		host = "10.0.2.2" // The Android emulator's alias for the host loopback.
	case "ios":
	default:
		t.Skip("run via scripts/mobile-test.sh")
	}
	const web = "web/dist"
	if _, err := os.Stat(filepath.Join(web, "index.html")); err != nil {
		t.Fatal("build web first")
	}
	ctx, stop := signal.NotifyContext(t.Context(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	dir := t.TempDir()
	filter, err := triage.New(triage.Config{})
	must(t, err)
	db, err := store.Open(filepath.Join(dir, "mobile.db"), filter)
	must(t, err)
	defer db.Close()
	must(t, db.CreateTask(t.Context(), store.Task{
		ID: "simulator", Title: "模拟器会话", Node: "simulator", Workspace: "sample", Runtime: "codex",
		Status: store.TaskFailed, Error: "示例任务已停止", Effort: "high",
	}))
	// Fill one page with non-rendered session events. The text on the next
	// page must survive a dropped response and reopening the same preview.
	for range 500 {
		_, err = db.AppendTaskEvent(ctx, "simulator", "session", struct{}{}, time.Now())
		must(t, err)
	}
	_, err = db.AppendTaskEvent(ctx, "simulator", "text", map[string]string{"text": "已收到第二页进度"}, time.Now())
	must(t, err)
	must(t, db.CreateTask(ctx, store.Task{
		ID: "live", Title: "后台同步样例", Node: "simulator", Workspace: "sample", Runtime: "codex",
		Status: store.TaskRunning,
	}))
	preview := filepath.Join(dir, "pictures")
	must(t, os.Mkdir(preview, 0700))
	sample, err := os.ReadFile(filepath.Join(web, "icon-192.png"))
	must(t, err)
	must(t, os.WriteFile(filepath.Join(preview, "sample.png"), sample, 0600))
	must(t, db.UpdateTask(ctx, "live", store.TaskPatch{Workdir: &preview}))
	_, err = db.AppendTaskEvent(ctx, "live", "text", map[string]string{"text": "已打开运行任务\n![配图](sample.png)"}, time.Now())
	must(t, err)
	// The session list shows the heading and image name together.
	must(t, db.CreateTask(ctx, store.Task{
		ID: "illustrated", Title: "带图回复", Node: "simulator", Workspace: "sample", Runtime: "codex",
		Status: store.TaskIdle,
	}))
	reply := "### 图标对比\n![小刺头像](sample.png)"
	must(t, db.UpdateTask(ctx, "illustrated", store.TaskPatch{Workdir: &preview, Result: &reply}))
	_, err = db.AppendTaskEvent(ctx, "illustrated", "result", map[string]string{"text": reply}, time.Now())
	must(t, err)
	// Capture and undo use the real store against the disposable database.
	_, err = db.SaveKnowledge(ctx, store.Knowledge{
		Title: "小刺单独记住的习惯", Body: "回复尽量简短", Kind: "偏好", State: "active",
	})
	must(t, err)
	ws := memory.NewWorkspace("simulator", "sample", preview)
	change, ok := memory.Capture("以后周报写两段", ws, false)
	if !ok {
		t.Fatal("unable to capture sample preference")
	}
	_, err = db.Learn(ctx, "simulator", change)
	must(t, err)
	selection, err := db.MemoryContext(ctx, "周报", memory.PlanFor("周报", ws, true), 3600)
	must(t, err)
	if len(selection.Included) != 1 || selection.Included[0].Project != "sample" {
		t.Fatal("expected one project preference and no personal preferences")
	}
	_, err = db.AppendTaskEvent(ctx, "illustrated", "memory_context", map[string]any{"included": selection.Included}, time.Now())
	must(t, err)
	app := api.NewServer(db, nil, nil, os.DirFS(web))
	// A real, already finished receipt. The handset can open the exact
	// answer and continue to the current topic without dispatching a job.
	must(t, db.SavePersonal(ctx, todo.Change{ID: "minutes", Title: "核对会议纪要"}))
	active := &priority.Ref{ID: "minutes", Personal: true, Revision: 1}
	tm := store.Team{Role: store.TeamMain, Generation: 1}
	tm.Priorities.Active = active
	const mainID = "demo-main"
	must(t, db.CreatePriorityTask(ctx, store.Task{ID: mainID, Title: "小刺演示话题", Node: "simulator",
		Workspace: "sample", Runtime: "codex", Status: store.TaskIdle, Team: &tm}, map[string]any{"text": "只列纪要要点"}))
	seq, err := db.AppendTaskEvent(ctx, mainID, "result", map[string]string{"text": "纪要草稿已备好"}, time.Now())
	must(t, err)
	tm.Priorities.Active = nil
	tm.AppliedResult = seq
	must(t, db.FinishPriority(ctx, mainID, tm, *active, seq))
	must(t, db.SetCursor(ctx, "assistant", "main", mainID))
	app.Work = work.New(db)
	app.Work.OnNodes = func() { app.Notify("nodes") }
	// A read-only fixture: no runtimes, no discovery and no node service.
	n, err := node.New(node.Config{Name: "simulator", DataDir: dir, Outside: node.OutsideConfig{Disabled: true},
		Workspaces: []node.Workspace{{Name: "sample", Path: preview}}}, app.Work, "")
	must(t, err)
	link := work.LocalLink{N: n}
	app.Work.Attach(link)
	const terminal = "11111111-1111-1111-1111-111111111111"
	const thread = "22222222-2222-2222-2222-222222222222"
	const controlPath = "/api/outside/simulator/codex:" + thread
	started := time.Now()
	showWindows := func(lease string) {
		app.Work.SetOutside("simulator", link, []node.OutsideSession{{
			ID: "agy:" + terminal, SessionID: terminal, Runtime: "agy", Cwd: "/sample", Where: "终端",
			State: node.OutsideIdle, UpdatedAt: started, Title: "未配对终端样例", ControlReason: "unpaired",
		}, {
			ID: "codex:" + thread, SessionID: thread, Runtime: "codex", Cwd: "/sample", Where: "终端",
			State: node.OutsideIdle, UpdatedAt: started, Title: "直连窗口样例",
			Control: &node.Control{Channel: "app-server", Lease: lease, Features: []string{"images"}},
		}})
	}
	showWindows("")
	defer app.Work.Wait()
	// The iOS host subscribes while foregrounded. This feed is entirely
	// in memory. It never contacts APNs or a real notification provider.
	if platform == "ios" {
		app.Feed = push.NewFeed()
	}
	offline := os.Getenv("MOKI_TEST_SECOND_OFFLINE")
	h, err := NewHub(t.Context(), dir, "测试工作台", app.Work.ServePairedNode)
	must(t, err)
	// Both machines have the same hostname. The public label should
	// match in the native picker and the workbench.
	var studio *Node
	var studioConfig node.Config
	if offline != "" {
		h.Lock()
		h.data.Display = "书房电脑"
		h.Unlock()
		studio, studioConfig, _ = projectFixture(t, h)
		defer func() {
			if studio != nil {
				studio.Close()
			}
		}()
		until(t, func() bool {
			for _, target := range app.Work.Nodes(ctx) {
				if target.Name == "studio" && target.ProjectAccess == "ready" {
					return true
				}
			}
			return false
		})
	}
	app.WorkspaceName = h.WorkspaceName
	phone := app.PhoneHandler()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(t, err)
	der, err := lanCertificate(host, key)
	must(t, err)
	spki, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	must(t, err)
	// The two iOS fixtures have reserved codes. Android decodes the
	// actual port from its invitation, so concurrent jobs can coexist.
	var ln *net.TCPListener
	last := pairing.FirstPort
	if platform == "android" {
		last += pairing.Ports - 1
	} else if offline != "" {
		last++
		code = "ZZZZZ1000000"
	}
	for port := last; port >= pairing.FirstPort; port-- {
		ln, err = net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: port})
		if err == nil {
			break
		}
	}
	must(t, err)
	defer ln.Close()
	if platform == "android" {
		ap := netip.AddrPortFrom(netip.MustParseAddr(host), ln.Addr().(*net.TCPAddr).AddrPort().Port())
		code, err = pairing.Invite(ap, "000000000")
		must(t, err)
	}
	h.lan.listener = ln
	h.lan.requests = map[string]map[*http.Request]context.CancelFunc{}
	h.lan.pin = fmt.Sprintf("%x", sha256.Sum256(spki))
	// A cold Xcode runner can spend more than 15 minutes installing its
	// simulator. This lifetime applies only to the loopback test fixture.
	h.lan.code, h.lan.until = code, time.Now().Add(25*time.Minute)
	var quotaReads, undos, restores, retries, initialReads, stops atomic.Uint32
	quotaAt := time.Now().Add(-5 * time.Minute).UnixMilli()
	const freshQuota = `{"runtime":"codex","status":"ok","windows":[{"minutes":300,"remaining_percent":0},{"minutes":10080,"remaining_percent":73}]}`
	var refreshedAt atomic.Int64
	var progressed, imageFailed, interruptedStream atomic.Bool
	var restarts, slowLoads atomic.Uint32
	signedAndroid := platform == "android" && os.Getenv("UPGRADE_TO") != ""
	var opened atomic.Bool
	h.lan.app = func(manager bool, w http.ResponseWriter, r *http.Request) {
		// Only the second isolated Hub has a manager phone and a paired
		// temporary project node. Never grant the general management API.
		if manager && offline != "" {
			if r.Method == http.MethodGet && r.URL.Path == "/api/nodes" ||
				r.Method == http.MethodPost && (r.URL.Path == "/api/nodes/projects" || r.URL.Path == "/api/nodes/tools" ||
					r.URL.Path == "/api/tasks" || strings.HasPrefix(r.URL.Path, "/api/tasks/") && strings.HasSuffix(r.URL.Path, "/input")) {
				phone(true, w, r)
				return
			}
			if r.Method == http.MethodGet {
				manager = false
			}
		}
		// The test window can connect and disconnect, never forward input.
		if !manager && r.Method == http.MethodPost && r.URL.Path == controlPath+"/control" {
			var cmd node.ControlRequest
			if json.NewDecoder(r.Body).Decode(&cmd) != nil || (cmd.Action != "attach" && cmd.Action != "detach") {
				http.Error(w, "unsupported test action", http.StatusForbidden)
				return
			}
			if cmd.Action == "attach" {
				showWindows("simulated")
			} else {
				showWindows("")
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		// Only the disposable live fixture can stop.
		if !manager && r.Method == http.MethodPost && r.URL.Path == "/api/tasks/live/cancel" {
			attempt := stops.Add(1)
			fmt.Println("Simulator stop request", attempt)
			switch attempt {
			case 1:
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusConflict)
				fmt.Fprint(w, `{"error":"模拟停止失败，请重试"}`)
			case 2:
				status := store.TaskCanceled
				if err := db.UpdateTask(ctx, "live", store.TaskPatch{Status: &status}); err != nil {
					t.Error(err)
					http.Error(w, "update failed", http.StatusInternalServerError)
					return
				}
				app.Notify("tasks")
				w.WriteHeader(http.StatusNoContent)
			default:
				t.Error("duplicate stop")
				http.Error(w, "duplicate stop", http.StatusConflict)
			}
			return
		}
		// Fail the first undo and restoration before dispatch to verify explicit retry.
		if !manager && r.Method == http.MethodPost && r.URL.Path == "/api/knowledge/undo" {
			if undos.Add(1) == 1 {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusServiceUnavailable)
				fmt.Fprint(w, `{"error":"模拟记忆服务中断"}`)
				return
			}
			phone(false, w, r)
			return
		}
		if !manager && r.Method == http.MethodPost && r.URL.Path == "/api/knowledge/restore" {
			if restores.Add(1) == 1 {
				http.Error(w, "read only", http.StatusForbidden)
				return
			}
			phone(false, w, r)
			return
		}
		if manager || r.Method != http.MethodGet {
			http.Error(w, "read only", 403)
			return
		}
		if offline != "" && r.URL.Path == "/api/device/info" {
			if _, err := os.Stat(offline); err == nil {
				http.Error(w, "alternate workspace unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		switch r.URL.Path {
		case "/api/outside/simulator/agy:" + terminal + "/events", controlPath + "/events":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `[]`)
		case "/api/device/stream":
			if app.Feed != nil && interruptedStream.CompareAndSwap(false, true) {
				// Send the real hello, end this connection and publish while
				// disconnected. Only a resumed subscription can show the banner.
				w.Header().Set("Connection", "close")
				ctx, cancel := context.WithCancel(r.Context())
				cancel()
				phone(false, w, r.WithContext(ctx))
				app.Feed.Publish(push.Notification{Title: "模拟器收到了新消息", Kind: "test", Body: "前台通知检查"})
				return
			}
			phone(false, w, r)
		case "/":
			// Both clients relaunch twice with an unsent draft. First
			// delay the document. Then fail once and delay its retry so
			// the switch can also be exercised on the native error page.
			// The signed APK checks relaunch immediately after writing a
			// draft, without editing a memory. Allow the first document.
			if undos.Load() > 0 || (signedAndroid && opened.Swap(true)) {
				// Reloading the first iOS scenario must not consume the next
				// launch's failure. Keep the separate Android sequence intact.
				var attempt uint32
				if platform == "ios" {
					switch r.URL.Query().Get("simulator_case") {
					case "slow":
						if slowLoads.Add(1) == 1 {
							attempt = 1
						}
					case "failure":
						attempt = restarts.Add(1) + 1
					}
				} else {
					attempt = restarts.Add(1)
				}
				fmt.Println("Simulator document scenario", attempt)
				delay := 15 * time.Second
				if attempt == 2 {
					delay = 2 * time.Second
				}
				if attempt > 0 && attempt <= 3 {
					select {
					case <-time.After(delay):
					case <-r.Context().Done():
						return
					}
				}
				if attempt == 2 {
					http.Error(w, "test document unavailable", http.StatusServiceUnavailable)
					return
				}
			}
			phone(false, w, r)
		case "/api/usage":
			// Both clients leave the running thread before opening usage.
			if progressed.CompareAndSwap(false, true) {
				if _, err := db.AppendTaskEvent(ctx, "live", "text", map[string]string{"text": "切页期间的新进度"}, time.Now()); err != nil {
					t.Error(err)
				}
				app.Notify("tasks")
			}
			phone(false, w, r)
		case "/api/tasks/live/events/1/image":
			w.Header().Set("Cache-Control", "no-store")
			if imageFailed.CompareAndSwap(false, true) {
				http.Error(w, "temporary failure", http.StatusServiceUnavailable)
				return
			}
			phone(false, w, r)
		case "/api/tasks/live/events":
			// The final quota request closes the window for reading the new
			// event. Reopening the thread must already have it in memory.
			if quotaReads.Load() >= 2 && r.URL.Query().Get("after") != "2" {
				http.Error(w, "progress no longer available", http.StatusServiceUnavailable)
				return
			}
			phone(false, w, r)
		case "/api/tasks/simulator/events":
			after := r.URL.Query().Get("after")
			if after == "500" && retries.Add(1) == 1 {
				http.Error(w, "temporary failure", http.StatusServiceUnavailable)
				app.Notify("tasks")
				return
			}
			// Once the first page has been read it is unavailable again.
			// Reopening the preview must not depend on replay from zero.
			if after == "0" && initialReads.Add(1) > 1 {
				http.Error(w, "first page offline", http.StatusServiceUnavailable)
				return
			}
			phone(false, w, r)
		case "/api/usage/quota":
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "application/json")
			switch {
			case r.URL.RawQuery == "":
				quotaReads.CompareAndSwap(0, 1)
				if at := refreshedAt.Load(); at > 0 {
					fmt.Fprintf(w, `[{"node":"simulator","runtime":"codex","status":"ok","at":%d,"result":%s}]`, at, freshQuota)
				} else {
					fmt.Fprintf(w, `[{"node":"simulator","runtime":"codex","status":"timeout","at":%d,"result":{"runtime":"codex","status":"ok","windows":[{"minutes":300,"remaining_percent":51}]}}]`, quotaAt)
				}
			case r.URL.Query().Get("node") != "simulator" || r.URL.Query().Get("runtime") != "codex":
				http.Error(w, "unknown tool", http.StatusBadRequest)
			case !quotaReads.CompareAndSwap(1, 2):
				http.Error(w, "expected exactly one explicit retry", http.StatusConflict)
			default:
				refreshedAt.Store(time.Now().UnixMilli())
				fmt.Fprint(w, freshQuota)
			}
		case "/api/nodes":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `[{"name":"simulator","online":true,"info":{"name":"simulator","runtimes":[{"name":"codex","version":"sample"}],
				"workspaces":[{"name":"sample","path":"/sample","worktree":false},{"name":"notes","path":"/notes","worktree":true}]}}]`)
		case "/api/session/models":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"runtime":"codex","can_effort":true,"workspace_effort":"high","default":"example","models":[
				{"id":"example","name":"Example 6.3 Pro · Provider","efforts":["low","high"],"default_effort":"low"},
				{"id":"sample-standard"},{"id":"sample-mini"},{"id":"sample-pro"},{"id":"sample-code"},
				{"id":"sample-reasoning"},{"id":"sample-extended"},
				{"id":"sample-fast","name":"示例快速模型","efforts":["low"],"default_effort":"low"}
			]}`)
		default:
			phone(false, w, r)
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/link/health", func(w http.ResponseWriter, r *http.Request) {
		h.phoneRequest(w, r, pairing.LAN)
	})
	mux.HandleFunc("/link/phone", h.enroll)
	mux.HandleFunc("/", h.workbench)
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 8 * time.Second}
	defer srv.Close()
	tlsCfg := &tls.Config{GetCertificate: rotatingCertificate(host, key, der, time.Now), MinVersion: tls.VersionTLS12}
	closed := make(chan error, 1)
	go func() { closed <- srv.Serve(tls.NewListener(ln, tlsCfg)) }()
	fmt.Println("Simulator receiver ready", code)
	// Simulate the desktop in the disposable test environment. Go tests
	// separately cover a mismatched code, denial, expiration and revocation.
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case err := <-closed:
			t.Fatal(err)
		case <-tick.C:
			// Drop just the paired execution node while the phone keeps its
			// project menu open on this Hub. Reuse the saved pairing on return.
			if offline != "" {
				if _, stat := os.Stat(offline + ".node"); stat == nil && studio != nil {
					studio.Close()
					studio = nil
				} else if os.IsNotExist(stat) && studio == nil {
					studio, err = NewNode(ctx, studioConfig, "/bin/true", "", "")
					must(t, err)
				}
			}
			h.Lock()
			var pending Request
			for _, q := range h.pending {
				pending = q
				break
			}
			h.Unlock()
			if pending.Mobile && pending.Key != "" {
				must(t, h.act(Action{Op: "approve", ID: pending.Key, Code: pending.Verify, Manage: offline != ""}))
				fmt.Println("Simulator test device paired")
			}
		case <-ctx.Done():
			return
		}
	}
}

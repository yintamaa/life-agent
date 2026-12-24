package pairlink

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

// Always recheck identity on the actual pairing connection. These short
// lived labels are presentation only, including on a pre-upgrade Node.
type deviceLabels struct {
	mu        sync.Mutex
	at        time.Time
	labels    map[netip.Addr]pairing.PersonalDevice
	legacyRow Action
	shownAt   time.Time
}

func addressOf(row pairing.Nearby) netip.Addr {
	if row.Path != pairing.Tailscale || pairing.PrivatePath(row.Address) != pairing.Tailscale || pairing.BeaconLabel(row.ID) == "" {
		return netip.Addr{}
	}
	ap, _ := netip.ParseAddrPort(strings.TrimPrefix(row.Address, "https://"))
	return ap.Addr()
}

func (l *deviceLabels) show(ctx context.Context, v *View, legacy *legacyPair) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.legacyRow = Action{}
	if v.Role != "node" || !slices.ContainsFunc(v.Nearby, func(r pairing.Nearby) bool { return addressOf(r).IsValid() }) {
		return
	}
	if time.Since(l.at) > 6*time.Second {
		l.labels = map[netip.Addr]pairing.PersonalDevice{}
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		raw := tailStatus(ctx)
		var local netip.Addr
		var allowed []netip.Addr
		for _, s := range privateIPs() {
			ip, err := netip.ParseAddr(s)
			if err != nil || pairing.IPPath(s) != pairing.Tailscale {
				continue
			}
			if account, peers := pairing.TailscaleAudience(raw, ip, 0); account != 0 {
				local, allowed = ip, peers
				break
			}
		}
		for _, row := range v.Nearby {
			ip := addressOf(row)
			if _, done := l.labels[ip]; !done && slices.Contains(allowed, ip) && ctx.Err() == nil {
				d, ok := whois(ctx, raw, local, ip)
				if ok && d.Name != "" {
					l.labels[ip] = d
				}
			}
		}
		l.at = time.Now()
	}
	counts := map[netip.Addr]int{}
	for _, r := range v.Nearby {
		counts[addressOf(r)]++
	}
	for i := range v.Nearby {
		r := &v.Nearby[i]
		r.Device, r.Machine, r.Method = "", "", ""
		ip := addressOf(*r)
		d, ok := l.labels[ip]
		if !ok {
			continue
		}
		r.Device, r.Machine = d.Ref, d.Name
		if r.Display == "" {
			r.Display = d.Name
		}
		if r.Pin != "" && v.PersonalNode {
			r.Method = "personal"
			continue
		}
		if legacy == nil || counts[ip] != 1 || legacy.Device != d.Ref || legacy.Node != v.ShortID || r.Pin != "" {
			continue
		}
		r.Display = legacy.Display
		if v.Active == "local" && len(v.Requests) == 0 && v.Status == "已连接" &&
			!slices.ContainsFunc(v.Peers, func(p Peer) bool { return p.Address == r.Address || p.Routes.Tailscale == r.Address }) {
			r.Method = "personal-legacy"
			l.legacyRow = Action{Op: r.Method, ID: r.ID, Target: r.Address, Device: r.Device}
			l.shownAt = time.Now()
		}
	}
}

func (l *deviceLabels) takeLegacy(a Action) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if a.Op != "personal-legacy" || a != l.legacyRow || time.Since(l.shownAt) >= pairing.BeaconAge {
		return false
	}
	l.legacyRow = Action{}
	return true
}

// LocalNodePanel enriches only the private Node control response. A Hub
// hot swap must not interrupt running tasks to replace the resident Node.
// The host must keep this behind api.LocalPanel.
func LocalNodePanel(proxy *httputil.ReverseProxy) http.HandlerFunc {
	labels := &deviceLabels{}
	legacy := readLegacyPair()
	proxy.ModifyResponse = func(resp *http.Response) error {
		if resp.StatusCode != http.StatusOK {
			return nil
		}
		defer resp.Body.Close()
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		if err != nil {
			return err
		}
		var v View
		if err = json.Unmarshal(raw, &v); err != nil {
			return err
		}
		labels.show(resp.Request.Context(), &v, legacy)
		if len(v.Nearby) > 0 {
			// Preserve other fields, including those of newer residents.
			var fields map[string]json.RawMessage
			if err = json.Unmarshal(raw, &fields); err != nil {
				return err
			}
			fields["Nearby"], err = json.Marshal(v.Nearby)
			if err != nil {
				return err
			}
			raw, err = json.Marshal(fields)
			if err != nil {
				return err
			}
		}
		resp.Body = io.NopCloser(bytes.NewReader(raw))
		resp.ContentLength = int64(len(raw))
		resp.Header.Set("Content-Length", strconv.Itoa(len(raw)))
		return nil
	}
	if legacy == nil {
		return proxy.ServeHTTP
	}
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.Header.Get("X-Lifeagent-Pair") == "personal-legacy" {
			w.Header().Set("Cache-Control", "no-store")
			var a Action
			if r.Header.Get("X-Lifeagent-Admin") != "1" || r.Header.Get("Sec-Fetch-Site") != "same-origin" ||
				r.Header.Get("Origin") == "" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&a) != nil ||
				!labels.takeLegacy(a) || !legacy.run(r.Context(), a) {
				http.Error(w, "未完成旧版配对，请核对两端的配对状态和 Tailscale 连接，再刷新或改用配对码", http.StatusBadRequest)
				return
			}
			r = r.Clone(r.Context())
			r.Method, r.Body, r.ContentLength = http.MethodGet, nil, 0
			r.Header.Del("Content-Length")
		}
		proxy.ServeHTTP(w, r)
	}
}

// A manually installed, owner-only migration adapter may perform the old
// two-screen comparison over an already trusted channel. The panel can
// select only the last observed row, never a command or SSH options.
// It is absent in a default installation. The adapter must independently
// revalidate both identities, live discovery, scope and the current Node.
type legacyPair struct {
	Device, Node, Display, SHA256 string
	dir                           string
	busy                          sync.Mutex
}

func readLegacyPair() *legacyPair {
	root, err := os.UserConfigDir()
	if err != nil {
		return nil
	}
	dir := filepath.Join(root, "Moki", "personal-pair")
	binding := filepath.Join(dir, "binding.json")
	if !privateLegacyPath(dir, true) || !privateLegacyPath(binding, false) {
		return nil
	}
	b, err := os.ReadFile(binding)
	var p legacyPair
	if err != nil || json.Unmarshal(b, &p) != nil || len(p.Device) != 64 || len(p.Node) != 10 || p.Display == "" || pairing.DisplayName(p.Display) != p.Display {
		return nil
	}
	p.dir = dir
	if p.adapter() == "" {
		return nil
	}
	return &p
}

func (p *legacyPair) adapter() string {
	path := filepath.Join(p.dir, "adapter")
	if !privateLegacyPath(p.dir, true) || !privateLegacyPath(path, false) {
		return ""
	}
	b, err := os.ReadFile(path)
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(b)) != p.SHA256 {
		return ""
	}
	return path
}

func (p *legacyPair) run(ctx context.Context, a Action) bool {
	if a.Op != "personal-legacy" || a.Manage || a.Code != "" || a.Relay || a.Pin != "" || a.Device != p.Device || !p.busy.TryLock() {
		return false
	}
	defer p.busy.Unlock()
	row := pairing.Nearby{ID: a.ID, Address: a.Target, Path: pairing.Tailscale}
	ip := addressOf(row)
	if !ip.IsValid() {
		return false
	}
	local, _ := netip.ParseAddr(tailscaleIP(ctx, privateIPs()))
	d, ok := lookupPersonal(ctx, local, ip)
	if !ok || d.Ref != p.Device {
		return false
	}
	data, _ := json.Marshal(struct{ ID, Target, Device, Node string }{a.ID, a.Target, a.Device, p.Node})
	ctx, cancel := context.WithTimeout(ctx, 65*time.Second)
	defer cancel()
	path := p.adapter()
	if path == "" {
		return false
	}
	cmd := exec.CommandContext(ctx, path)
	cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "SSH_AUTH_SOCK=" + os.Getenv("SSH_AUTH_SOCK")}
	cmd.Stdin = bytes.NewReader(data)
	cmd.WaitDelay = time.Second
	return cmd.Run() == nil
}

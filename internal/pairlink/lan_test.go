package pairlink

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/internal/node"
	"github.com/yintamaa/life-agent/pkg/pairing"
)

func TestLANCertificateKeepsPhoneIdentity(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(t, err)
	pinned, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	must(t, err)
	for _, host := range []string{"192.0.2.1", "192.0.2.2"} {
		der, err := lanCertificate(host, key)
		must(t, err)
		cert, err := x509.ParseCertificate(der)
		must(t, err)
		if cert.Issuer.String() == "" || !bytes.Equal(cert.RawIssuer, cert.RawSubject) {
			t.Fatal("missing issuer on self-signed LAN certificate")
		}
		must(t, cert.CheckSignature(cert.SignatureAlgorithm, cert.RawTBSCertificate, cert.Signature))
		must(t, cert.VerifyHostname(host))
		if cert.NotAfter.Sub(cert.NotBefore) > 182*24*time.Hour {
			t.Fatal("LAN leaf no longer compatible with Apple TLS policy")
		}
		now := time.Now()
		get := rotatingCertificate(host, key, der, func() time.Time { return now })
		current, err := get(nil)
		must(t, err)
		now = now.AddDate(0, 0, 91)
		renewed, err := get(nil)
		must(t, err)
		if current == renewed || current.PrivateKey != renewed.PrivateKey {
			t.Fatal("expected a new leaf with the same pinned identity")
		}
		if !bytes.Equal(cert.RawSubjectPublicKeyInfo, pinned) {
			t.Fatal("LAN certificate changed the key pinned by paired phones")
		}
	}
}

// Exercise authorization without opening a private-network port on CI.
func TestPhoneEnrollment(t *testing.T) {
	dir := t.TempDir()
	h, err := NewHub(t.Context(), dir, "test", nil)
	must(t, err)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	must(t, err)
	defer ln.Close()
	h.lan.listener = ln
	h.lan.requests = map[string]map[*http.Request]context.CancelFunc{}
	h.lan.code = "G008B03NQK8N"
	h.lan.until = time.Now().Add(time.Minute)
	h.lan.pin = strings.Repeat("f", 64)
	const token = "test-phone"
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
	req := phoneRequest{Op: "pair", Code: h.lan.code, Name: "phone", ID: id}
	send := func(a phoneRequest, want int) phoneReply {
		t.Helper()
		buf, err := json.Marshal(a)
		must(t, err)
		w := httptest.NewRecorder()
		h.enroll(w, httptest.NewRequest("POST", "/link/phone", bytes.NewReader(buf)))
		if w.Code != want {
			t.Fatalf("%s status=%d: %s", a.Op, w.Code, w.Body.String())
		}
		var reply phoneReply
		if want == 200 {
			must(t, json.Unmarshal(w.Body.Bytes(), &reply))
		}
		return reply
	}
	h.lan.app = func(manager bool, w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("credential leaked to application")
		}
		fmt.Fprint(w, manager)
	}
	read := func(secret string, want int, body string) {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/tasks", nil)
		r.Header.Set("Authorization", "Bearer "+secret)
		w := httptest.NewRecorder()
		h.workbench(w, r)
		if w.Code != want || body != "" && w.Body.String() != body {
			t.Fatalf("workbench %d: %s", w.Code, w.Body.String())
		}
	}
	read(token, 401, "")
	bad := req
	bad.Code = "G008B03NQK80"
	send(bad, 403)
	h.last = time.Time{}
	q := send(req, 200)
	send(req, 429)
	if q.State != "pending" || h.view().Requests[0].Verify != "" {
		t.Fatal("pending challenge disclosed")
	}
	if h.act(Action{Op: "approve", ID: q.Key, Code: "bad"}) == nil {
		t.Fatal("bad confirmation accepted")
	}
	status := phoneRequest{Op: "check", ID: id, Key: q.Key}
	if send(status, 200).State != "denied" {
		t.Fatal("rejected challenge still active")
	}
	h.last = time.Time{}
	status.Key = send(req, 200).Key
	status.Op = "cancel"
	send(status, 200)
	if len(h.pending) != 0 {
		t.Fatal("cancelled challenge still active")
	}
	h.last = time.Time{}
	status.Op = "check"
	status.Key = send(req, 200).Key
	approve := func() error {
		return h.act(Action{Op: "approve", ID: status.Key, Code: pairing.PhoneDigits(h.lan.pin, id, status.Key)})
	}
	h.lan.until = time.Now().Add(-time.Minute)
	if approve() == nil {
		t.Fatal("expired invitation granted")
	}
	h.last = time.Time{}
	send(req, 403)
	h.last = time.Time{}
	h.lan.until = time.Now().Add(time.Minute)
	status.Key = send(req, 200).Key
	if send(status, 200).State != "pending" {
		t.Fatal("lost request")
	}
	read(token, 401, "")
	must(t, approve())
	if send(status, 200).State != "approved" || h.lan.code != "" || len(h.pending) != 0 {
		t.Fatal("approval did not consume invitation")
	}
	h.last = time.Time{}
	bad = req
	bad.ID = strings.Repeat("a", 64)
	send(bad, 403)
	read("different", 401, "")
	read(id, 401, "")
	read(token, 200, "false")
	must(t, h.act(Action{Op: "manage", ID: id, Manage: true}))
	read(token, 200, "true")
	saved, err := open(dir, "hub")
	must(t, err)
	if !saved.data.Peers[id].Manage || !saved.data.Peers[id].Mobile {
		t.Fatal("grant lost after restart")
	}
	must(t, h.act(Action{Op: "manage", ID: id}))
	read(token, 200, "false")
	connected, done := make(chan struct{}), make(chan struct{})
	h.lan.app = func(_ bool, _ http.ResponseWriter, r *http.Request) { close(connected); <-r.Context().Done() }
	go func() {
		defer close(done)
		r := httptest.NewRequest("GET", "/api/events", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		h.workbench(httptest.NewRecorder(), r)
	}()
	<-connected
	must(t, h.act(Action{Op: "revoke", ID: id}))
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("revoke left stream open")
	}
	if h.lan.listener != nil {
		t.Fatal("last revoke must close private listener")
	}
	read(token, 401, "")
	saved, err = open(dir, "hub")
	must(t, err)
	if len(saved.data.Peers) != 0 {
		t.Fatal("revoke was not durable")
	}
}

func TestEmbeddedDefaultsToLocalAndRejectsSelf(t *testing.T) {
	cfg := node.Config{Name: "local", DataDir: t.TempDir(), Outside: node.OutsideConfig{Disabled: true}}
	h, err := NewHub(t.Context(), cfg.DataDir, "self", nil)
	must(t, err)
	local, err := node.New(cfg, nil, "/bin/true")
	must(t, err)
	attached := false
	n, err := h.NewEmbedded(cfg, "/bin/true", local, func(on bool) { attached = on })
	must(t, err)
	defer n.Close()
	if !attached || n.view().Active != "local" || n.cfg.Name == "local" || h.lan.listener != nil {
		t.Fatal("unsafe or missing default")
	}
	ts := httptest.NewServer(http.HandlerFunc(h.Direct))
	defer ts.Close()
	if err := n.act(Action{Op: "pair", Address: ts.URL, Code: h.view().Code}); err == nil || !strings.Contains(err.Error(), "本机") {
		t.Fatal(err)
	}
	if len(h.view().Requests) > 0 || len(n.view().Requests) > 0 {
		t.Fatal("orphan self request")
	}
	if n.act(Action{Op: "switch", ID: "off"}) == nil || !attached {
		t.Fatal("local link lost")
	}
}

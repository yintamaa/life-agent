package extension

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	connector "github.com/yintamaa/life-agent/pkg/channel"
)

func TestOutboundSelection(t *testing.T) {
	good := outboundOption{OptionKey: "a", Identity: "user", ChatScope: "owner_dm", ResolvedTarget: "dm"}
	plan := outboundPlan{Supported: true, CanonicalTarget: "dm", Options: []outboundOption{good}}
	if !plan.allows("dm", "a") || plan.allows("other", "a") || plan.allows("dm", "other") {
		t.Fatal("target or identity")
	}
	for _, change := range []func(*outboundPlan){
		func(p *outboundPlan) { p.Supported = false },
		func(p *outboundPlan) { p.CanonicalTarget = "other" },
		func(p *outboundPlan) { p.Options = append(p.Options, good) },
		func(p *outboundPlan) { p.Options[0].ResolvedTarget = "other" },
		func(p *outboundPlan) { p.Options[0].Identity = "bot" },
		func(p *outboundPlan) { p.Options[0].ChatScope = "unknown" },
		func(p *outboundPlan) { p.Options[0].Disabled = true },
	} {
		bad := plan
		bad.Options = []outboundOption{good}
		change(&bad)
		if _, fingerprint := bad.ownerOption("dm"); fingerprint != "" || bad.allows("dm", "a") {
			t.Fatalf("allowed %+v", bad)
		}
	}
}

func TestManualSendRechecksIdentity(t *testing.T) {
	p, err := Inspect(Config{Dir: fixture(t)})
	if err != nil {
		t.Fatal(err)
	}
	p.manualSend = true
	ctx := t.Context()
	s, err := p.start(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.close()
	a := &Archive{pkg: p}
	a.live.Store(s)
	token, err := a.PrepareManual(ctx, "c")
	if err != nil || token == "" || a.CanSendTo("c") {
		t.Fatal("expected manual send only", err)
	}
	if _, err := a.SendManual(ctx, "c", "", "switch", "k", token); err == nil {
		t.Fatal("changed account")
	}
	if ref, err := a.SendManual(ctx, "c", "", "text", "k2", token); err != nil || ref != "m" {
		t.Fatal(ref, err)
	}
	a.live.Store(nil)
	if _, err := a.SendManual(ctx, "c", "", "text", "k3", token); err == nil {
		t.Fatal("signed out")
	}
}

func TestOutboundRequiresVerifiedBinding(t *testing.T) {
	cfg := Config{Enabled: true, Dir: fixture(t), OutboundBindings: map[string]string{"c": "bound", "other": "expired"}}
	if _, err := Inspect(cfg); err == nil {
		t.Fatal("missing manifest capability")
	}
	path := filepath.Join(cfg.Dir, "persona-extension.json")
	if err := os.WriteFile(path, []byte(strings.Replace(sample, `"actions"`, `"outbound_send"`, 1)), 0600); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	p, err := Inspect(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, err := p.start(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.close()
	a := &Archive{pkg: p}
	a.live.Store(s)
	if a.CanSend() || a.CanSendTo("c") {
		t.Fatal("unverified")
	}
	a.refreshOutbound(ctx, s, "demo")
	if !a.CanSend() || !a.CanSendTo("c") || a.CanSendTo("other") || a.CanSendTo("unknown") {
		t.Fatal("invalid scope")
	}
	for _, err := range []error{
		a.Send(ctx, "c", "text"),
		a.SendOnce(ctx, "c", "quote", "text", "k"),
		a.SendOnce(ctx, "c", "", "text", ""),
		a.SendOnce(ctx, "other", "", "text", "k"),
	} {
		if !errors.Is(err, connector.ErrSendUnsupported) {
			t.Fatal(err)
		}
	}
	if err := a.SendOnce(ctx, "c", "", "missing", "k1"); !errors.Is(err, ErrDeliveryUnknown) {
		t.Fatal(err)
	}
	if err := a.SendOnce(ctx, "c", "", "switch", "k2"); err == nil || a.CanSendTo("c") {
		t.Fatal("changed identity")
	}
	a.refreshOutbound(ctx, s, "demo")
	if err := a.SendOnce(ctx, "c", "", "text", "k3"); err != nil {
		t.Fatal(err)
	}
	a.live.Store(nil)
	if a.CanSend() || a.CanSendTo("c") {
		t.Fatal("offline")
	}
}

func TestReplyThread(t *testing.T) {
	if got, err := replyThread("c", "Yw:bQ"); err != nil || got != "c:m" {
		t.Fatal(got, err)
	}
	for _, pair := range [][2]string{{"other", "Yw:bQ"}, {"c", "Yw:"}, {"c", "Yw:bQ=="}, {"c", "Yw:bQ\n"}, {"c", "Yw:Og"}, {"c", "Yw:MA"}, {"c", "Yw:AA"}, {"c:d", "Yzpk:bQ"}} {
		if _, err := replyThread(pair[0], pair[1]); err == nil {
			t.Errorf("accepted invalid thread %q", pair)
		}
	}
}

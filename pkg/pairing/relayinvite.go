package pairing

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
)

//go:embed default-relay.txt
var bundledRelay string

// DefaultRelay is empty in distributions without an approved service. The
// public origin is shared with the two native clients, never a registration key.
func DefaultRelay() string { return RelayRoot(strings.TrimSpace(bundledRelay)) }

func RelayRoot(raw string) string {
	if raw == "" || !(Routes{Relay: raw}).Valid() {
		return ""
	}
	return strings.TrimSuffix(raw, "/")
}

// RelayInvite only describes a single, expiring relay invitation. The two
// pins belong to different existing TLS transports. Do not put a permanent
// lookup code, an authorization token or private interface addresses here.
type RelayInvite struct {
	Code, Pin, Node, Relay string
}

const RelayPrefix = "life-agent:pair:3:"

var ErrRelayInvite = errors.New("跨网邀请不完整，请在电脑上重新复制邀请或扫码")

func isPin(v string) bool { return len(v) == 64 && strings.Trim(v, "0123456789abcdef") == "" }

func IsMatchCode(code string) bool {
	return len(code) == 9 && strings.Trim(code, "0123456789") == ""
}

func (i RelayInvite) valid() bool {
	return IsMatchCode(i.Code) && isPin(i.Pin) && isPin(i.Node) && RelayRoot(i.Relay) != ""
}

func (i RelayInvite) QR() (string, error) {
	if !i.valid() {
		return "", ErrRelayInvite
	}
	b, err := json.Marshal(i)
	if err != nil {
		return "", err
	}
	return RelayPrefix + base64.RawURLEncoding.EncodeToString(b), nil
}

func ParseRelayInvite(raw string) (RelayInvite, error) {
	var v RelayInvite
	text := strings.TrimSpace(raw)
	if len(raw) > 2048 || !strings.HasPrefix(text, RelayPrefix) {
		return v, ErrRelayInvite
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(text, RelayPrefix))
	if err != nil || json.Unmarshal(b, &v) != nil || !v.valid() {
		return RelayInvite{}, ErrRelayInvite
	}
	v.Relay = RelayRoot(v.Relay)
	return v, nil
}

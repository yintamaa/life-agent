package pairing

import (
	"encoding/json"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// A name is display text only, never an address, identity or authorization.
func DisplayName(s string) string {
	s = strings.TrimSpace(s)
	if !utf8.ValidString(s) || utf8.RuneCountInString(s) > 48 ||
		strings.IndexFunc(s, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return ""
	}
	return s
}

type tailMachine struct {
	ID, HostName, DNSName, PublicKey string
	UserID, Sharer                   uint64
	Online, Expired, ShareeNode      bool
	KeyExpiry                        time.Time
	Tags                             []string
	TailscaleIPs                     []netip.Addr
}

type tailState struct {
	BackendState string
	Self         tailMachine
	Peer         map[string]tailMachine
}

func (p tailMachine) personal(account uint64) bool {
	return p.Online && p.UserID != 0 && (account == 0 || p.UserID == account) &&
		!p.Expired && (p.KeyExpiry.IsZero() || p.KeyExpiry.After(time.Now())) &&
		!p.ShareeNode && p.Sharer == 0 && len(p.Tags) == 0
}

func (p tailMachine) name() string {
	if label := DisplayName(p.HostName); label != "" {
		return label
	}
	short, _, _ := strings.Cut(p.DNSName, ".")
	return DisplayName(short)
}

func (s *tailState) load(raw []byte, local netip.Addr, expected uint64) bool {
	return json.Unmarshal(raw, s) == nil && s.BackendState == "Running" &&
		s.Self.personal(expected) && slices.Contains(s.Self.TailscaleIPs, local) &&
		IPPath(local.String()) == Tailscale
}

// TailscaleAudience reads the local client's status. Zero means the source
// could not be verified. A valid personal account can have no online peers.
// If expected is non-zero, changing accounts suspends the saved choice.
// The account is local policy state. Never include it in a beacon.
func TailscaleAudience(raw []byte, local netip.Addr, expected uint64) (account uint64, devices []netip.Addr) {
	var s tailState
	if !s.load(raw, local, expected) {
		return 0, nil
	}
	for _, p := range s.Peer {
		if !p.personal(s.Self.UserID) {
			continue
		}
		for _, ip := range p.TailscaleIPs {
			if ip != local && IPPath(ip.String()) == Tailscale {
				devices = append(devices, ip)
				break
			}
		}
		if len(devices) == 64 {
			break
		}
	}
	return s.Self.UserID, devices
}

// TailscaleName is for directed announcements to personal devices only.
func TailscaleName(raw []byte, local netip.Addr, expected uint64) string {
	var s tailState
	if !s.load(raw, local, expected) {
		return ""
	}
	return s.Self.name()
}

// PersonalDevice is a local view of two machines. Ref is scoped to the
// account and this pair. It isn't a credential and never goes on the wire.
type PersonalDevice struct {
	Name, Ref string
	Account   uint64
}

// TailscaleIdentity requires independent status and WhoIs responses from
// the system client for the actual endpoint. Never use forwarded headers,
// an advertised name or the shared address range as proof of membership.
func TailscaleIdentity(status, whois []byte, local, remote netip.Addr) (PersonalDevice, bool) {
	var zero PersonalDevice
	var s tailState
	if local == remote || IPPath(remote.String()) != Tailscale || !s.load(status, local, 0) || s.Self.ID == "" {
		return zero, false
	}
	var p tailMachine
	for _, peer := range s.Peer {
		if slices.Contains(peer.TailscaleIPs, remote) {
			if p.ID != "" || peer.ID == "" {
				return zero, false
			}
			p = peer
		}
	}
	if !p.personal(s.Self.UserID) || p.ID == s.Self.ID || p.PublicKey == "" {
		return zero, false
	}
	var w struct {
		Node struct {
			StableID, Key       string
			User, Sharer        uint64
			Tags                []string
			Addresses           []netip.Prefix
			Expired, ShareeNode bool
			Online              *bool
			KeyExpiry           time.Time
		}
		UserProfile struct{ ID uint64 }
	}
	if json.Unmarshal(whois, &w) != nil {
		return zero, false
	}
	n := w.Node
	if n.StableID != p.ID || n.Key != p.PublicKey || n.User != p.UserID || w.UserProfile.ID != p.UserID ||
		len(n.Tags) != 0 || n.Sharer != 0 || n.ShareeNode || n.Expired || n.Online != nil && !*n.Online ||
		!n.KeyExpiry.IsZero() && !n.KeyExpiry.After(time.Now()) || !slices.Contains(n.Addresses, netip.PrefixFrom(remote, 32)) {
		return zero, false
	}
	ref := fingerprint([]byte("moki-personal-v1\x00" + strconv.FormatUint(p.UserID, 10) + "\x00" + s.Self.ID + "\x00" + p.ID))
	return PersonalDevice{Name: p.name(), Ref: ref, Account: p.UserID}, true
}

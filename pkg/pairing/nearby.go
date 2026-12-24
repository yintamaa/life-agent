package pairing

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A Beacon identifies a nearby private listener. It is public,
// never an invitation code, device identity or proof of authorization.
const (
	ServiceType = "_moki-hub._tcp"
	BeaconPort  = 32159 // UDP, unicast on a verified Tailscale interface only
	BeaconAge   = 10 * time.Second
)

func NewBeacon() string {
	var id [12]byte
	rand.Read(id[:])
	return "moki-" + hex.EncodeToString(id[:])
}

func BeaconLabel(id string) string {
	if len(id) != 29 || !strings.HasPrefix(id, "moki-") || strings.Trim(id[5:], "0123456789abcdef") != "" {
		return ""
	}
	return strings.ToUpper(id[5:11])
}

type Nearby struct {
	ID, Label, Address string
	Path               Path
	Display            string `json:",omitempty"` // presentation only, never authorize by name
	Pin                string `json:",omitempty"` // directed Tailscale announcement, public TLS key digest
	Machine            string `json:",omitempty"` // corroborated system name, not a remote nickname
	Device             string `json:",omitempty"` // local presentation, derived from the system client
	Method             string `json:",omitempty"` // local capability, never accepted from the wire
}

// Only use the source address of a private announcement, never a URL from
// its payload. Joining is always an explicit action after choosing a row.
func Candidate(id string, source netip.AddrPort, path Path) (Nearby, bool) {
	label := BeaconLabel(id)
	address := "https://" + source.String()
	if label == "" || (path != LAN && path != Tailscale) || PrivatePath(address) != path {
		return Nearby{}, false
	}
	return Nearby{ID: id, Label: label, Address: address, Path: path}, true
}

// DirectCode binds a typed invitation to the chosen listener. Never follow
// a different address, relay or port just because the user pasted its code.
func (n Nearby) DirectCode(raw string) (string, error) {
	ap, suffix, err := ParseInvite(raw)
	if err != nil {
		return "", err
	}
	expected, ok := Candidate(n.ID, ap, n.Path)
	if !ok || expected.Address != n.Address || expected.Label != n.Label {
		return "", errors.New("配对码与所选 Hub 或线路不符，请核对电脑和网络")
	}
	return Invite(ap, suffix)
}

func (n Nearby) Datagram() string {
	return "MOKI1 " + n.ID + " " + n.Address[strings.LastIndex(n.Address, ":")+1:]
}

// PersonalDatagram is sent alongside MOKI1, only to personal devices.
// It pins the direct listener before first contact. Neither packet grants access.
func (n Nearby) PersonalDatagram(pin, name string) string {
	if n.Path != Tailscale || !validPin(pin) || BeaconLabel(n.ID) == "" {
		return ""
	}
	if name = DisplayName(name); name == "" {
		name = "Moki"
	}
	return "MOKI2" + n.Datagram()[5:] + " " + pin + " " + name
}

func validPin(pin string) bool {
	return len(pin) == 64 && strings.Trim(pin, "0123456789abcdef") == ""
}

func ParseDatagram(msg string, from netip.Addr) (Nearby, bool) {
	if len(msg) > 107 && len(msg) <= 300 && strings.HasPrefix(msg, "MOKI2 ") && msg[41] == ' ' && msg[106] == ' ' {
		n, ok := ParseDatagram("MOKI1"+msg[5:41], from)
		if ok && validPin(msg[42:106]) && DisplayName(msg[107:]) == msg[107:] {
			n.Pin, n.Display = msg[42:106], msg[107:]
			return n, true
		}
		return Nearby{}, false
	}
	if len(msg) != 41 || !strings.HasPrefix(msg, "MOKI1 ") || msg[35] != ' ' {
		return Nearby{}, false
	}
	port, err := strconv.ParseUint(msg[36:], 10, 16)
	if err != nil {
		return Nearby{}, false
	}
	return Candidate(msg[6:35], netip.AddrPortFrom(from, uint16(port)), Tailscale)
}

// NearbyList is owned by the host's discovery session. Keep the two routes
// separate so a stale LAN advertisement cannot hide a usable VPN route.
type NearbyList map[Nearby]time.Time

func (l NearbyList) Observe(n Nearby, now time.Time, goodbye bool) {
	// A legacy announcement must neither erase a current pin nor extend
	// its lifetime. A changed advertisement replaces exactly one endpoint.
	for old, until := range l {
		if n.ID == old.ID && n.Address == old.Address && n.Path == old.Path {
			if !goodbye && n.Pin == "" && old.Pin != "" && now.Before(until) {
				return
			}
			delete(l, old)
		}
	}
	if goodbye {
		return
	}
	if len(l) >= 32 {
		l.prune(now)
		if _, exists := l[n]; !exists && len(l) >= 32 {
			return
		}
	}
	l[n] = now.Add(BeaconAge)
}

func (l NearbyList) prune(now time.Time) {
	for n, until := range l {
		if !now.Before(until) {
			delete(l, n)
		}
	}
}

func (l NearbyList) Live(now time.Time) []Nearby {
	l.prune(now)
	var list []Nearby
	for n := range l {
		list = append(list, n)
	}
	slices.SortFunc(list, func(a, b Nearby) int {
		if a.ID != b.ID {
			return strings.Compare(a.ID, b.ID)
		}
		if a.Path != b.Path {
			return strings.Compare(string(a.Path), string(b.Path))
		}
		return strings.Compare(a.Address, b.Address)
	})
	return list
}

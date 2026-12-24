package pairing

import (
	"encoding/json"
	"net/netip"
	"slices"
)

// TailscaleAudience reads the local client's status. Zero means the source
// could not be verified. A valid personal account can have no online peers.
// If expected is non-zero, changing accounts suspends the saved choice.
// The account is local policy state. Never include it in a beacon.
func TailscaleAudience(raw []byte, local netip.Addr, expected uint64) (account uint64, devices []netip.Addr) {
	type peer struct {
		UserID       uint64
		Online       bool
		Tags         []string
		TailscaleIPs []netip.Addr
	}
	var s struct {
		BackendState string
		Self         peer
		Peer         map[string]peer
	}
	if json.Unmarshal(raw, &s) != nil || s.BackendState != "Running" || !s.Self.Online || s.Self.UserID == 0 ||
		(expected != 0 && expected != s.Self.UserID) || len(s.Self.Tags) > 0 ||
		!slices.Contains(s.Self.TailscaleIPs, local) || IPPath(local.String()) != Tailscale {
		return 0, nil
	}
	for _, p := range s.Peer {
		if !p.Online || len(p.Tags) > 0 || p.UserID != s.Self.UserID {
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

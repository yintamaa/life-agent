package pairing

import "maps"

// PersonalAccess remembers local revocations, not an approval switch.
// Devices maps app credentials to the pair-scoped ref from TailscaleIdentity.
// Neither table is part of advertisements or management responses.
type PersonalAccess struct {
	Devices map[string]string `json:",omitempty"`
	Revoked map[string]bool   `json:",omitempty"`
}

// Allows applies after verifying both endpoints of a personal connection.
// A different credential on a revoked machine still needs explicit approval.
func (a PersonalAccess) Allows(id string, d PersonalDevice) bool {
	return id != "" && d.Account != 0 && d.Ref != "" &&
		!a.Revoked["id:"+id] && !a.Revoked["device:"+d.Ref]
}

// Paired and Revoke return independent updates so a failed disk write
// cannot apply part of an access change.
func (a PersonalAccess) Paired(id string, d PersonalDevice) PersonalAccess {
	if id == "" || d.Ref == "" || d.Account == 0 {
		return a
	}
	a.Devices = maps.Clone(a.Devices)
	if a.Devices == nil {
		a.Devices = make(map[string]string)
	}
	a.Devices[id] = d.Ref
	// Only explicit approval can restore a previously revoked pairing.
	a.Revoked = maps.Clone(a.Revoked)
	delete(a.Revoked, "id:"+id)
	delete(a.Revoked, "device:"+d.Ref)
	return a
}

func (a PersonalAccess) Revoke(id string) PersonalAccess {
	a.Revoked = maps.Clone(a.Revoked)
	if a.Revoked == nil {
		a.Revoked = make(map[string]bool)
	}
	a.Revoked["id:"+id] = true
	if ref := a.Devices[id]; ref != "" {
		a.Revoked["device:"+ref] = true
		a.Devices = maps.Clone(a.Devices)
		delete(a.Devices, id)
	}
	return a
}

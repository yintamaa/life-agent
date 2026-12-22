package pairing

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"errors"
)

// Registration is used only on the managed relay's waiting socket. It
// proves ownership of the advertised route, never authorizes a device.
// The relay chooses a fresh challenge for every socket. No signing key
// or shared operator password is distributed to clients.
type Registration struct {
	Certificate []byte `json:",omitempty"` // existing Node transport identity
	PhoneKey    []byte `json:",omitempty"` // existing phone service SPKI
	Code        string `json:",omitempty"` // short-lived alias, never a private invite
	Signature   []byte
}

var errRegistration = errors.New("无法验证中继登记，请检查双方版本")

func registrationMessage(challenge, route string) []byte {
	return []byte("life-agent:relay:wait:v1\n" + challenge + "\n" + route)
}

// Register signs a single registration for this identity, its phone
// listener, or either alias of the current one-time invitation.
func (id Identity) Register(challenge, route, code string, phone *ecdsa.PrivateKey) (Registration, error) {
	var p Registration
	if !isPin(challenge) {
		return p, errRegistration
	}
	msg := registrationMessage(challenge, route)
	alias := IsMatchCode(code) && (route == code || route == PhoneRoute(code))
	if alias || (route == id.ID && code == "") {
		if len(id.cert.Certificate) != 1 {
			return p, errRegistration
		}
		p.Certificate = id.cert.Certificate[0]
		p.Code = code
		p.Signature = ed25519.Sign(id.cert.PrivateKey.(ed25519.PrivateKey), msg)
		return p, nil
	}
	if phone == nil || code != "" || phone.Curve != elliptic.P256() {
		return p, errRegistration
	}
	der, err := x509.MarshalPKIXPublicKey(&phone.PublicKey)
	if err != nil || fingerprint(der) != route {
		return p, errRegistration
	}
	p.PhoneKey = der
	sum := sha256.Sum256(msg)
	p.Signature, err = ecdsa.SignASN1(rand.Reader, phone, sum[:])
	return p, err
}

// Owner verifies the response against the socket's exact challenge and
// route. Both aliases must be reserved by the same Hub at the relay.
func (p Registration) Owner(challenge, route string) (string, error) {
	if !isPin(challenge) {
		return "", errRegistration
	}
	msg := registrationMessage(challenge, route)
	if len(p.Certificate) != 0 && len(p.PhoneKey) == 0 {
		id := fingerprint(p.Certificate)
		if p.Code == "" {
			if route != id {
				return "", errRegistration
			}
		} else if !IsMatchCode(p.Code) || (route != p.Code && route != PhoneRoute(p.Code)) {
			return "", errRegistration
		}
		cert, err := x509.ParseCertificate(p.Certificate)
		if err == nil {
			key, ok := cert.PublicKey.(ed25519.PublicKey)
			if ok && ed25519.Verify(key, msg, p.Signature) {
				return id, nil
			}
		}
	} else if len(p.PhoneKey) != 0 && len(p.Certificate) == 0 && p.Code == "" && fingerprint(p.PhoneKey) == route {
		raw, err := x509.ParsePKIXPublicKey(p.PhoneKey)
		key, ok := raw.(*ecdsa.PublicKey)
		sum := sha256.Sum256(msg)
		if err == nil && ok && key.Curve == elliptic.P256() && ecdsa.VerifyASN1(key, sum[:], p.Signature) {
			return route, nil
		}
	}
	return "", errRegistration
}

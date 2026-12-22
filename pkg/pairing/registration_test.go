package pairing

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"strings"
	"testing"
)

func TestManagedRegistration(t *testing.T) {
	id, err := FromSeed(NewSeed())
	if err != nil {
		t.Fatal(err)
	}
	phone, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKIXPublicKey(&phone.PublicKey)
	pin := fingerprint(der)
	challenge := strings.Repeat("a", 64)
	code := "012345678"
	for _, tc := range []struct{ route, alias, owner string }{
		{id.ID, "", id.ID}, {pin, "", pin}, {code, code, id.ID}, {PhoneRoute(code), code, id.ID},
	} {
		p, err := id.Register(challenge, tc.route, tc.alias, phone)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := p.Owner(challenge, tc.route); err != nil || got != tc.owner {
			t.Fatalf("owner %q %v", got, err)
		}
		if _, err := p.Owner(strings.Repeat("b", 64), tc.route); err == nil {
			t.Fatal("reused challenge")
		}
		if _, err := p.Owner(challenge, strings.Repeat("c", 64)); err == nil {
			t.Fatal("registered another route")
		}
		p.Signature[0] ^= 1
		if _, err := p.Owner(challenge, tc.route); err == nil {
			t.Fatal("accepted invalid registration")
		}
	}
	if _, err := id.Register(challenge, strings.Repeat("c", 64), "", phone); err == nil {
		t.Fatal("signed unrelated route")
	}
	if _, err := id.Register("invalid", id.ID, "", phone); err == nil {
		t.Fatal("signed invalid challenge")
	}
}

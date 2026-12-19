// Package pairing provides persistent device identities and a TLS channel for
// pairing over an untrusted duplex transport. Hosts must compare the displayed
// code out of band on first contact, then pin the peer ID on subsequent calls.
package pairing

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/url"
	"time"
)

type Identity struct {
	ID   string
	cert tls.Certificate
}

func NewSeed() []byte { b := make([]byte, ed25519.SeedSize); rand.Read(b); return b }
func Code() string {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000000))
	if err != nil {
		panic(err)
	}
	return fmt.Sprintf("%09d", n.Int64())
}
func fingerprint(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }

func FromSeed(seed []byte) (Identity, error) {
	if len(seed) != ed25519.SeedSize {
		return Identity{}, errors.New("invalid device seed")
	}
	k := ed25519.NewKeyFromSeed(seed)
	t := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Unix(0, 0), NotAfter: time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC), KeyUsage: x509.KeyUsageDigitalSignature}
	der, err := x509.CreateCertificate(rand.Reader, t, t, k.Public(), k)
	if err != nil {
		return Identity{}, err
	}
	return Identity{fingerprint(der), tls.Certificate{Certificate: [][]byte{der}, PrivateKey: k}}, nil
}

type Channel struct {
	*tls.Conn
	Peer, Verify string
}

func (id Identity) Connect(ctx context.Context, raw net.Conn, server bool, pin string) (*Channel, error) {
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{id.cert}, SessionTicketsDisabled: true}
	// Self-signed identities. TLS proves possession, the host verifies the
	// channel binding at enrollment and pins the certificate thereafter.
	var c *tls.Conn
	if server {
		cfg.ClientAuth = tls.RequireAnyClientCert
		c = tls.Server(raw, cfg)
	} else {
		cfg.InsecureSkipVerify = true
		c = tls.Client(raw, cfg)
	}
	if err := c.HandshakeContext(ctx); err != nil {
		return nil, err
	}
	state := c.ConnectionState()
	peer := fingerprint(state.PeerCertificates[0].Raw)
	if pin != "" && peer != pin {
		return nil, errors.New("Hub 身份不匹配")
	}
	b, err := state.ExportKeyingMaterial("EXPORTER-lifeagent-pair-v1", nil, 8)
	if err != nil {
		return nil, err
	}
	return &Channel{c, peer, fmt.Sprintf("%012d", binary.BigEndian.Uint64(b)%1000000000000)}, nil
}

// Endpoint allows unencrypted outer WebSockets only on loopback for local tests.
func Endpoint(address string) (string, error) {
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("请填写 HTTPS 服务根地址")
	}
	switch {
	case u.Scheme == "https":
		return "wss://" + u.Host, nil
	case u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()):
		return "ws://" + u.Host, nil
	}
	return "", errors.New("非本机地址必须使用 HTTPS")
}

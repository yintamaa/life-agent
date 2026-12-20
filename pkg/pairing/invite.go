// Compact, self-routing invitations for a private IPv4 network. The code is
// only a locator and an expiring invitation. It never grants access by itself.
package pairing

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
)

const FirstPort = 32160
const Ports = 32
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

var routes = []struct {
	first uint32
	size  uint32
}{
	{0x0a000000, 1 << 24}, {0xc0a80000, 1 << 16}, {0xac100000, 1 << 20}, {0x64400000, 1 << 22},
}

var ErrCode = errors.New("请输入电脑显示的 12 位 Hub 配对码")

// Invite packs a private address, one of 32 ports and a nine-digit challenge
// into twelve human-readable characters (25 + 5 + 30 bits).
func Invite(ap netip.AddrPort, code string) (string, error) {
	if !ap.Addr().Is4() || ap.Port() < FirstPort || ap.Port() >= FirstPort+Ports || len(code) != 9 {
		return "", ErrCode
	}
	n, err := strconv.ParseUint(code, 10, 30)
	if err != nil {
		return "", ErrCode
	}
	ip := ap.Addr().As4()
	addr := binary.BigEndian.Uint32(ip[:])
	var start uint32
	for _, r := range routes {
		if addr >= r.first && addr-r.first < r.size {
			bits := uint64(start+addr-r.first)<<35 | uint64(ap.Port()-FirstPort)<<30 | n
			var b [12]byte
			for i := range b {
				b[11-i] = alphabet[bits&31]
				bits >>= 5
			}
			return string(b[:]), nil
		}
		start += r.size
	}
	return "", ErrCode
}

func ParseInvite(text string) (netip.AddrPort, string, error) {
	text = strings.NewReplacer(" ", "", "-", "", "O", "0", "I", "1", "L", "1").Replace(strings.ToUpper(strings.TrimSpace(text)))
	var empty netip.AddrPort
	if len(text) != 12 {
		return empty, "", ErrCode
	}
	var bits uint64
	for i := range text {
		n := strings.IndexByte(alphabet, text[i])
		if n < 0 {
			return empty, "", ErrCode
		}
		bits = bits<<5 | uint64(n)
	}
	suffix := bits & ((1 << 30) - 1)
	if suffix >= 1_000_000_000 {
		return empty, "", ErrCode
	}
	offset := uint32(bits >> 35)
	for _, r := range routes {
		if offset < r.size {
			var ip [4]byte
			binary.BigEndian.PutUint32(ip[:], r.first+offset)
			return netip.AddrPortFrom(netip.AddrFrom4(ip), FirstPort+uint16(bits>>30&31)), fmt.Sprintf("%09d", suffix), nil
		}
		offset -= r.size
	}
	return empty, "", ErrCode
}

// PhoneDigits binds the confirmation shown on both devices to the Hub key,
// the phone's credential digest and the Hub's fresh request identifier.
func PhoneDigits(pin, device, challenge string) string {
	sum := sha256.Sum256([]byte("life-agent-phone-v1\n" + pin + "\n" + device + "\n" + challenge))
	return fmt.Sprintf("%08d", binary.BigEndian.Uint32(sum[:4])%100000000)
}

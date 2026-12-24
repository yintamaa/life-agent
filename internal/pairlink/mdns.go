package pairlink

import (
	"context"
	"net"
	"net/netip"
	"os/exec"
	goruntime "runtime"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
	"golang.org/x/net/dns/dnsmessage"
	"golang.org/x/net/ipv4"
)

const serviceName = pairing.ServiceType + ".local."

var group = &net.UDPAddr{IP: net.IPv4(224, 0, 0, 251), Port: 5353}

// All records fit in one packet. Omit machine and account names, long-lived
// identifiers, the real pairing code and other interface addresses.
func announcement(id string, ap netip.AddrPort, ttl uint32, display string) ([]byte, error) {
	txt := []string{"v=1", "ip=" + ap.Addr().String()}
	if label := pairing.DisplayName(display); label != "" {
		txt = append(txt, "name="+label)
	}
	service := dnsmessage.MustNewName(serviceName)
	instance := dnsmessage.MustNewName(id + "." + serviceName)
	host := dnsmessage.MustNewName(id + ".local.")
	header := func(name dnsmessage.Name) dnsmessage.ResourceHeader {
		return dnsmessage.ResourceHeader{Name: name, Class: dnsmessage.ClassINET | 0x8000, TTL: ttl}
	}
	ptr := header(service)
	ptr.Class = dnsmessage.ClassINET
	msg := dnsmessage.Message{Header: dnsmessage.Header{Response: true, Authoritative: true},
		Answers: []dnsmessage.Resource{
			{Header: ptr, Body: &dnsmessage.PTRResource{PTR: instance}},
			{Header: header(instance), Body: &dnsmessage.SRVResource{Target: host, Port: ap.Port()}},
			{Header: header(instance), Body: &dnsmessage.TXTResource{TXT: txt}},
			{Header: header(host), Body: &dnsmessage.AResource{A: ap.Addr().As4()}},
		}}
	return msg.Pack()
}

func readAnnouncements(data []byte, from netip.Addr, report func(pairing.Nearby, bool)) {
	var msg dnsmessage.Message
	if len(data) > 1500 || msg.Unpack(data) != nil || !msg.Response || !msg.Authoritative {
		return
	}
	records := append(msg.Answers, msg.Additionals...)
	labels := map[dnsmessage.Name]string{}
	for _, r := range records {
		if txt, ok := r.Body.(*dnsmessage.TXTResource); ok {
			for _, field := range txt.TXT {
				if value, ok := strings.CutPrefix(field, "name="); ok {
					labels[r.Header.Name] = pairing.DisplayName(value)
				}
			}
		}
	}
	for _, r := range records {
		srv, ok := r.Body.(*dnsmessage.SRVResource)
		if !ok {
			continue
		}
		id, ok := strings.CutSuffix(r.Header.Name.String(), "."+serviceName)
		if !ok || srv.Target.String() != id+".local." {
			continue
		}
		n, ok := pairing.Candidate(id, netip.AddrPortFrom(from, srv.Port), pairing.LAN)
		if ok {
			n.Display = labels[r.Header.Name]
			report(n, r.Header.TTL == 0)
		}
	}
}

func localLANs() map[netip.Addr]*net.Interface {
	out := map[netip.Addr]*net.Interface{}
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagMulticast == 0 || iface.Flags&(net.FlagLoopback|net.FlagPointToPoint) != 0 {
			continue
		}
		addresses, _ := iface.Addrs()
		for _, raw := range addresses {
			prefix, err := netip.ParsePrefix(raw.String())
			if err == nil && pairing.IPPath(prefix.Addr().String()) == pairing.LAN {
				out[prefix.Addr()] = &iface
			}
		}
	}
	return out
}

func multicast(iface *net.Interface) (*net.UDPConn, error) {
	conn, err := net.ListenMulticastUDP("udp4", iface, group)
	if err != nil {
		return nil, err
	}
	p := ipv4.NewPacketConn(conn)
	if err = p.SetMulticastInterface(iface); err == nil {
		err = p.SetMulticastTTL(255)
	}
	if err == nil {
		err = p.SetMulticastLoopback(true)
	}
	if err != nil {
		conn.Close()
		return nil, err
	}
	return conn, nil
}

// Native Bonjour registrations send a short initial burst. Issue a PTR
// query too so a later browser can discover one already on the network.
func queryServices(ctx context.Context, conn *net.UDPConn) {
	msg := dnsmessage.Message{Questions: []dnsmessage.Question{{
		Name: dnsmessage.MustNewName(serviceName), Type: dnsmessage.TypePTR, Class: dnsmessage.ClassINET,
	}}}
	raw, err := msg.Pack()
	if err != nil {
		return
	}
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for ctx.Err() == nil {
		if _, err = conn.WriteToUDP(raw, group); err != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// Re-announce with a short TTL so a late joiner (including a phone) sees
// the service without needing a cache or a directory. A goodbye revokes
// the cached record. Hub authorization independently enforces expiry.
func advertiseLAN(ctx context.Context, id string, ap netip.AddrPort, display string) error {
	iface := localLANs()[ap.Addr()]
	if iface == nil {
		return net.ErrClosed
	}
	if goruntime.GOOS == "darwin" {
		cmd := exec.CommandContext(ctx, "/usr/bin/dns-sd", "-i", iface.Name, "-P", id, pairing.ServiceType, "local.", strconv.Itoa(int(ap.Port())), id+".local.", ap.Addr().String(), "v=1", "ip="+ap.Addr().String())
		if label := pairing.DisplayName(display); label != "" {
			cmd.Args = append(cmd.Args, "name="+label)
		}
		return cmd.Run()
	}
	conn, err := multicast(iface)
	if err != nil {
		return err
	}
	defer conn.Close()
	packet, err := announcement(id, ap, uint32(pairing.BeaconAge/time.Second), display)
	if err != nil {
		return err
	}
	goodbye, _ := announcement(id, ap, 0, display)
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	for ctx.Err() == nil {
		if _, err = conn.WriteToUDP(packet, group); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
		case <-tick.C:
		}
	}
	_, _ = conn.WriteToUDP(goodbye, group)
	return nil
}

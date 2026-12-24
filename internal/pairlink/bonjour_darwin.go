//go:build darwin && cgo

package pairlink

// Use the system Bonjour daemon on macOS. A second raw multicast socket
// cannot reliably see local registrations or the daemon's cached results.

/*
#include <dns_sd.h>
#include <errno.h>
#include <poll.h>
#include <stdlib.h>
#include <string.h>
#include <arpa/inet.h>

// DNSServiceProcessResult may deliver several callbacks before returning.
// Preserve the batch, including removals, until Go processes each event.
typedef struct {
 uint32_t iface;
 int added;
 char name[64];
} MokiEvent;

typedef struct {
 DNSServiceRef ref;
 uint32_t iface;
 int port, ready, count;
 char ip[INET_ADDRSTRLEN];
 char display[193];
 MokiEvent events[64];
} MokiService;

static void browseResult(DNSServiceRef ref, DNSServiceFlags flags, uint32_t iface, DNSServiceErrorType err,
 const char *name, const char *type, const char *domain, void *context) {
 MokiService *s = context;
 if (err || s->count >= 64 || strlen(name) >= sizeof(s->events[0].name)) return;
 MokiEvent *e = &s->events[s->count++];
 strlcpy(e->name, name, sizeof(e->name));
 e->iface = iface;
 e->added = (flags & kDNSServiceFlagsAdd) != 0;
 s->ready = 1;
}

static void resolveResult(DNSServiceRef ref, DNSServiceFlags flags, uint32_t iface, DNSServiceErrorType err,
 const char *name, const char *host, uint16_t port, uint16_t len, const unsigned char *txt, void *context) {
 MokiService *s = context;
 if (err || s->iface != iface) return;
 uint8_t size = 0;
 const void *ip = TXTRecordGetValuePtr(len, txt, "ip", &size);
 if (!ip || size == 0 || size >= sizeof(s->ip) || memchr(ip, 0, size)) return;
 memcpy(s->ip, ip, size);
 const void *display = TXTRecordGetValuePtr(len, txt, "name", &size);
 if (display && size > 0 && size < sizeof(s->display) && !memchr(display, 0, size)) memcpy(s->display, display, size);
 s->port = ntohs(port);
 s->ready = 1;
}

static int startService(MokiService *s, const char *name, uint32_t iface) {
 s->iface = iface;
 if (!name) return DNSServiceBrowse(&s->ref, 0, iface, "_moki-hub._tcp", "local.", browseResult, s);
 return DNSServiceResolve(&s->ref, 0, iface, name, "_moki-hub._tcp", "local.", resolveResult, s);
}

static int nextService(MokiService *s) {
 struct pollfd fd = {DNSServiceRefSockFD(s->ref), POLLIN, 0};
 int result = poll(&fd, 1, 250);
 // Signals (including Go's preemption signal) interrupt poll without
 // invalidating the Bonjour subscription. Let Go check cancellation.
 if (result < 0 && errno == EINTR) return 0;
 if (result <= 0) return result;
 s->ready = s->count = 0;
 if (DNSServiceProcessResult(s->ref)) return -1;
 return s->ready;
}
*/
import "C"

import (
	"context"
	"net/netip"
	"time"
	"unsafe"

	"github.com/yintamaa/life-agent/pkg/pairing"
)

func init() { nativeBrowse = browseBonjour }

func browseBonjour(ctx context.Context, iface int, report func(pairing.Nearby, bool)) {
	// A daemon restart must not leave a visible, continuously renewed page
	// without a browser for the rest of the session.
	for ctx.Err() == nil {
		watchBonjour(ctx, iface, report)
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func watchBonjour(ctx context.Context, iface int, report func(pairing.Nearby, bool)) {
	s := (*C.MokiService)(C.calloc(1, C.sizeof_MokiService))
	if s == nil {
		return
	}
	defer C.free(unsafe.Pointer(s))
	if C.startService(s, nil, C.uint32_t(iface)) != 0 {
		return
	}
	defer C.DNSServiceRefDeallocate(s.ref)
	live := map[string]pairing.Nearby{}
	refresh := time.Now()
	for ctx.Err() == nil {
		result := C.nextService(s)
		if result < 0 {
			return
		}
		if time.Since(refresh) > 3*time.Second {
			for _, row := range live {
				report(row, false)
			}
			refresh = time.Now()
		}
		if result == 0 {
			continue
		}
		for i := 0; i < int(s.count) && ctx.Err() == nil; i++ {
			e := &s.events[i]
			id := C.GoString(&e.name[0])
			if pairing.BeaconLabel(id) == "" {
				continue
			}
			if e.added == 0 {
				if row, ok := live[id]; ok {
					report(row, true)
					delete(live, id)
				}
			} else if len(live) < 32 {
				if row, ok := resolveBonjour(ctx, id, e.iface); ok {
					live[id] = row
					report(row, false)
				}
			}
		}
	}
}

func resolveBonjour(ctx context.Context, id string, iface C.uint32_t) (pairing.Nearby, bool) {
	name := C.CString(id)
	defer C.free(unsafe.Pointer(name))
	s := (*C.MokiService)(C.calloc(1, C.sizeof_MokiService))
	if s == nil {
		return pairing.Nearby{}, false
	}
	defer C.free(unsafe.Pointer(s))
	if C.startService(s, name, iface) != 0 {
		return pairing.Nearby{}, false
	}
	defer C.DNSServiceRefDeallocate(s.ref)
	for end := time.Now().Add(2 * time.Second); ctx.Err() == nil && time.Now().Before(end); {
		if result := C.nextService(s); result < 0 {
			break
		} else if result > 0 {
			ip, err := netip.ParseAddr(C.GoString(&s.ip[0]))
			if err != nil {
				break
			}
			row, ok := pairing.Candidate(id, netip.AddrPortFrom(ip, uint16(s.port)), pairing.LAN)
			row.Display = pairing.DisplayName(C.GoString(&s.display[0]))
			return row, ok
		}
	}
	return pairing.Nearby{}, false
}

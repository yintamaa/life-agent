package pairlink

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/yintamaa/life-agent/pkg/pairing"
	"github.com/yintamaa/life-agent/pkg/pairpanel"
)

type Peer struct {
	Verified            []pairing.Path `json:",omitempty"`
	Routes              pairing.Routes `json:",omitzero"`
	Path                pairing.Path   `json:",omitempty"`
	Platform            string         `json:",omitempty"`
	ID, Name, Address   string
	LAN, Mobile, Manage bool
	Relay               bool
	Online              bool `json:",omitempty"`
}
type Request struct {
	Personal  string `json:",omitempty"` // verified name shown only during confirmation
	binding   personalBinding
	automatic bool // fixed at request time, never inferred from the client's input
	Peer
	Key, Verify string
	Limited     bool `json:",omitempty"`
	Until       time.Time
}
type book struct {
	Personal                      pairing.PersonalAccess `json:",omitzero"`
	Display                       string                 `json:",omitempty"` // explicit public nickname, never the system hostname
	TailAccount                   uint64                 `json:",omitempty"` // legacy account restriction, preserved on upgrade
	Hidden                        bool                   `json:",omitempty"` // local owner opted out of nearby discovery
	Managed                       bool                   `json:",omitempty"`
	Private                       bool                   `json:",omitempty"` // explicitly selected for existing relay-only peers
	Auto                          bool                   `json:",omitempty"`
	LANHost                       string
	LANPort                       int
	LANKey                        []byte
	Seed                          []byte
	Code, Address, Secret, Active string
	Peers                         map[string]Peer
}
type state struct {
	lookup personalLookup
	sync.Mutex
	file           string
	defaultAddress string
	id             pairing.Identity
	data           book
	pending        map[string]Request
}

func open(dir, role string) (*state, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	s := &state{lookup: lookupPersonal, defaultAddress: defaultRelay(), file: filepath.Join(dir, role+"-pairing.json"), pending: map[string]Request{}}
	b, err := os.ReadFile(s.file)
	if os.IsNotExist(err) {
		err = s.save(book{Seed: pairing.NewSeed(), Code: pairing.Code(), Peers: map[string]Peer{}})
	} else if err == nil {
		err = json.Unmarshal(b, &s.data)
	}
	if err != nil {
		return nil, err
	}
	if s.data.Peers == nil {
		return nil, errors.New("invalid pairing data")
	}
	s.id, err = pairing.FromSeed(s.data.Seed)
	return s, err
}
func (s *state) save(next book) error {
	b, err := json.Marshal(next)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(s.file), ".pair-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = os.Rename(f.Name(), s.file)
	}
	if err == nil {
		s.data = next
	}
	return err
}
func (s *state) prune() {
	for key, p := range s.pending {
		if time.Now().After(p.Until) {
			delete(s.pending, key)
		}
	}
}
func (s *state) request(p Peer, verify string) Request {
	q := Request{Peer: p, Key: rand.Text(), Verify: verify, Until: time.Now().Add(2 * time.Minute)}
	s.pending[q.Key] = q
	return q
}

type Action struct {
	Display, Device, Pin          string
	Target                        string // selected private listener, never an override for a typed code
	Discover                      bool
	UseDefault                    bool
	EnablePaths                   bool // explicit private access when setting up a relay
	Single                        bool
	Manage                        bool
	Op, ID, Address, Code, Secret string
	Relay                         bool
}
type View struct {
	PersonalNode                              bool             `json:",omitempty"`
	Nearby                                    []pairing.Nearby `json:",omitempty"`
	DefaultRelay                              string           `json:",omitempty"`
	Managed                                   bool             `json:",omitempty"`
	Checks                                    []pairing.Check
	Auto                                      bool
	Network                                   *Network
	Embedded                                  bool
	ShortID                                   string
	Role, Name, Code, Address, Active, Status string
	Peers                                     []Peer
	Requests                                  []Request
}
type controller interface {
	view() View
	act(Action) error
}

// Only sent on the private panel socket. Local announcements are not targets.
const ownBeaconHeader = "X-Lifeagent-Own-Beacon"

func (h *Hub) SetLocalBeacon(r *http.Request) {
	h.Lock()
	defer h.Unlock()
	if d := h.lan.beacon; d != nil {
		r.Header.Set(ownBeaconHeader, d.id)
	}
	if d := h.lan.tailBeacon; d != nil {
		r.Header.Add(ownBeaconHeader, d.id)
	}
}

func management(c controller, workbench bool) http.HandlerFunc {
	routes := pairpanel.Routes{API: "/api/pairing"}
	if workbench {
		routes.NodeAPI = "/api/this-node"
		routes.Desk = "/#/today"
		routes.Settings = "/#/settings"
		routes.Download = "https://yintamaa.github.io/moki-xiaoci/"
		routes.IOSGuide = "https://github.com/yintamaa/moki-xiaoci/blob/main/docs/ios.md"
	}
	panel := pairpanel.Page(routes)
	var labels deviceLabels
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
		if r.URL.Path == "/pairing" && r.Method == "GET" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write(panel)
			return
		}
		if r.Header.Get("X-Lifeagent-Admin") != "1" {
			http.Error(w, "本机管理请求缺少标记", 403)
			return
		}
		if r.Method == "POST" {
			var a Action
			if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&a) != nil {
				http.Error(w, "无效请求", 400)
				return
			}
			if err := c.act(a); err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
		} else if r.Method != "GET" {
			http.Error(w, "method", 405)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		v := c.view()
		if !workbench && !v.Embedded {
			labels.show(r.Context(), &v, nil)
		}
		if ids := r.Header.Values(ownBeaconHeader); !workbench && len(ids) != 0 {
			v.Nearby = slices.DeleteFunc(v.Nearby, func(n pairing.Nearby) bool { return slices.Contains(ids, n.ID) })
		}
		json.NewEncoder(w).Encode(v)
	}
}

package api

import "net/http"

// Keep old bookmarks and cached forms working without echoing their contents.
// Pairing itself is protected by the loopback-only panel.
func phoneConnect(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.Redirect(w, r, "/pairing", http.StatusSeeOther)
}

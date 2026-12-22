// Package pairpanel renders a self-contained, local device management page.
// The host is responsible for access control and the pairing API.
package pairpanel

import (
	"bytes"
	_ "embed"
	"html/template"
)

// Routes are provided by the host, never by a query parameter. A standalone
// node needs only API. The embedded node has its own endpoint on the Hub.
type Routes struct {
	API, NodeAPI, Desk, Settings, Download, IOSGuide string
}

//go:embed page.html
var markup string

//go:embed panel.html
var content string

//go:embed panel.css
var styles string

//go:embed panel.js
var script string

// Page builds the HTML once when mounting the local handler. Only the
// package's embedded assets are executable, all host links are escaped.
func Page(routes Routes) []byte {
	var buf bytes.Buffer
	t := template.Must(template.New("panel").Parse(markup))
	err := t.Execute(&buf, struct {
		Routes
		Content template.HTML
		Styles  template.CSS
		Script  template.JS
	}{routes, template.HTML(content), template.CSS(styles), template.JS(script)})
	if err != nil {
		panic(err)
	}
	return buf.Bytes()
}

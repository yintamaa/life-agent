package node

import (
	"context"
	"database/sql"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Exercise the embedded upstream client and the real stdio boundary without
// credentials, a model request, or a user's session.
const fakeAgy = `#!/usr/bin/env node
const fs=require("node:fs"), assert=require("node:assert/strict")
const dir=process.env.ANTIGRAVITY_CLI_CONFIG_DIR
assert.equal(process.cwd(),fs.realpathSync(dir))
assert.deepEqual(process.argv.slice(2,5),["acp","--sandbox","--disable-telemetry"])
let sid,active,answer
function send(msg){console.log(JSON.stringify({jsonrpc:"2.0",...msg}))}
function text(text,sessionId=sid,sessionUpdate="agent_message_chunk"){
 send({method:"session/update",params:{sessionId,update:{sessionUpdate,content:{type:"text",text}}}})
}
function end(stopReason="end_turn"){send({id:active,result:{stopReason}});active=null}
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,params:p,result}=JSON.parse(line)
 if(method==="initialize")return send({id,result:{protocolVersion:1,agentCapabilities:{}}})
 if(method==="session/resume"){
  assert.equal(p.cwd,dir);assert.deepEqual(p.mcpServers,[])
  sid=p.sessionId
  fs.openSync(dir+"/conversations/"+sid+".db","r")
  return send({id,result:{sessionId:fs.existsSync(dir+"/wrong")?"wrong":sid}})
 }
 if(!method){
  assert.equal(id,99)
  assert.deepEqual(result,{outcome:{outcome:"selected",optionId:answer}})
  text(answer);return end()
 }
 assert.equal(p.sessionId,sid)
 if(method==="session/close")return send({id,result:{}})
 if(method==="session/cancel")return end("cancelled")
 assert.equal(method,"session/prompt")
 if(active){text("added");return send({id,result:{stopReason:"end_turn"}})}
 active=id
 const input=p.prompt[0].text
 text("other","wrong");text("private",sid,"agent_thought_chunk");text("visible")
 if(input==="wait")return
 if(input==="fail")return send({id,error:{code:-32000,message:"private error"}})
 if(input==="allow" || input==="deny"){
  answer=input
  if(input==="allow")assert.equal(p.prompt[1].mimeType,"image/png")
  return send({id:99,method:"session/request_permission",params:{sessionId:sid,
   toolCall:{title:"Edit sample"},options:[{kind:"allow_always",optionId:"never"},{kind:"allow_once",optionId:"allow"},{kind:"reject_once",optionId:"deny"}]}})
 }
 end()
})
`

func TestAgyACP(t *testing.T) {
	if exec.Command("node", "-e", "require('node:sqlite')").Run() != nil {
		t.Skip("requires Node.js 22.13+")
	}
	d := t.TempDir()
	bin := filepath.Join(d, "agy")
	writeFile(t, bin, fakeAgy)
	if err := os.Chmod(bin, 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(d, "conversation_summaries.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec("CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,workspace_uris TEXT,last_modified_time TEXT,parent_conversation_id TEXT,nesting_depth INTEGER)")
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO conversation_summaries VALUES(?,'name',?,'2026-12-01T00:00:00Z','',0)`, sidWork, `["file://`+d+`"]`)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(d, "conversations", sidWork+".db")
	writeFile(t, file, "")
	writeFile(t, filepath.Join(d, "brain", sidWork, ".system_generated/logs/transcript.jsonl"), "{}\n")
	cfg := Config{DataDir: d, Agy: RuntimeConfig{Path: bin}, Outside: OutsideConfig{Control: true, AgyDir: d, ClaudeDir: d, CodexDir: d, AgyACPWorkspaces: []string{d}}}
	n, err := New(cfg, nil, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	s := &n.outside
	row := func() OutsideSession {
		t.Helper()
		list := s.scan(ctx)
		if len(list) != 1 {
			t.Fatalf("list: %v", list)
		}
		return list[0]
	}
	wait := func(state string) OutsideSession {
		t.Helper()
		end := time.Now().Add(4 * time.Second)
		for {
			o := row()
			if o.State == state {
				return o
			}
			if time.Now().After(end) {
				t.Fatalf("want %s got %+v", state, o)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	id := "agy:" + sidWork
	attach := ControlRequest{ID: id, Action: "attach"}
	if o := row(); o.State != OutsideStopped || o.Control == nil || o.Control.Lease != "" {
		t.Fatal(o)
	}
	s.agyACP[d] = "wrong"
	if row().Control != nil || n.ControlOutside(ctx, attach) == nil {
		t.Fatal("wrong directory")
	}
	s.agyACP[d], _ = filepath.EvalSymlinks(d)
	held, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	if row().Control != nil || n.ControlOutside(ctx, attach) == nil {
		t.Fatal("foreign ACP")
	}
	held.Close()
	n.sessions["other"] = &session{agyID: sidWork}
	if n.ControlOutside(ctx, attach) == nil {
		t.Fatal("queued headless turn")
	}
	delete(n.sessions, "other")
	if err := n.ControlOutside(ctx, attach); err != nil {
		t.Fatal(err)
	}
	j := s.joined[id]
	defer j.stop()
	lease := j.lease
	view := func() NativeView {
		t.Helper()
		v, err := n.NativeView(ctx, NativeQuery{ID: id, Lease: lease})
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	act := func(o OutsideSession, action, text string, ok bool) {
		t.Helper()
		r := ControlRequest{Action: action, ID: id, Lease: lease, State: o.State, TurnID: o.Control.TurnID, TurnAt: o.TurnAt, Text: text}
		if text == "allow" {
			r.Images = []string{"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}
		}
		if len(o.Control.Pending) > 0 {
			r.Request = o.Control.Pending[0].ID
		}
		if err := n.ControlOutside(ctx, r); ok != (err == nil) {
			t.Fatalf("%s expected ok=%v: %v", action, ok, err)
		}
	}
	idle := wait(OutsideIdle)
	if idle.Control.Lease != lease {
		t.Fatal("lease")
	}
	if n.ControlOutside(ctx, ControlRequest{Action: "send", ID: id, Lease: "stale", State: OutsideIdle, Text: "bad"}) == nil {
		t.Fatal("stale lease")
	}
	held, err = os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	act(idle, "send", "not allowed", false)
	held.Close()
	act(idle, "queue", "unsupported", false)
	for _, answer := range []string{"allow", "deny"} {
		act(idle, "send", answer, true)
		o := wait(OutsideNeeds)
		if len(o.Control.Pending) != 1 || o.Control.Pending[0].Detail != "Edit sample" {
			t.Fatal(o)
		}
		act(o, answer, "", true)
		idle = wait(OutsideIdle)
		act(o, answer, "", false)
		if v := view(); v.Text != "visible"+answer || v.Failure != "" {
			t.Fatal(v)
		}
	}
	previous := idle
	act(idle, "send", "wait", true)
	busy := wait(OutsideWorking)
	act(busy, "detach", "", false)
	act(idle, "send", "stale", false)
	act(busy, "send", "extra", true)
	act(busy, "interrupt", "", true)
	idle = wait(OutsideIdle)
	if v := view(); v.Text != "visibleadded" {
		t.Fatal(v)
	}
	act(busy, "interrupt", "", false)
	act(previous, "send", "old tab", false)
	act(idle, "send", "fail", true)
	idle = wait(OutsideIdle)
	if v := view(); v.Failure == "" {
		t.Fatal(v)
	}
	act(idle, "detach", "", true)
	select {
	case <-j.done:
	case <-time.After(5 * time.Second):
		t.Fatal("worker leaked")
	}
	wait(OutsideStopped)
	writeFile(t, filepath.Join(d, "wrong"), "")
	if n.ControlOutside(ctx, attach) == nil {
		t.Fatal("mismatched session")
	}
}

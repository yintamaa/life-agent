package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"flag"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yintamaa/life-agent/pkg/t3read"
)

func TestT3Snapshot(t *testing.T) {
	home := t.TempDir()
	t.Setenv("T3CODE_HOME", home)
	t.Setenv("PATH", home)
	var out, diag bytes.Buffer
	run := func(args ...string) error { out.Reset(); diag.Reset(); return runT3(args, &out, &diag) }
	if run() != t3read.ErrProject {
		t.Fatal("missing project")
	}
	if !errors.Is(run("--project", home), t3read.ErrSnapshot) || !strings.Contains(diag.String(), "找不到 t3") || !strings.Contains(diag.String(), "离线") {
		t.Fatal(diag.String())
	}
	dir := filepath.Join(home, "userdata")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "statev2.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE projection_projects(project_id,workspace_root,deleted_at,archived_at);
 CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,title,deleted_at,archived_at,updated_at);
 CREATE TABLE orchestration_v2_projection_subagents(child_thread_id);
 CREATE TABLE orchestration_v2_projection_messages(message_id,thread_id,role,payload_json,created_at);
 INSERT INTO orchestration_v2_projection_threads VALUES ('t','p','Demo',NULL,NULL,2),('other','x','private',NULL,NULL,1),('sub','p','private',NULL,NULL,1),('old','p','private',NULL,1,1);
 INSERT INTO orchestration_v2_projection_subagents VALUES ('sub');
 INSERT INTO orchestration_v2_projection_messages VALUES (1,'t','user','{"text":"one"}',1),(2,'t','assistant','{"text":"two\u001b"}',2),(3,'other','user','{"text":"private"}',1);
 INSERT INTO projection_projects VALUES ('p',?,NULL,NULL)`, home)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(path)
	if err = run("--project", home); err != nil || !strings.Contains(out.String(), "Demo") || strings.Contains(out.String(), "private") {
		t.Fatal(err, out.String())
	}
	if err = run("--project", home, "--thread", "t"); err != nil || out.String() != "[user] \"one\"\n[assistant] \"two\\x1b\"\n" {
		t.Fatal(err, out.String())
	}
	if run("--project", home, "--thread", "other") != t3read.ErrThread || out.Len() != 0 {
		t.Fatal("scope")
	}
	if run("--project", dir) != t3read.ErrUnknown {
		t.Fatal("unknown")
	}
	after, _ := os.ReadFile(path)
	files, _ := os.ReadDir(dir)
	if !bytes.Equal(before, after) || len(files) != 1 {
		t.Fatal("database mutated")
	}
	if err = os.WriteFile(path, []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	if run("--project", home) != t3read.ErrSnapshot {
		t.Fatal("invalid snapshot")
	}
}

func TestT3Export(t *testing.T) {
	dir := t.TempDir()
	list, show := filepath.Join(dir, "list"), filepath.Join(dir, "show")
	for p, v := range map[string]string{list: `[{"projectId":"p","threadId":"t","title":"Demo","status":"idle"}]`, show: `{"thread":{"projectId":"p","threadId":"t","title":"","status":"idle"},"messages":[{"role":"assistant","text":"hello"}]}`} {
		if err := os.WriteFile(p, []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
	}
	var out bytes.Buffer
	args := []string{"--project", "p", "--list-json", list, "--thread", "t", "--show-json", show}
	if err := runT3(args, &out, &out); err != nil || !strings.Contains(out.String(), "hello") {
		t.Fatal(err)
	}
	args[7] = list
	if runT3(args, &out, &out) != t3read.ErrData {
		t.Fatal("invalid detail")
	}
}

func TestT3State(t *testing.T) {
	p := filepath.Join(t.TempDir(), "runtime")
	write := func(data string) os.FileInfo {
		if err := os.WriteFile(p, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(p)
		if err != nil {
			t.Fatal(err)
		}
		return info
	}
	a := write("invalid")
	if !strings.Contains(t3ServiceState(p), "未验证") {
		t.Fatal("bad runtime")
	}
	b := write(`{"pid":2147483647}`)
	if sameT3Snapshot(a, b) {
		t.Fatal("missed change")
	}
	if !strings.Contains(t3ServiceState(p), "离线") {
		t.Fatal(t3ServiceState(p))
	}
}

func TestT3Boundaries(t *testing.T) {
	home := t.TempDir()
	t.Setenv("T3CODE_HOME", home)
	dir := filepath.Join(home, "userdata")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "statev2.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	execSQL := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	execSQL(`CREATE TABLE projection_projects(project_id,workspace_root,deleted_at,archived_at);
 CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,title,deleted_at,archived_at,updated_at);
 CREATE TABLE orchestration_v2_projection_subagents(child_thread_id);
 CREATE TABLE orchestration_v2_projection_messages(message_id,thread_id,role,payload_json,created_at);
 INSERT INTO orchestration_v2_projection_threads VALUES ('t','p','Demo',NULL,NULL,2),('x','q','private',NULL,NULL,1);
 INSERT INTO orchestration_v2_projection_messages VALUES (1,'t','user','{"text":"one"}',1);
 INSERT INTO projection_projects VALUES ('p',?,NULL,NULL),('q',?,NULL,NULL)`, home, home)
	check := func(thread, reason string) {
		t.Helper()
		var out, diag bytes.Buffer
		args := []string{"--project", home}
		if thread != "" {
			args = append(args, "--thread", thread)
		}
		err := runT3(args, &out, &diag)
		if err == nil || !strings.Contains(err.Error(), reason) || out.Len() != 0 {
			t.Errorf("expected %s, got %v, stdout bytes=%d", reason, err, out.Len())
		}
	}
	for _, id := range []string{"", "t", "x"} {
		check(id, "多个")
	}
	execSQL("UPDATE projection_projects SET workspace_root=? WHERE project_id='q'", dir)
	check("x", "不在")
	execSQL("INSERT INTO orchestration_v2_projection_threads VALUES ('t','q','private',NULL,NULL,2)")
	check("t", "异常")
	execSQL("DELETE FROM orchestration_v2_projection_threads WHERE project_id='q'")
	execSQL("INSERT INTO projection_projects VALUES ('p',?,NULL,NULL)", dir)
	check("", "异常")
	check("t", "异常")
	execSQL("DELETE FROM projection_projects WHERE workspace_root=?", dir)
	execSQL(`UPDATE orchestration_v2_projection_messages SET payload_json='{"text":42}'`)
	check("t", "异常")
	execSQL(`UPDATE orchestration_v2_projection_messages SET payload_json='{"text":"one"}'`)
	execSQL("PRAGMA journal_mode=WAL")
	execSQL("PRAGMA wal_autocheckpoint=0")
	execSQL(`INSERT INTO orchestration_v2_projection_messages VALUES (2,'t','assistant','{"text":"new"}',2)`)
	execSQL("INSERT INTO projection_projects VALUES ('new',?,NULL,NULL)", dir)
	execSQL("INSERT INTO orchestration_v2_projection_threads VALUES ('new-thread','new','new',NULL,NULL,1)")
	type stamp struct {
		data []byte
		info os.FileInfo
	}
	read := func(s string) stamp {
		data, err := os.ReadFile(path + s)
		if err != nil || len(data) == 0 {
			t.Fatal(s, err)
		}
		info, err := os.Stat(path + s)
		if err != nil {
			t.Fatal(err)
		}
		return stamp{data, info}
	}
	before := map[string]stamp{"": read(""), "-wal": read("-wal"), "-shm": read("-shm")}
	check("", "WAL")
	check("t", "WAL")
	var out bytes.Buffer
	if err := runT3([]string{"--project", dir, "--counts"}, &out, io.Discard); err == nil || !strings.Contains(err.Error(), "WAL") || out.Len() != 0 {
		t.Fatal("WAL-only project incorrectly reported absent", err)
	}
	for name, old := range before {
		now := read(name)
		if !sameT3Snapshot(old.info, now.info) || !bytes.Equal(old.data, now.data) {
			t.Errorf("source changed %s", name)
		}
	}
}

func TestT3Dispatch(t *testing.T) {
	if os.Getenv("LIFEAGENT_TEST_T3_CHILD") == "1" {
		os.Args = append([]string{"lifeagent"}, os.Args[3:]...)
		flag.CommandLine = flag.NewFlagSet("lifeagent", flag.ExitOnError)
		main()
		os.Exit(0)
	}
	dir := t.TempDir()
	list := filepath.Join(dir, "list.json")
	if err := os.WriteFile(list, []byte(`[{"threadId":"--help","projectId":"p","status":"queued","title":""}]`), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		args []string
		code int
		want string
	}{
		{[]string{"t3", "--help"}, 0, "只读本地历史"},
		{[]string{"t3", "--project", "p", "--list-json", list}, 0, "无标题"},
		{[]string{"t3"}, 1, "未配置项目"},
		{[]string{"t3", "--project", "p", "--list-json", ""}, 1, "参数不匹配"},
		{[]string{"t3", "send"}, 1, "未配置项目"},
		{[]string{"-debug", "t3"}, 2, "无法识别启动参数"},
		{[]string{"T3"}, 2, "无法识别启动参数"},
		{[]string{"--help"}, 0, "-config"},
	} {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		cmd := exec.CommandContext(ctx, os.Args[0], append([]string{"-test.run=^TestT3Dispatch$", "--"}, tc.args...)...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "LIFEAGENT_TEST_T3_CHILD=1", "T3CODE_HOME="+dir, "GORACE=atexit_sleep_ms=0")
		data, err := cmd.CombinedOutput()
		cancel()
		if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != tc.code || !bytes.Contains(data, []byte(tc.want)) {
			t.Errorf("%v: %v %s", tc.args, err, data)
		}
	}
}

func TestT3EmptyAndCounts(t *testing.T) {
	dir := t.TempDir()
	list, show := filepath.Join(dir, "list"), filepath.Join(dir, "show")
	write := func(p, data string) {
		t.Helper()
		if err := os.WriteFile(p, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	var out bytes.Buffer
	args := []string{"--project", "p", "--list-json", list}
	check := func(want string, extra ...string) {
		t.Helper()
		out.Reset()
		if err := runT3(append(args, extra...), &out, io.Discard); err != nil || !strings.Contains(out.String(), want) {
			t.Fatal(err, out.String())
		}
	}
	write(list, "[]")
	check("请核对项目")
	thread := `{"threadId":"--help","projectId":"p","status":"idle","title":"private"}`
	write(list, "["+thread+"]")
	write(show, `{"thread":`+thread+`,"messages":[]}`)
	args = append(args, "--thread", "--help", "--show-json", show)
	check("请核对线程")
	check("threads=1 messages=0", "--counts")
	if out.String() != "threads=1 messages=0\n" {
		t.Fatal("unexpected disclosure")
	}
	write(show, strings.Replace(`{"thread":`+thread+`,"messages":[]}`, `"p"`, `"other"`, 1))
	out.Reset()
	if runT3(args, &out, io.Discard) != t3read.ErrData || out.Len() != 0 {
		t.Fatal("wrong project")
	}
}

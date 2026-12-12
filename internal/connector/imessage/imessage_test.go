package imessage

import (
	"database/sql"
	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/internal/triage"
	"path/filepath"
	"testing"
	"time"
)

func TestReadOnlyHistoryAndIncrement(t *testing.T) {
	ctx := t.Context()
	tri, _ := triage.New(triage.Config{})
	db, err := store.Open(filepath.Join(t.TempDir(), "hub.db"), tri)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	src, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "chat.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	_, err = src.Exec(`CREATE TABLE chat(guid,display_name,chat_identifier,style);
 CREATE TABLE message(guid,date,is_from_me,is_read,text,handle_id);
 CREATE TABLE handle(id); CREATE TABLE chat_message_join(chat_id,message_id);
 INSERT INTO chat VALUES('c','Group','test',43); INSERT INTO handle VALUES ('Guest');
 INSERT INTO chat_message_join VALUES (1,1),(1,2);
 INSERT INTO message VALUES ('old',?,0,0,'hi',1)`, time.Now().Unix()-978307200)
	if err != nil {
		t.Fatal(err)
	}
	r := New(Config{})
	if err := r.sync(ctx, db, src); err != nil {
		t.Fatal(err)
	}
	_, err = src.Exec("INSERT INTO message VALUES ('new',?,0,0,'new',1)", time.Now().UnixNano()-978307200000000000)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := r.sync(ctx, db, src); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := db.ListConversations(ctx, "group", r.ID(), time.Time{}, 10)
	if err != nil || len(rows) != 1 || rows[0].Unread != 1 || rows[0].LastPreview != "new" {
		t.Fatalf("%+v %v", rows, err)
	}
}

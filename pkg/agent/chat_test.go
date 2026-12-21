package agent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestIsolatedChat(t *testing.T) {
	for _, mode := range []string{"direct", "default", "escalate", "unsupported", "ignored"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "codex")
			const script = `#!/bin/sh
read -r init
echo '{"id":1,"result":{}}'
read -r ready
read -r thread
case "$thread" in
 *isolatedDynamicTools*)
   case "$thread" in *'"dynamicTools":[]'*'"environments":[]'*'"ephemeral":true'*'"selectedCapabilityRoots":[]'*) ;; *) exit 2;; esac
   if [ "$MODE" = unsupported ]; then echo '{"id":2,"error":{"message":"unknown parameter"}}'; exit; fi
   if [ "$MODE" = ignored ]; then echo '{"id":2,"result":{"thread":{"id":"not-isolated"}}}'; exit; fi
   echo '{"id":2,"result":{"thread":{"id":"abc"},"isolatedDynamicTools":true}}'
   read -r start
   if [ "$MODE" = default ]; then
    case "$start" in *'"effort"'*) exit 6;; *'short prompt'*'"model":"custom"'*) ;; *) exit 7;; esac
   else
    case "$start" in *'"effort":"high"'*'short prompt'*'"model":"custom"'*) ;; *) exit 3;; esac
   fi
   echo '{"id":3,"result":{"turn":{"id":"turn"}}}'
   echo '{"method":"thread/tokenUsage/updated","params":{"threadId":"abc","turnId":"turn","tokenUsage":{"last":{"inputTokens":123}}}}'
   if [ "$MODE" = escalate ]; then
    echo '{"method":"item/agentMessage/delta","params":{"threadId":"abc","turnId":"turn","delta":"<NEED"}}'
    echo '{"method":"item/completed","params":{"threadId":"abc","item":{"type":"agentMessage","text":"<NEED_TOOLS>"}}}'
   else
    echo '{"method":"item/agentMessage/delta","params":{"threadId":"abc","turnId":"turn","delta":"hello"}}'
    echo '{"method":"item/completed","params":{"threadId":"abc","item":{"type":"agentMessage","text":"hello world"}}}'
   fi
   ;;
 *'"sandbox"'*|*'"approvalPolicy"'*) exit 5;;
 *'"cwd"'*)
   echo '{"id":2,"result":{"thread":{"id":"abc"}}}'
   read -r start
   case "$start" in *'"effort":"high"'*'full prompt'*) ;; *) exit 4;; esac
   echo '{"id":3,"result":{"turn":{"id":"turn"}}}'
   echo '{"method":"item/completed","params":{"threadId":"abc","item":{"type":"agentMessage","text":"native"}}}'
   ;;
 *) exit 5;;
esac
echo '{"method":"turn/completed","params":{"threadId":"abc","turn":{"id":"turn","status":"completed"}}}'
`
			if err := os.WriteFile(path, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			var results []Event
			preview := ""
			live := false
			spec := Spec{Prompt: "full prompt", Model: "custom", Effort: "high", Workdir: dir, Env: []string{"MODE=" + mode},
				Chat:         &Chat{Instructions: "test", Prompt: "short prompt", Escalate: "<NEED_TOOLS>"},
				PublishInput: func(fn LiveInput) { live = live || fn != nil }, Preview: func(s string) { preview += s }}
			if mode == "default" {
				spec.Effort = ""
			}
			direct := mode == "direct" || mode == "default"
			checkouts := 0
			spec.NativeWorkdir = func(context.Context) (string, error) { checkouts++; return dir, nil }
			err := (&Codex{Path: path}).Run(ctx, spec, func(ev Event) {
				if ev.Type == EvResult {
					results = append(results, ev)
				}
				if direct && ev.Type == EvSession {
					t.Error("ephemeral session leaked")
				}
			})
			if err != nil || len(results) != 1 {
				t.Fatalf("%v %+v", err, results)
			}
			r := results[0]
			if direct {
				if checkouts != 0 || !r.Chat || r.InputTokens != 123 || r.SessionID != "" || r.Text != "hello world" || preview != "hello" || live {
					t.Fatalf("%+v %q", r, preview)
				}
			} else if checkouts != 1 || r.Chat || r.Text != "native" || !live || strings.Contains(preview, "NEED") {
				t.Fatalf("%+v %q", r, preview)
			}
		})
	}
}

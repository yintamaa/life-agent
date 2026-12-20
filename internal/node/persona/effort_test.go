package persona

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
)

func TestTurnSwitchingFollowsTheLoadedThread(t *testing.T) {
	for _, flag := range []string{"true", "false", "null"} {
		var count int
		call := Call(func(_ context.Context, method string, params, result any) error {
			args := params.(map[string]any)
			if method != "experimentalFeature/list" || args["threadId"] != "target" {
				t.Fatal("unexpected feature query")
			}
			count++
			if count == 1 {
				return json.Unmarshal([]byte(`{"data":[{"name":"other","enabled":true}],"nextCursor":"next"}`), result)
			}
			if args["cursor"] != "next" {
				t.Fatal("missing pagination")
			}
			return json.Unmarshal([]byte(`{"data":[{"name":"step_model_switching","enabled":`+flag+`}]}`), result)
		})
		level := call.TurnSwitching(t.Context(), "target")
		if (level == nil) != (flag == "null") || level != nil && *level != (flag == "true") {
			t.Fatalf("wrong support for %s", flag)
		}
	}
	unsupported := Call(func(context.Context, string, any, any) error { return context.Canceled })
	if unsupported.TurnSwitching(t.Context(), "target") != nil {
		t.Fatal("an unsupported query should never enable a current-turn write")
	}
}

func TestEffortScopeReceipts(t *testing.T) {
	for _, tc := range []struct {
		name, scope, turn, status, readback string
		want                                []string
		ok                                  bool
	}{
		{"running", "turn_effort", "t1", "applied", "", []string{"turn/settings/update"}, true},
		{"ended", "turn_effort", "t1", "targetUnavailable", "", []string{"turn/settings/update"}, false},
		{"unconfirmed", "turn_effort", "t1", "", "", []string{"turn/settings/update"}, false},
		{"wrong target", "turn_effort", "", "applied", "", nil, false},
		{"future", "thread_effort", "t1", "", "high", []string{"thread/settings/update", "thread/read"}, true},
		{"verify", "thread_effort", "", "", "low", []string{"thread/settings/update", "thread/read"}, false},
		{"no fallback", "send", "t1", "applied", "", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls []string
			call := Call(func(_ context.Context, method string, params, result any) error {
				calls = append(calls, method)
				if method == "thread/read" {
					return json.Unmarshal([]byte(`{"thread":{"id":"thread","reasoningEffort":"`+tc.readback+`"}}`), result)
				}
				expected := map[string]string{"threadId": "thread", "effort": "high"}
				if method == "turn/settings/update" {
					expected["turnId"] = "t1"
				}
				if !reflect.DeepEqual(params, expected) {
					t.Fatalf("unexpected settings: %v", params)
				}
				if result != nil {
					return json.Unmarshal([]byte(`{"status":"`+tc.status+`"}`), result)
				}
				return nil
			})
			err := call.SetEffort(t.Context(), "thread", tc.turn, tc.scope, "high")
			if (err == nil) != tc.ok || !reflect.DeepEqual(calls, tc.want) {
				t.Fatalf("calls %v, result %v", calls, err)
			}
		})
	}
}

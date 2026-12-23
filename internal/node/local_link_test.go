package node

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPrivateMethodsAreNotRemoteCapabilities(t *testing.T) {
	remote := &Client{}
	for _, method := range []string{"local_workspace", "local_ticket", "local_steer", "local_tool", "local_models", "local_effort", "local_catalog", "local_resume_dir"} {
		if _, err := remote.handle(t.Context(), Frame{Method: method, Params: json.RawMessage("{}")}); err == nil || !strings.Contains(err.Error(), "unknown method") {
			t.Fatal(method, err)
		}
	}
	for _, action := range []string{"owner", "abort"} {
		req, _ := json.Marshal(ControlRequest{Action: action})
		if _, err := remote.handle(t.Context(), Frame{Method: "outside_control", Params: req}); err == nil {
			t.Fatal(action)
		}
	}
	encoded, err := json.Marshal(LocalTurn{TurnReq: TurnReq{TaskID: "demo"}, Interactive: true, DeliveryDir: "private", Preview: true})
	if err != nil {
		t.Fatal(err)
	}
	var remoteReq TurnReq
	if err := json.Unmarshal(encoded, &remoteReq); err != nil || remoteReq.TaskID != "demo" || remoteReq.Interactive || remoteReq.DeliveryDir != "" || remoteReq.Preview != nil {
		t.Fatal(remoteReq, err)
	}
}

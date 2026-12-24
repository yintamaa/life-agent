package work

import (
	"context"
	"strings"
	"testing"

	"github.com/yintamaa/life-agent/internal/store"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/roles"
)

func TestAssistantRoleTeam(t *testing.T) {
	ctx := context.Background()
	var worker, reviewer store.Template
	manager, database, runtime := assistantRig(t, func(spec agent.Spec) string {
		if strings.Contains(spec.Prompt, "你是「小刺」") {
			return "```xiaoci\n" + `[{"op":"start","role_id":"` + worker.ID + `","title":"交付","instruction":"做分页","done_when":["翻页正常"]}]` + "\n```"
		}
		return "验收材料：翻页测试通过"
	})
	save := func(id, name, kind, notes string) store.Template {
		role, err := manager.SaveTemplate(ctx, id, store.TemplateSpec{Kind: store.Resident, Agent: "dev", Name: name, AssistantRole: kind, Notes: notes})
		if err != nil {
			t.Fatal(err)
		}
		return role
	}
	worker = save("", "开发者", "worker", "只改分页")
	reviewer = save("", "复核者", "reviewer", "核实交付")
	private := save("", "个人", "", "个人说明")
	main, err := manager.Ask(ctx, "交付一个分页功能")
	if err != nil {
		t.Fatal(err)
	}
	brief := promptsOf(t, runtime, main.ID, 1)[0]
	if !strings.Contains(brief, worker.ID) || strings.Contains(brief, private.ID) || strings.Contains(brief, private.Notes) {
		t.Fatal("incorrect public role list")
	}
	waitFor(t, "worker", func() bool {
		notes, _ := database.OpenNotes(ctx)
		return len(notes) == 1 && notes[0].State == store.NoteReview
	})
	original := onlyNote(t, database)
	if !strings.Contains(promptsOf(t, runtime, original.TaskID, 1)[0], worker.Notes) {
		t.Fatal("missing worker instructions")
	}
	for _, invalid := range []action{{RoleID: private.ID}, {RoleID: reviewer.ID}, {RoleID: worker.ID, Agent: "xiaoci"}, {RoleID: worker.ID, ReviewOf: original.ID}} {
		if _, err := manager.assignedRole(ctx, invalid.RoleID, roles.Request{Agent: invalid.Agent, ReviewOf: invalid.ReviewOf}); err == nil {
			t.Fatal("invalid role accepted")
		}
	}
	request := action{Op: "start", RoleID: reviewer.ID, ReviewOf: original.ID, Title: "复核", Instruction: "核查", DoneWhen: []string{"提供结论"}}
	manager.teamMu.Lock()
	_, reviewID, err := manager.startNote(ctx, main, request)
	manager.teamMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	waitReview := func() store.Note {
		var note store.Note
		waitFor(t, "reviewer", func() bool {
			note, _ = database.GetNote(ctx, reviewID)
			return note.State == store.NoteReview
		})
		return note
	}
	review := waitReview()
	if _, _, err := manager.reviewContext(ctx, original.ID, "dev"); err == nil {
		t.Fatal("duplicate review")
	}
	pass := func(note store.Note, evidence string) error {
		manager.teamMu.Lock()
		defer manager.teamMu.Unlock()
		_, err := manager.applyAction(ctx, main, action{Op: "review", Note: note.ID, Verdict: "accepted", Checks: []store.Check{{Criterion: note.DoneWhen[0], Met: true, Evidence: evidence}}})
		return err
	}
	if pass(original, "完成") == nil || pass(review, "") == nil || manager.Continue(ctx, original.TaskID, "修改") == nil {
		t.Fatal("review bypassed")
	}
	save(reviewer.ID, reviewer.Name, "reviewer", "新版说明")
	if err := manager.Continue(ctx, review.TaskID, "复查"); err != nil {
		t.Fatal(err)
	}
	prompts := promptsOf(t, runtime, review.TaskID, 2)
	if !strings.Contains(prompts[0], "翻页测试通过") || !strings.Contains(prompts[0], reviewer.Notes) || !strings.Contains(prompts[1], "新版说明") {
		t.Fatal("missing review context")
	}
	runtime.mu.Lock()
	for _, spec := range runtime.specs {
		if spec.TaskID == review.TaskID && !spec.ReadOnly {
			t.Error("review must be read-only")
		}
	}
	runtime.mu.Unlock()
	if err := pass(waitReview(), "复核结论"); err != nil {
		t.Fatal(err)
	}
	if err := pass(original, "分页测试结果"); err != nil {
		t.Fatal(err)
	}
	save(worker.ID, worker.Name, "", worker.Notes)
	if err := manager.Continue(ctx, original.TaskID, "重试"); err == nil || !strings.Contains(err.Error(), "角色不可用") {
		t.Fatalf("revocation: %v", err)
	}
	template, err := database.Template(ctx, worker.ID)
	if err != nil || template.TaskID != "" {
		t.Fatal("resident session changed")
	}
	waitForSupervision(t, manager, 2)
}

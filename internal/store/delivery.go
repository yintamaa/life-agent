package store

import "context"

// Delivery is the evidence attached to a managed workflow. It contains no
// command configuration, credentials or user-supplied filesystem paths.
type Delivery struct {
	Profile       string   `json:"profile"`
	Policy        string   `json:"policy"`
	Project       string   `json:"project"`
	Item          string   `json:"item"`
	Repo          string   `json:"repo,omitempty"`
	Target        string   `json:"target,omitempty"`
	Branch        string   `json:"branch"`
	Revised       bool     `json:"revised,omitempty"`
	Repaired      bool     `json:"repaired,omitempty"`
	BeforeTests   string   `json:"before_tests,omitempty"`
	Base          string   `json:"base,omitempty"`
	Head          string   `json:"head,omitempty"`
	Tested        string   `json:"tested,omitempty"`
	MR            int      `json:"mr,omitempty"`
	URL           string   `json:"url,omitempty"`
	Approved      string   `json:"approved,omitempty"`
	ApprovedUntil int64    `json:"approved_until,omitempty"`
	Pending       string   `json:"pending,omitempty"`
	Next          int64    `json:"next,omitempty"`
	Feedback      string   `json:"feedback,omitempty"`
	History       []string `json:"history,omitempty"`
}

const DeliveryTemplate = "managed-meego-v1"

func (s *Store) FindDelivery(ctx context.Context, project, item, repo, agent string) (WorkflowRun, error) {
	return readRecord[WorkflowRun](s.db.QueryRowContext(ctx, `SELECT data FROM workflow_runs
 WHERE json_extract(data,'$.template_id')=? AND state!='cancelled'
 AND json_extract(data,'$.delivery.project')=? AND json_extract(data,'$.delivery.item')=?
 AND coalesce(json_extract(data,'$.delivery.repo'),'')=?
 AND (?!='' OR json_extract(data,'$.delivery.profile')=?) ORDER BY updated_at DESC LIMIT 1`,
		DeliveryTemplate, project, item, repo, repo, agent))
}

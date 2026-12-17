package extension

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"slices"
	"time"
)

// Command only runs packages explicitly selected at the local terminal.
// No HTTP route can launch a process, choose a directory, or dispatch raw RPC.
func Command(ctx context.Context, args []string, out io.Writer) error {
	usage := errors.New("lifeagent extension inspect|check|tool [-connector ID] [-settings JSON] DIR [TOOL JSON]")
	if len(args) == 0 {
		return usage
	}
	mode := args[0]
	fs := flag.NewFlagSet("extension", flag.ContinueOnError)
	cfg := Config{}
	fs.StringVar(&cfg.Connector, "connector", "", "connector id")
	settings := fs.String("settings", "{}", "non-secret extension settings")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if !(mode == "tool" && fs.NArg() == 3 || (mode == "check" || mode == "inspect") && fs.NArg() == 1) {
		return usage
	}
	cfg.Dir = fs.Arg(0)
	if json.Unmarshal([]byte(*settings), &cfg.Settings) != nil || cfg.Settings == nil {
		return errors.New("settings 需要 JSON 对象")
	}
	p, err := Inspect(cfg)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(out)
	enc.SetIndent("", "  ")
	if mode == "inspect" {
		return enc.Encode(p.Report)
	}
	if !slices.Contains(p.Supported, "status") {
		return errors.New("连接器未声明 status")
	}
	dir, err := os.MkdirTemp("", "lifeagent-extension-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	s, err := p.start(ctx, dir)
	if err != nil {
		return err
	}
	defer s.close()
	report, err := p.check(ctx, s)
	if err != nil {
		return err
	}
	if mode == "check" {
		return enc.Encode(report)
	}
	name := fs.Arg(1)
	if report.State != "ok" || !slices.ContainsFunc(report.Tools, func(t ConnectorTool) bool { return t.Name == name }) {
		return errors.New("连接器未就绪或未提供该只读工具")
	}
	var obj map[string]json.RawMessage
	raw := json.RawMessage(fs.Arg(2))
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return errors.New("工具输入需要 JSON 对象")
	}
	req := ConnectorCallParams{Contribution: s.contribution, Name: name, Args: raw}
	var result ConnectorCallResult
	if err := s.invoke(ctx, "connector.tools.call", req, &result); err != nil {
		return err
	}
	return enc.Encode(result)
}

func (p *Package) check(ctx context.Context, s *process) (Report, error) {
	report := p.Report
	for i := 0; i < 30; i++ {
		state, err := s.status(ctx)
		if err != nil {
			return report, err
		}
		report.State = state
		if state != "starting" {
			break
		}
		select {
		case <-ctx.Done():
			return report, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	if report.State == "ok" && slices.Contains(report.Supported, "tools") {
		var list ConnectorTools
		if err := s.invoke(ctx, "connector.tools.list", ConnectorParams{Contribution: s.contribution}, &list); err != nil {
			return report, err
		}
		report.Tools = list.Tools
	}
	return report, nil
}

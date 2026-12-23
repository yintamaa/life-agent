package main

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/yintamaa/life-agent/internal/config"
	"github.com/yintamaa/life-agent/pkg/agent"
	"github.com/yintamaa/life-agent/pkg/firststart"
)

func initLocal(args []string) {
	fs := flag.NewFlagSet("lifeagent init", flag.ExitOnError)
	source := fs.Bool("source", false, "源码启动，自动连接当前 Git 仓库并验证本机工具")
	agent := fs.String("agent", "", "启用已登录的本机命令行工具 codex、claude、agy、t3 或 traecli")
	model := fs.String("t3-model", "", "T3 中的 Codex 模型 ID")
	project := fs.String("project", "", "可信 Git 项目根目录，默认为当前目录")
	fs.Parse(args)
	if fs.NArg() != 0 {
		fs.Usage()
		os.Exit(2)
	}
	if err := prepareLocal(*agent, *project, *model, *source); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func prepare(agent, project string) error {
	return prepareLocal(agent, project, "", false)
}

func prepareLocal(toolName, project, model string, source bool) error {
	if model != "" && toolName != "t3" {
		return errors.New("-t3-model 仅用于 t3")
	}
	const target = "config.yaml"
	if _, err := os.Lstat(target); err == nil {
		if toolName == "" && project != "" {
			return errors.New("已有 config.yaml，未更改工作区。请用 make start 启动已配置的项目")
		}
		if toolName != "" {
			tool, err := firststart.Select(toolName)
			if err != nil {
				return err
			}
			return fmt.Errorf("已有 config.yaml，未更改。使用默认配置时可用 ./bin/lifeagent -open -agent %s -project \"可信 Git 根目录\" 打开独立项目工作台。自定义配置请看设置 → 配置说明", tool.Command)
		}
		fmt.Println("沿用已有 config.yaml")
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	var data []byte
	var err error
	if source && toolName == "" {
		root, e := projectRoot(project)
		if e != nil {
			return e
		}
		sourceDir, e := os.Getwd()
		if e != nil {
			return e
		}
		sourceDir, e = filepath.EvalSymlinks(sourceDir)
		if e != nil {
			return e
		}
		data, err = firststart.SourceConfig(root, func(tool firststart.Tool) (string, error) {
			path, err := tool.Find("", agent.PublicTraeCandidate)
			if err == nil && sourceDir != root {
				// PROJECT may target a different checkout. The launcher
				// checkout must not supply its own commands either.
				_, err = firststart.OutsideExecutable(sourceDir, path)
			}
			return path, err
		})
	} else if toolName == "" {
		if project != "" {
			return errors.New("指定 PROJECT 时请同时选择 AGENT")
		}
		data, err = os.ReadFile("config.example.yaml")
	} else {
		root, path, e := projectPaths(toolName, project)
		if e != nil {
			return e
		}
		data, err = firststart.ConfigWithModel(toolName, root, path, model)
	}
	if err != nil {
		return err
	}
	if err := createConfig(target, data); err != nil {
		return err
	}
	if source && toolName == "" {
		fmt.Println("已添加 Git 工作区。启动后仅在此项目启用通过检查的本机工具，可在「设置 → AI 工具与项目」停用。")
	}
	fmt.Println("已创建 config.yaml。默认显示本机外部会话和历史，支持直连的窗口沿用原进程权限。仅查看请设 node.outside.control 为 false，关闭发现请设 node.outside.disabled 为 true。")
	fmt.Println("启动后打开 http://127.0.0.1:7788/#/today")
	return nil
}

func createConfig(target string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(target), ".first-run-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if e := tmp.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	if _, err = config.Load(tmp.Name()); err != nil {
		return err
	}
	// Atomic creation even if two terminals try to initialize simultaneously.
	if err = os.Link(tmp.Name(), target); err != nil {
		return fmt.Errorf("未写入配置，保留现有文件: %w", err)
	}
	return nil
}

func projectPaths(command, project string) (string, string, error) {
	tool, e := firststart.Select(command)
	if e != nil {
		return "", "", e
	}
	path, e := tool.Find("", agent.PublicTraeCandidate)
	if errors.Is(e, firststart.ErrWrongCLI) {
		return "", "", e
	}
	if e != nil {
		return "", "", fmt.Errorf("找不到 %s，请先安装并在终端登录，再重试，或用原命令打开工作台", tool.Command)
	}
	root, err := projectRoot(project)
	return root, path, err
}

func projectRoot(project string) (string, error) {
	if project == "" {
		project = "."
	}
	root, e := exec.Command("git", "-C", project, "rev-parse", "--show-toplevel").Output()
	if e != nil {
		return "", errors.New("PROJECT 需要是已提交过的 Git 项目根目录")
	}
	clean, e := filepath.Abs(project)
	if e != nil {
		return "", e
	}
	clean, e = filepath.EvalSymlinks(clean)
	if e != nil {
		return "", e
	}
	home, e := os.UserHomeDir()
	if e != nil {
		return "", e
	}
	home, e = filepath.EvalSymlinks(home)
	if e != nil {
		return "", e
	}
	if filepath.Dir(clean) == clean || clean == home || clean != strings.TrimSuffix(string(root), "\n") {
		return "", errors.New("请明确选择可信 Git 项目的根目录，不可选择主目录或项目子目录")
	}
	if e = exec.Command("git", "-C", clean, "rev-parse", "--verify", "HEAD^{commit}").Run(); e != nil {
		return "", errors.New("请选择已有提交的可信 Git 项目根目录后重试")
	}

	return clean, nil
}

func profilePath(agent, project string) (string, error) {
	return profileWithModel(agent, project, "")
}

func profileWithModel(agent, project, model string) (string, error) {
	if agent == "" || project == "" {
		return "", errors.New("请同时指定 -agent 和 -project 可信 Git 根目录")
	}
	current, err := os.ReadFile("config.yaml")
	if err != nil {
		return "", fmt.Errorf("请先运行 lifeagent init 初始化工作台：%w", err)
	}
	template, err := os.ReadFile("config.example.yaml")
	if err != nil {
		return "", fmt.Errorf("缺少原始示例，请使用原启动方式：%w", err)
	}
	if err := firststart.CheckBlank(current, template); err != nil {
		return "", err
	}
	root, tool, err := projectPaths(agent, project)
	if err != nil {
		return "", err
	}
	dir, data, err := firststart.ProfileWithModel(agent, root, tool, model)
	if err != nil {
		return "", err
	}
	// Never follow an existing profile directory link outside this installation.
	for _, folder := range []string{filepath.Dir(dir), dir} {
		if err = os.Mkdir(folder, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return "", err
		}
		info, err := os.Lstat(folder)
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return "", fmt.Errorf("%s 需要是本地目录，未写入", folder)
		}
	}
	path := filepath.Join(dir, "config.yaml")
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return path, createConfig(path, data)
	}
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("项目配置需要是普通文件")
	}
	existing, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	// Keep the previous profile byte-for-byte and reuse its data directory.
	if upgraded, ok := firststart.UpgradeProfile(agent, existing, data); ok {
		data = upgraded
		path = filepath.Join(dir, "config-assistant.yaml")
		info, err = os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			return path, createConfig(path, data)
		}
		if err != nil || !info.Mode().IsRegular() {
			return "", errors.New("无法读取项目助手配置，原配置已保留")
		}
		existing, err = os.ReadFile(path)
		if err != nil {
			return "", err
		}
	}
	if !firststart.MatchesProfile(existing, data) {
		return "", fmt.Errorf("项目配置或工具路径已变化，未覆盖。请核对 %s，确认后可用 -config 指定该文件启动", path)
	}
	return path, nil
}

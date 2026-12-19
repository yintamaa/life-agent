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
	"github.com/yintamaa/life-agent/pkg/firststart"
)

func initLocal(args []string) {
	fs := flag.NewFlagSet("lifeagent init", flag.ExitOnError)
	agent := fs.String("agent", "", "启用已登录的本机命令行工具 codex、claude 或 agy")
	project := fs.String("project", "", "可信 Git 项目根目录，默认为当前目录")
	fs.Parse(args)
	if fs.NArg() != 0 {
		fs.Usage()
		os.Exit(2)
	}
	if err := prepare(*agent, *project); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func prepare(agent, project string) error {
	const target = "config.yaml"
	if _, err := os.Lstat(target); err == nil {
		if agent != "" || project != "" {
			return errors.New("已有 config.yaml，未更改。使用 ./bin/lifeagent 启动，或在设置 → 接入指南查看已有配置的接入步骤")
		}
		fmt.Println("沿用已有 config.yaml")
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	var data []byte
	var err error
	if agent == "" {
		if project != "" {
			return errors.New("指定 PROJECT 时请同时选择 AGENT")
		}
		data, err = os.ReadFile("config.example.yaml")
	} else {
		tool, e := firststart.Select(agent)
		if e != nil {
			return e
		}
		path, e := exec.LookPath(tool.Command)
		if e != nil {
			return fmt.Errorf("找不到 %s，请先安装并在终端登录，或运行 ./bin/lifeagent init 仅初始化工作台", tool.Command)
		}
		if project == "" {
			project = "."
		}
		root, e := exec.Command("git", "-C", project, "rev-parse", "--show-toplevel").Output()
		if e != nil {
			return errors.New("PROJECT 需要是已提交过的 Git 项目根目录")
		}
		clean, e := filepath.Abs(project)
		if e != nil {
			return e
		}
		clean, e = filepath.EvalSymlinks(clean)
		if e != nil {
			return e
		}
		home, _ := os.UserHomeDir()
		if clean == home || clean != strings.TrimSuffix(string(root), "\n") {
			return errors.New("请明确选择可信 Git 项目的根目录，不可选择主目录或项目子目录")
		}
		if e = exec.Command("git", "-C", clean, "rev-parse", "--verify", "HEAD").Run(); e != nil {
			return errors.New("请先在项目中完成首次提交")
		}
		data, err = firststart.Config(agent, clean, path)
	}
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(".", ".first-run-*")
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
	fmt.Println("已创建 config.yaml。启动后打开 http://127.0.0.1:7788/?ui=2#/today")
	return nil
}

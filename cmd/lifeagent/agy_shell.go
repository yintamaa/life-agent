package main

import (
	"fmt"
	"os"

	"github.com/yintamaa/life-agent/pkg/firststart"
)

func agyShell(args []string) error {
	if len(args) == 0 || len(args) == 1 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Println(`lifeagent agy-shell zsh|bash|powershell
以下命令将终端配置追加到自己的启动文件，按所用终端选一条执行一次。
  ./bin/lifeagent agy-shell zsh >> ~/.zshrc
  ./bin/lifeagent agy-shell bash >> ~/.bashrc
  .\bin\lifeagent.exe agy-shell powershell | Add-Content -LiteralPath $PROFILE -Encoding utf8
打开新终端后直接运行 agy 即可配对。已有 agy 别名或函数时保留原设置。
已授权的小刺客户端可操作这些会话，审批仍在原终端。不会更改已有窗口或替换 agy。
删除两行 Moki agy 标记和中间的内容，重新打开终端即可撤销。`)
		return nil
	}
	if len(args) != 1 {
		return fmt.Errorf("用法：lifeagent agy-shell zsh|bash|powershell")
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	script, err := firststart.AgyShell(args[0], exe)
	if err != nil {
		return err
	}
	_, err = fmt.Print(script)
	return err
}

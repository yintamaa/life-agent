package firststart

import (
	"fmt"
	"path/filepath"
	"strings"
)

// AgyShell returns a profile fragment. Installing it is an explicit, one-time
// choice by the shell owner. Do not modify PATH or the vendor's executable:
// scripts, editor integrations and the launcher itself need the original agy.
func AgyShell(shell, launcher string) (string, error) {
	if !filepath.IsAbs(launcher) || strings.ContainsAny(launcher, "\x00\r\n") {
		return "", fmt.Errorf("需要小刺启动程序的绝对路径")
	}
	switch shell {
	case "zsh", "bash":
		quoted := "'" + strings.ReplaceAll(launcher, "'", "'\\''") + "'"
		return `
# >>> Moki agy >>>
if [[ $- == *i* ]] && ! alias agy >/dev/null 2>&1 && ! typeset -f agy >/dev/null 2>&1; then
  function agy {
    local moki_launcher=` + quoted + `
    if [[ -t 0 && -t 1 && -x "$moki_launcher" ]]; then
      "$moki_launcher" agy "$@"
    else
      command agy "$@"
    fi
  }
fi
# <<< Moki agy <<<
`, nil
	case "powershell":
		quoted := "'" + strings.ReplaceAll(launcher, "'", "''") + "'"
		return `
# >>> Moki agy >>>
if (-not (Get-Command agy -CommandType Alias,Function -ErrorAction SilentlyContinue)) {
  function global:agy {
    $mokiLauncher = ` + quoted + `
    if (-not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected -and (Test-Path -LiteralPath $mokiLauncher -PathType Leaf)) {
      & $mokiLauncher agy @args
    } else {
      & (Get-Command agy -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source @args
    }
  }
}
# <<< Moki agy <<<
`, nil
	default:
		return "", fmt.Errorf("请选择 zsh、bash 或 powershell")
	}
}

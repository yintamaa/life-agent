//go:build unix

package node

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/localproc"
)

// sessionProcesses asks ps which of pids are running, with their names and start times.
func sessionProcesses(ctx context.Context, pids []int) map[int]procInfo {
	out := map[int]procInfo{}
	if len(pids) == 0 {
		return out
	}
	list := make([]string, len(pids))
	for i, p := range pids {
		list[i] = strconv.Itoa(p)
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	// ps exits 1 when some pids are gone; the rows it printed still count.
	cmd := exec.CommandContext(ctx, localproc.SystemTool("ps"), "-o", "pid=,lstart=,comm=", "-p", strings.Join(list, ","))
	cmd.Env = append(os.Environ(), "LC_ALL=C") // English month and day names
	b, _ := cmd.Output()
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) < 7 { // pid, 5 lstart fields, comm
			continue
		}
		pid, err := strconv.Atoi(f[0])
		if err != nil {
			continue
		}
		p := procInfo{comm: strings.Join(f[6:], " ")}
		if t, err := time.ParseInLocation(lstartLayout, strings.Join(f[1:6], " "), time.Local); err == nil {
			p.start = t
		}
		out[pid] = p
	}
	return out
}

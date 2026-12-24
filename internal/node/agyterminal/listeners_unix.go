//go:build unix

package agyterminal

import (
	"context"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/yintamaa/life-agent/pkg/localproc"
)

func childListeners(ctx context.Context, pid int) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, localproc.SystemTool("lsof"), "-nP", "-a", "-p", strconv.Itoa(pid), "-iTCP", "-sTCP:LISTEN", "-Fn").Output()
	if err != nil {
		return nil, err
	}
	var addresses []string
	for _, line := range strings.Split(string(data), "\n") {
		if addr, ok := strings.CutPrefix(line, "n"); ok {
			addresses = append(addresses, addr)
		}
	}
	return addresses, nil
}

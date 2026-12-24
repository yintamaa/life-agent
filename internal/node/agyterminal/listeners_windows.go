package agyterminal

import (
	"context"
	"encoding/binary"
	"net"
	"strconv"
	"unsafe"

	"golang.org/x/sys/windows"
)

var tcpTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetExtendedTcpTable")

// Only return loopback listeners owned by the interactive child we started.
// These are MIB_TCPROW_OWNER_PID and MIB_TCP6ROW_OWNER_PID, respectively.
func childListeners(ctx context.Context, pid int) ([]string, error) {
	const listeners = 3 // TCP_TABLE_OWNER_PID_LISTENER
	var out []string
	for _, family := range []struct {
		af             uintptr
		size, ip, port int
	}{
		{windows.AF_INET, 24, 4, 8},
		{windows.AF_INET6, 56, 0, 20},
	} {
		var size uint32 = 4096
		for {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if size < 4 || size > 16<<20 {
				return nil, unavailable
			}
			buf := make([]byte, size)
			code, _, _ := tcpTable.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0, family.af, listeners, 0)
			if windows.Errno(code) == windows.ERROR_INSUFFICIENT_BUFFER {
				continue
			}
			if code != 0 {
				return nil, windows.Errno(code)
			}
			count := int(binary.LittleEndian.Uint32(buf))
			if count > (len(buf)-4)/family.size {
				return nil, unavailable
			}
			for i := 0; i < count; i++ {
				row := buf[4+i*family.size:][:family.size]
				if int(binary.LittleEndian.Uint32(row[len(row)-4:])) != pid {
					continue
				}
				width := net.IPv4len
				if family.af == windows.AF_INET6 {
					width = net.IPv6len
				}
				ip := net.IP(row[family.ip : family.ip+width])
				if ip.IsLoopback() {
					port := binary.BigEndian.Uint16(row[family.port:])
					out = append(out, net.JoinHostPort(ip.String(), strconv.Itoa(int(port))))
				}
			}
			break
		}
	}
	return out, nil
}

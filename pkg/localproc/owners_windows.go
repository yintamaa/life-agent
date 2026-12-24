package localproc

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

func ProtectSocket(path string) error {
	if !PrivateSocket(path) {
		return os.ErrPermission
	}
	return nil
}

func ProcessRunning(pid int) (bool, error) {
	if pid <= 0 {
		return false, os.ErrInvalid
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer windows.CloseHandle(h)
	state, err := windows.WaitForSingleObject(h, 0)
	return state == uint32(windows.WAIT_TIMEOUT), err
}

// Query only the caller's specific CLI lock files. Open for attributes with
// full sharing, never take a writer lock and never read conversation contents.
func fileOwner(path string, pid int) (int, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	h, err := windows.CreateFile(p, windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(h)
	var st windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &st); err != nil {
		return 0, err
	}
	if st.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		return 0, os.ErrInvalid
	}
	// FILE_PROCESS_IDS_USING_FILE_INFORMATION from the Windows SDK.
	// Fail closed on unsupported filesystems or a truncated list.
	const fileProcessIdsUsingFileInformation = 47
	var ids struct {
		Count uint32
		PIDs  [128]uintptr
	}
	var ios windows.IO_STATUS_BLOCK
	err = windows.NtQueryInformationFile(h, &ios, (*byte)(unsafe.Pointer(&ids)), uint32(unsafe.Sizeof(ids)), fileProcessIdsUsingFileInformation)
	if err != nil {
		return 0, err
	}
	if ids.Count > uint32(len(ids.PIDs)) || ios.Information < unsafe.Offsetof(ids.PIDs)+uintptr(ids.Count)*unsafe.Sizeof(ids.PIDs[0]) {
		return 0, errors.New("无法核对文件持有进程")
	}
	owner := 0
	for _, id := range ids.PIDs[:ids.Count] {
		// Our own read-only query handle is not an external CLI.
		if int(id) == os.Getpid() || pid > 0 && int(id) != pid {
			continue
		}
		if id == 0 || owner != 0 && owner != int(id) {
			return Shared, nil
		}
		owner = int(id)
	}
	return owner, nil
}

func FileOwners(ctx context.Context, files []string, pid int) (map[string]int, error) {
	out := make(map[string]int)
	for _, path := range files {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		owner, err := fileOwner(path, pid)
		if err != nil {
			return nil, err
		}
		if owner != 0 {
			out[filepath.Base(path)] = owner
		}
	}
	return out, nil
}

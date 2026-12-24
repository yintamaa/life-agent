package localproc

import (
	"crypto/rand"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const exeSuffix = ".exe"

// Go synthesizes Unix permission bits on Windows. Check the ACL instead,
// including inherited grants and an executable's actual open handle.
func trusted(sd *windows.SECURITY_DESCRIPTOR, private bool) bool {
	return allowed(sd, private, !private)
}

func allowed(sd *windows.SECURITY_DESCRIPTOR, private, systemOwner bool) bool {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return false
	}
	me := user.User.Sid
	system := func(sid *windows.SID) bool {
		return sid.IsWellKnown(windows.WinLocalSystemSid) || sid.IsWellKnown(windows.WinBuiltinAdministratorsSid)
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || (!owner.Equals(me) && (!systemOwner || !system(owner))) {
		return false
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil {
		return false
	}
	const modify = windows.GENERIC_ALL | windows.GENERIC_WRITE | windows.WRITE_DAC | windows.WRITE_OWNER |
		windows.DELETE | windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA | windows.FILE_WRITE_ATTRIBUTES | windows.FILE_WRITE_EA
	for i := uint32(0); i < uint32(acl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(acl, i, &ace) != nil {
			return false
		}
		if ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
			continue
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return false
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		// OWNER RIGHTS means the file owner already checked above. Python
		// 3.13+ uses this inheritable ACE for private temporary directories.
		if sid.Equals(me) || system(sid) || sid.IsWellKnown(windows.WinCreatorOwnerRightsSid) {
			continue
		}
		if private || ace.Mask&modify != 0 {
			return false
		}
	}
	return true
}

const security = windows.OWNER_SECURITY_INFORMATION | windows.DACL_SECURITY_INFORMATION

func trustedProgram(in *os.File, _ os.FileInfo) bool {
	sd, err := windows.GetSecurityInfo(windows.Handle(in.Fd()), windows.SE_FILE_OBJECT, security)
	return err == nil && trusted(sd, false)
}

func mkdir(dir string) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	id := user.User.Sid.String()
	sd, err := windows.SecurityDescriptorFromString("O:" + id + "D:P(A;OICI;FA;;;" + id + ")(A;OICI;FA;;;SY)")
	if err != nil {
		return err
	}
	p, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return err
	}
	sa := windows.SecurityAttributes{SecurityDescriptor: sd}
	sa.Length = uint32(unsafe.Sizeof(sa))
	return windows.CreateDirectory(p, &sa)
}

func private(path string, st os.FileInfo) bool {
	if st.Sys().(*syscall.Win32FileAttributeData).FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return false
	}
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, security)
	return err == nil && trusted(sd, true)
}

func socketSecurity(path string) (*windows.SECURITY_DESCRIPTOR, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	// Open the AF_UNIX reparse point itself. A normal open would try to
	// follow it like a filesystem link.
	h, err := windows.CreateFile(name, windows.READ_CONTROL, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(h)
	return windows.GetSecurityInfo(h, windows.SE_FILE_OBJECT, security)
}

func PrivateSocket(path string) bool {
	st, err := os.Lstat(path)
	if err != nil || st.Mode()&os.ModeSocket == 0 {
		return false
	}
	sd, err := socketSecurity(path)
	// In an elevated console Windows assigns the Administrators owner to
	// the socket. Require the current user's private parent in that case,
	// and always require a private ACL on the socket itself.
	return err == nil && allowed(sd, true, PrivateDir(filepath.Dir(path), false) == nil)
}

// AF_UNIX limits the UTF-8 byte length including the socket name and NUL.
// Never fall back to an unprotected or network socket.
func SocketDir(prefix string) (string, error) {
	base := os.TempDir()
	if p, err := windows.UTF16PtrFromString(base); err == nil {
		var buf [windows.MAX_PATH]uint16
		if n, err := windows.GetShortPathName(p, &buf[0], uint32(len(buf))); err == nil && n < uint32(len(buf)) {
			base = windows.UTF16ToString(buf[:n])
		}
	}
	dir := filepath.Join(base, prefix+rand.Text()[:12])
	if len(dir)+len(`\control`) >= 108 {
		return "", errors.New("临时路径过长，请将 TEMP 设为本人可写的较短本地目录后重试")
	}
	if err := mkdir(dir); err != nil {
		return "", err
	}
	if err := PrivateDir(dir, false); err != nil {
		os.Remove(dir)
		return "", err
	}
	return dir, nil
}

func lock(f *os.File) error {
	return windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
}

func pipeName(i int) string { return "MOKI_INHERITED_PIPE_" + strconv.Itoa(i) }

// Windows does not support Cmd.ExtraFiles. Duplicate only the requested
// pipe ends, put them on Go's handle allowlist and close the copies on return.
func Start(cmd *exec.Cmd, files ...*os.File) error {
	attr := &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP}
	cmd.SysProcAttr = attr
	cmd.Env = cmd.Environ()
	proc := windows.CurrentProcess()
	for i, file := range files {
		var h windows.Handle
		if err := windows.DuplicateHandle(proc, windows.Handle(file.Fd()), proc, &h, 0, true, windows.DUPLICATE_SAME_ACCESS); err != nil {
			return err
		}
		defer windows.CloseHandle(h)
		attr.AdditionalInheritedHandles = append(attr.AdditionalInheritedHandles, syscall.Handle(h))
		cmd.Env = append(cmd.Env, pipeName(i)+"="+strconv.FormatUint(uint64(h), 10))
	}
	return cmd.Start()
}

func InheritedPipe(index int) (*os.File, error) {
	key := pipeName(index)
	n, err := strconv.ParseUint(os.Getenv(key), 10, strconv.IntSize)
	os.Unsetenv(key)
	if err != nil || n == 0 {
		return nil, errors.New("缺少工作进程管道")
	}
	h := windows.Handle(n)
	if typ, err := windows.GetFileType(h); err != nil || typ != windows.FILE_TYPE_PIPE {
		return nil, errors.New("无效的工作进程管道")
	}
	if err := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, 0); err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), "worker pipe"), nil
}

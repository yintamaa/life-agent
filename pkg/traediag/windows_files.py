"""Read one local Windows path component at a time for TRAE offline copies."""
import ctypes
import errno
import msvcrt
import os
import re
import stat
from contextlib import contextmanager
from ctypes import wintypes as win

_kernel = ctypes.WinDLL("kernel32", use_last_error=True)


def _function(name, result, *arguments):
    func = getattr(_kernel, name)
    func.restype = result
    func.argtypes = arguments
    return func


_open = _function("CreateFileW", win.HANDLE, win.LPCWSTR, win.DWORD, win.DWORD,
                  win.LPVOID, win.DWORD, win.DWORD, win.HANDLE)
_attributes = _function("GetFileInformationByHandleEx", win.BOOL, win.HANDLE,
                        ctypes.c_int, win.LPVOID, win.DWORD)
_close = _function("CloseHandle", win.BOOL, win.HANDLE)
_drive_type = _function("GetDriveTypeW", win.UINT, win.LPCWSTR)
_file_type = _function("GetFileType", win.DWORD, win.HANDLE)


@contextmanager
def windows_open(parent, name, directory):
    # Keep every ancestor open without FILE_SHARE_DELETE or FILE_SHARE_WRITE.
    # No drive-relative paths, UNC shares, device names, streams or aliases
    # with trailing dots/spaces. Check the opened object, not just its name.
    if parent is None:
        if not re.fullmatch(r"[a-zA-Z]:\\", name) or _drive_type(name) not in (2, 3):
            raise OSError(errno.ELOOP, "local drive required")
        path = name
    else:
        if (not name or name[-1] in " ." or re.search(r'[\\/:*?"<>|\x00-\x1f]', name)
                or re.fullmatch(r"(?i)(?:con|prn|aux|nul|(?:com|lpt)[0-9¹²³])(?:\..*)?", name)):
            raise OSError(errno.ELOOP, "invalid component")
        path = os.path.join(parent, name)

    # OPEN_EXISTING with FILE_FLAG_OPEN_REPARSE_POINT prevents following
    # the final component. FILE_FLAG_BACKUP_SEMANTICS is required for dirs.
    flags = 0x00200000 | (0x02000000 if directory else 0)
    # FILE_READ_ATTRIBUTES alone does not participate in share checks.
    # Request FILE_LIST_DIRECTORY as well so a rename conflicts with us.
    access = 0x80 | 0x01 if directory else 0x80000000
    handle = _open(path, access, 1, None, 3, flags, None)
    if handle == win.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        tag = (win.DWORD * 2)()  # FILE_ATTRIBUTE_TAG_INFO
        if not _attributes(handle, 9, tag, ctypes.sizeof(tag)):
            raise ctypes.WinError(ctypes.get_last_error())
        if (_file_type(handle) != 1 or tag[0] & stat.FILE_ATTRIBUTE_REPARSE_POINT or
                bool(tag[0] & stat.FILE_ATTRIBUTE_DIRECTORY) != directory):
            raise OSError(errno.ELOOP, "unsafe object")
        if directory:
            yield path
            return
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY | os.O_NOINHERIT)
        handle = None  # The CRT descriptor now owns the Windows handle.
        try:
            yield fd
        finally:
            os.close(fd)
    finally:
        if handle is not None:
            _close(handle)

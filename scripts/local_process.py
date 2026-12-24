"""Launch a temporary desktop for integration tests. Own only its process tree."""
import os
import subprocess
import time


if os.name == "nt":
    import ctypes
    from ctypes import wintypes as win

    _kernel = ctypes.WinDLL("kernel32", use_last_error=True)

    def _api(name, result, *parameters):
        func = getattr(_kernel, name)
        func.restype, func.argtypes = result, parameters
        return func

    _create = _api("CreateJobObjectW", win.HANDLE, win.LPVOID, win.LPCWSTR)
    _open = _api("OpenProcess", win.HANDLE, win.DWORD, win.BOOL, win.DWORD)
    _assign = _api("AssignProcessToJobObject", win.BOOL, win.HANDLE, win.HANDLE)
    _terminate = _api("TerminateJobObject", win.BOOL, win.HANDLE, win.UINT)
    _query = _api("QueryInformationJobObject", win.BOOL, win.HANDLE, ctypes.c_int,
                  win.LPVOID, win.DWORD, win.LPVOID)
    _close = _api("CloseHandle", win.BOOL, win.HANDLE)

    class _Accounting(ctypes.Structure):
        _fields_ = [("times", ctypes.c_int64 * 4), ("faults", win.DWORD), ("total", win.DWORD),
                    ("active", win.DWORD), ("terminated", win.DWORD)]

    def _check(value):
        if not value:
            raise ctypes.WinError(ctypes.get_last_error())
        return value


class LocalProcess(subprocess.Popen):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        if os.name != "nt":
            return
        # The anonymous job tracks living descendants, including the launcher
        # behind Start.cmd, without tracking or terminating retired workers by PID.
        self.job = None
        try:
            self.job = _check(_create(None, None))
            process = _check(_open(0x0100 | 0x0001, False, self.pid))  # SET_QUOTA | TERMINATE
            try:
                _check(_assign(self.job, process))
            finally:
                _close(process)
        except BaseException:
            if self.job:
                _close(self.job)
            self.kill()
            self.wait(timeout=10)
            raise

    def stop(self):
        if os.name != "nt":
            if self.poll() is None:
                self.terminate()
            self.wait(timeout=45)
            return
        try:
            _check(_terminate(self.job, 1))
            self.wait(timeout=15)
            info = _Accounting()
            deadline = time.monotonic() + 15
            while True:
                _check(_query(self.job, 1, ctypes.byref(info), ctypes.sizeof(info), None))
                if info.active == 0:
                    break
                if time.monotonic() > deadline:
                    raise RuntimeError("temporary processes did not exit")
                time.sleep(.05)
        finally:
            _close(self.job)

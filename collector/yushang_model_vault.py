"""Collector-only credential storage; no plaintext file or subprocess fallback."""
from contextlib import contextmanager
from functools import cache
import re
import sys
from threading import Lock

try:
    import ctypes
except ImportError:  # A trimmed collector runtime may omit the native bindings.
    ctypes = None

_YUSHANG_SERVICE = "com.pulse.selfhosted.collector.model.v1"
_YUSHANG_SERVICE_BYTES = _YUSHANG_SERVICE.encode("ascii")
_YUSHANG_ACCOUNT = re.compile(r"[0-9a-f]{64}")
_YUSHANG_FAILURE = "采集端模型凭据存储操作失败"
_YUSHANG_DUPLICATE = "采集端模型凭据已存在"
_YUSHANG_MAC_NOT_FOUND = -25300
_YUSHANG_MAC_DUPLICATE = -25299
_YUSHANG_WIN_NOT_FOUND = 1168
_YUSHANG_WIN_GENERIC = 1
_YUSHANG_WIN_LOCAL_MACHINE = 2  # Persistent for the current user on this machine.
_YUSHANG_WIN_BLOB_MAX = 2560
_YUSHANG_WIN_SYSTEM32 = 0x800  # LOAD_LIBRARY_SEARCH_SYSTEM32


class YushangVaultError(RuntimeError):
    """Credential-storage failure with no account, key, or raw OS details."""


def _yushang_bind(yushang_library, yushang_name, yushang_result, *yushang_arguments):
    yushang_function = getattr(yushang_library, yushang_name)
    yushang_function.restype = yushang_result
    yushang_function.argtypes = yushang_arguments
    return yushang_function


def _yushang_bytes(yushang_pointer, yushang_length):
    if yushang_length == 0:
        return b""
    if not yushang_pointer:
        raise YushangVaultError(_YUSHANG_FAILURE)
    return ctypes.string_at(yushang_pointer, yushang_length)


class _YushangMacVault:
    def __init__(self):
        yushang_security = ctypes.CDLL("/System/Library/Frameworks/Security.framework/Security")
        yushang_cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        yushang_ptr, yushang_u32, yushang_text = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_char_p
        yushang_ref = ctypes.POINTER(yushang_ptr)
        yushang_fields = (yushang_ptr, yushang_u32, yushang_text, yushang_u32, yushang_text)
        self._yushang_default = _yushang_bind(yushang_security, "SecKeychainCopyDefault", ctypes.c_int32, yushang_ref)
        self._yushang_add = _yushang_bind(yushang_security, "SecKeychainAddGenericPassword", ctypes.c_int32,
                                            *yushang_fields, yushang_u32, yushang_ptr, yushang_ref)
        self._yushang_find = _yushang_bind(yushang_security, "SecKeychainFindGenericPassword", ctypes.c_int32,
                                             *yushang_fields, ctypes.POINTER(yushang_u32), yushang_ref, yushang_ref)
        self._yushang_release_content = _yushang_bind(yushang_security, "SecKeychainItemFreeContent", ctypes.c_int32,
                                                        yushang_ptr, yushang_ptr)
        self._yushang_delete = _yushang_bind(yushang_security, "SecKeychainItemDelete", ctypes.c_int32, yushang_ptr)
        self._yushang_release = _yushang_bind(yushang_cf, "CFRelease", None, yushang_ptr)

    @contextmanager
    def _yushang_fields(self, yushang_account):
        yushang_chain = ctypes.c_void_p()
        if self._yushang_default(ctypes.byref(yushang_chain)) or not yushang_chain:
            raise YushangVaultError(_YUSHANG_FAILURE)
        try:
            yushang_account_bytes = yushang_account.encode("ascii")
            yield (yushang_chain, len(_YUSHANG_SERVICE_BYTES), _YUSHANG_SERVICE_BYTES,
                   len(yushang_account_bytes), yushang_account_bytes)
        finally:
            self._yushang_release(yushang_chain)

    def yushang_store(self, yushang_account, yushang_key):
        if len(yushang_key) > 0xFFFFFFFF:
            raise YushangVaultError(_YUSHANG_FAILURE)
        with self._yushang_fields(yushang_account) as yushang_fields:
            yushang_status = self._yushang_add(*yushang_fields, len(yushang_key), ctypes.c_char_p(yushang_key), None)
        if yushang_status == _YUSHANG_MAC_DUPLICATE:
            raise YushangVaultError(_YUSHANG_DUPLICATE)
        if yushang_status:
            raise YushangVaultError(_YUSHANG_FAILURE)

    def yushang_load(self, yushang_account):
        yushang_size, yushang_data = ctypes.c_uint32(), ctypes.c_void_p()
        with self._yushang_fields(yushang_account) as yushang_fields:
            yushang_status = self._yushang_find(*yushang_fields, ctypes.byref(yushang_size), ctypes.byref(yushang_data), None)
            if yushang_status == _YUSHANG_MAC_NOT_FOUND:
                return None
            if yushang_status:
                raise YushangVaultError(_YUSHANG_FAILURE)
            try:
                return _yushang_bytes(yushang_data, yushang_size.value)
            finally:
                if yushang_data and self._yushang_release_content(None, yushang_data):
                    raise YushangVaultError(_YUSHANG_FAILURE)

    def yushang_forget(self, yushang_account):
        yushang_item = ctypes.c_void_p()
        with self._yushang_fields(yushang_account) as yushang_fields:
            # Request only the item reference, not its secret bytes.
            yushang_status = self._yushang_find(*yushang_fields, None, None, ctypes.byref(yushang_item))
            if yushang_status == _YUSHANG_MAC_NOT_FOUND:
                return
            if yushang_status or not yushang_item:
                raise YushangVaultError(_YUSHANG_FAILURE)
            try:
                if self._yushang_delete(yushang_item) not in (0, _YUSHANG_MAC_NOT_FOUND):
                    raise YushangVaultError(_YUSHANG_FAILURE)
            finally:
                self._yushang_release(yushang_item)


if ctypes is not None:
    class _YushangCredential(ctypes.Structure):
        # CREDENTIALW layout; FILETIME is two DWORDs (not an aligned int64).
        _fields_ = [
            ("Flags", ctypes.c_uint32), ("Type", ctypes.c_uint32),
            ("TargetName", ctypes.c_wchar_p), ("Comment", ctypes.c_wchar_p),
            ("LastWritten", ctypes.c_uint32 * 2), ("CredentialBlobSize", ctypes.c_uint32),
            ("CredentialBlob", ctypes.c_void_p), ("Persist", ctypes.c_uint32),
            ("AttributeCount", ctypes.c_uint32), ("Attributes", ctypes.c_void_p),
            ("TargetAlias", ctypes.c_wchar_p), ("UserName", ctypes.c_wchar_p),
        ]


class _YushangWindowsVault:
    def __init__(self):
        yushang_advapi = ctypes.WinDLL("advapi32.dll", use_last_error=True, winmode=_YUSHANG_WIN_SYSTEM32)
        yushang_kernel = ctypes.WinDLL("kernel32.dll", use_last_error=True, winmode=_YUSHANG_WIN_SYSTEM32)
        yushang_ptr, yushang_dword, yushang_text = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_wchar_p
        self._yushang_record = ctypes.POINTER(_YushangCredential)
        self._yushang_read = _yushang_bind(yushang_advapi, "CredReadW", ctypes.c_int,
                                             yushang_text, yushang_dword, yushang_dword, ctypes.POINTER(self._yushang_record))
        self._yushang_write = _yushang_bind(yushang_advapi, "CredWriteW", ctypes.c_int, self._yushang_record, yushang_dword)
        self._yushang_delete = _yushang_bind(yushang_advapi, "CredDeleteW", ctypes.c_int, yushang_text, yushang_dword, yushang_dword)
        self._yushang_free = _yushang_bind(yushang_advapi, "CredFree", None, yushang_ptr)
        self._yushang_mutex = _yushang_bind(yushang_kernel, "CreateMutexW", yushang_ptr, yushang_ptr, ctypes.c_int, yushang_text)
        self._yushang_wait = _yushang_bind(yushang_kernel, "WaitForSingleObject", yushang_dword, yushang_ptr, yushang_dword)
        self._yushang_unlock = _yushang_bind(yushang_kernel, "ReleaseMutex", ctypes.c_int, yushang_ptr)
        self._yushang_close = _yushang_bind(yushang_kernel, "CloseHandle", ctypes.c_int, yushang_ptr)

    @contextmanager
    def _yushang_locked(self, yushang_account):
        # CredWriteW can overwrite. Serialize this adapter's check/write across sessions.
        yushang_mutex = self._yushang_mutex(None, False, f"Global\\{_YUSHANG_SERVICE}.{yushang_account}")
        if not yushang_mutex:
            raise YushangVaultError(_YUSHANG_FAILURE)
        try:
            # WAIT_OBJECT_0 and WAIT_ABANDONED both grant ownership.
            if self._yushang_wait(yushang_mutex, 5000) not in (0, 0x80):
                raise YushangVaultError(_YUSHANG_FAILURE)
            try:
                yield
            finally:
                if not self._yushang_unlock(yushang_mutex):
                    raise YushangVaultError(_YUSHANG_FAILURE)
        finally:
            if not self._yushang_close(yushang_mutex):
                raise YushangVaultError(_YUSHANG_FAILURE)

    @contextmanager
    def _yushang_open(self, yushang_target):
        yushang_record = self._yushang_record()
        if not self._yushang_read(yushang_target, _YUSHANG_WIN_GENERIC, 0, ctypes.byref(yushang_record)):
            if ctypes.get_last_error() != _YUSHANG_WIN_NOT_FOUND:
                raise YushangVaultError(_YUSHANG_FAILURE)
            yield None
            return
        if not yushang_record:
            raise YushangVaultError(_YUSHANG_FAILURE)
        try:
            yield yushang_record
        finally:
            self._yushang_free(yushang_record)

    def yushang_store(self, yushang_account, yushang_key):
        if len(yushang_key) > _YUSHANG_WIN_BLOB_MAX:
            raise YushangVaultError(_YUSHANG_FAILURE)
        yushang_target = f"{_YUSHANG_SERVICE}/{yushang_account}"
        with self._yushang_locked(yushang_account):
            with self._yushang_open(yushang_target) as yushang_existing:
                if yushang_existing is not None:
                    raise YushangVaultError(_YUSHANG_DUPLICATE)
            yushang_blob = ctypes.c_char_p(yushang_key)
            yushang_record = _YushangCredential(
                Type=_YUSHANG_WIN_GENERIC, TargetName=yushang_target, CredentialBlobSize=len(yushang_key),
                CredentialBlob=ctypes.cast(yushang_blob, ctypes.c_void_p), Persist=_YUSHANG_WIN_LOCAL_MACHINE,
            )
            if not self._yushang_write(ctypes.byref(yushang_record), 0):
                raise YushangVaultError(_YUSHANG_FAILURE)

    def yushang_load(self, yushang_account):
        with self._yushang_open(f"{_YUSHANG_SERVICE}/{yushang_account}") as yushang_record:
            if yushang_record is None:
                return None
            yushang_credential = yushang_record.contents
            return _yushang_bytes(yushang_credential.CredentialBlob, yushang_credential.CredentialBlobSize)

    def yushang_forget(self, yushang_account):
        with self._yushang_locked(yushang_account):
            if not self._yushang_delete(f"{_YUSHANG_SERVICE}/{yushang_account}", _YUSHANG_WIN_GENERIC, 0):
                if ctypes.get_last_error() != _YUSHANG_WIN_NOT_FOUND:
                    raise YushangVaultError(_YUSHANG_FAILURE)


class _YushangMemoryVault:
    def __init__(self):
        self._yushang_keys = {}
        self._yushang_lock = Lock()

    def yushang_store(self, yushang_account, yushang_key):
        with self._yushang_lock:
            if yushang_account in self._yushang_keys:
                raise YushangVaultError(_YUSHANG_DUPLICATE)
            self._yushang_keys[yushang_account] = yushang_key

    def yushang_load(self, yushang_account):
        with self._yushang_lock:
            return self._yushang_keys.get(yushang_account)

    def yushang_forget(self, yushang_account):
        with self._yushang_lock:
            self._yushang_keys.pop(yushang_account, None)


@cache
def _yushang_adapter(yushang_backend_name):
    return {"macos": _YushangMacVault, "windows": _YushangWindowsVault}[yushang_backend_name]()


_YUSHANG_MEMORY = _YushangMemoryVault()


def yushang_backend() -> str:
    if ctypes is not None:
        if sys.platform == "darwin":
            return "macos"
        if sys.platform == "win32":
            return "windows"
    return "memory"


@contextmanager
def _yushang_use(yushang_account):
    if not isinstance(yushang_account, str) or not _YUSHANG_ACCOUNT.fullmatch(yushang_account):
        raise YushangVaultError(_YUSHANG_FAILURE) from None
    yushang_message = _YUSHANG_FAILURE
    try:
        yushang_name = yushang_backend()
        yushang_vault = _YUSHANG_MEMORY if yushang_name == "memory" else _yushang_adapter(yushang_name)
        yield yushang_vault, str.__str__(yushang_account)
    except YushangVaultError as yushang_error:
        if yushang_error.args == (_YUSHANG_DUPLICATE,):
            yushang_message = _YUSHANG_DUPLICATE
    except Exception:
        pass
    else:
        return
    # Discard native/codec details, including the original exception chain.
    raise YushangVaultError(yushang_message) from None


def yushang_store(account: str, key: str) -> None:
    """Create a new model credential; an existing account is never updated."""
    if not isinstance(key, str):
        raise YushangVaultError(_YUSHANG_FAILURE) from None
    with _yushang_use(account) as (yushang_vault, yushang_account):
        yushang_vault.yushang_store(yushang_account, str.encode(key, "utf-8"))


def yushang_load(account: str) -> str | None:
    """Read the model credential, or return None only when it does not exist."""
    with _yushang_use(account) as (yushang_vault, yushang_account):
        yushang_data = yushang_vault.yushang_load(yushang_account)
        return None if yushang_data is None else yushang_data.decode("utf-8")


def yushang_forget(account: str) -> None:
    """Delete only this model credential; a missing credential is success."""
    with _yushang_use(account) as (yushang_vault, yushang_account):
        yushang_vault.yushang_forget(yushang_account)

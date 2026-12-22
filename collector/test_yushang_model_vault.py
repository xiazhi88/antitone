"""Exercise isolated native-call doubles. The host probe only resolves symbols."""
from concurrent.futures import ThreadPoolExecutor
from threading import Lock, local
from types import SimpleNamespace
import traceback
import unittest
from unittest.mock import Mock, patch

import yushang_model_vault as yushang_vault

ctypes = yushang_vault.ctypes
_YUSHANG_SERVICE = "com.pulse.selfhosted.collector.model.v1"
_YUSHANG_ACCOUNT = "a" * 64
_YUSHANG_OTHER = "b" * 64
_YUSHANG_KEY = "synthetic-模型\0key"


class YushangVaultTest(unittest.TestCase):
    def setUp(self):
        yushang_vault._yushang_adapter.cache_clear()
        self.addCleanup(yushang_vault._yushang_adapter.cache_clear)
        self._yushang_patch(yushang_vault, "_YUSHANG_MEMORY", yushang_vault._YushangMemoryVault())

    def _yushang_patch(self, yushang_owner, yushang_attr, *yushang_value, **yushang_options):
        yushang_patch = patch.object(yushang_owner, yushang_attr, *yushang_value, **yushang_options)
        self.addCleanup(yushang_patch.stop)
        return yushang_patch.start()

    def _yushang_round_trip(self):
        self.assertIsNone(yushang_vault.yushang_load(_YUSHANG_ACCOUNT))
        yushang_vault.yushang_forget(_YUSHANG_ACCOUNT)
        yushang_vault.yushang_store(_YUSHANG_ACCOUNT, _YUSHANG_KEY)
        yushang_vault.yushang_store(_YUSHANG_OTHER, "")
        with self.assertRaisesRegex(yushang_vault.YushangVaultError, "已存在"):
            yushang_vault.yushang_store(_YUSHANG_ACCOUNT, "replacement")
        self.assertEqual(yushang_vault.yushang_load(_YUSHANG_ACCOUNT), _YUSHANG_KEY)
        yushang_vault.yushang_forget(_YUSHANG_ACCOUNT)
        yushang_vault.yushang_forget(_YUSHANG_ACCOUNT)
        self.assertIsNone(yushang_vault.yushang_load(_YUSHANG_ACCOUNT))
        self.assertEqual(yushang_vault.yushang_load(_YUSHANG_OTHER), "")

    def test_yushang_memory_contract_without_ctypes(self):
        self._yushang_patch(yushang_vault.sys, "platform", "darwin")
        self._yushang_patch(yushang_vault, "ctypes", None)
        self.assertEqual(yushang_vault.yushang_backend(), "memory")
        self._yushang_round_trip()

    def test_yushang_invalid_input_never_hits_backend(self):
        with patch.object(yushang_vault, "yushang_backend", side_effect=AssertionError) as yushang_backend:
            for yushang_bad in (None, "a" * 63, "A" * 64, "a" * 64 + "\n", "x" * 64):
                with self.subTest(yushang_bad=yushang_bad):
                    for yushang_operation in (yushang_vault.yushang_load, yushang_vault.yushang_forget):
                        with self.assertRaises(yushang_vault.YushangVaultError):
                            yushang_operation(yushang_bad)
                    with self.assertRaises(yushang_vault.YushangVaultError):
                        yushang_vault.yushang_store(yushang_bad, _YUSHANG_KEY)
            yushang_backend.assert_not_called()
        self._yushang_patch(yushang_vault.sys, "platform", "linux")
        self.assertEqual(yushang_vault.yushang_backend(), "memory")
        for yushang_bad_key in (None, b"synthetic", "\ud800"):
            with self.assertRaises(yushang_vault.YushangVaultError):
                yushang_vault.yushang_store(_YUSHANG_ACCOUNT, yushang_bad_key)

    @unittest.skipIf(ctypes is None, "ctypes is not installed")
    def test_yushang_macos_scoped_native_calls_and_cleanup(self):
        self._yushang_patch(yushang_vault.sys, "platform", "darwin")
        yushang_other_service = (b"other.service", _YUSHANG_ACCOUNT.encode())
        yushang_keys = {yushang_other_service: b"synthetic-other-service"}
        yushang_buffers, yushang_items = {}, {}

        def yushang_default(yushang_chain):
            yushang_chain._obj.value = 47
            return 0

        def yushang_identity(yushang_chain, yushang_service_len, yushang_service, yushang_account_len, yushang_account):
            self.assertEqual(yushang_chain.value, 47)
            self.assertEqual(yushang_service_len, len(_YUSHANG_SERVICE))
            self.assertEqual(yushang_service, _YUSHANG_SERVICE.encode())
            self.assertEqual(yushang_account_len, 64)
            return yushang_service, yushang_account

        def yushang_add(*yushang_args):
            yushang_id = yushang_identity(*yushang_args[:5])
            yushang_count, yushang_ptr, yushang_ref = yushang_args[5:]
            self.assertIsNone(yushang_ref)
            if yushang_id in yushang_keys:
                return -25299
            yushang_keys[yushang_id] = ctypes.string_at(yushang_ptr, yushang_count)
            return 0

        def yushang_find(*yushang_args):
            yushang_id = yushang_identity(*yushang_args[:5])
            yushang_count, yushang_out, yushang_ref = yushang_args[5:]
            if yushang_id not in yushang_keys:
                return -25300
            if yushang_ref is not None:
                self.assertIsNone(yushang_count)
                self.assertIsNone(yushang_out)
                yushang_ref._obj.value = 48
                yushang_items[48] = yushang_id
            else:
                yushang_data = yushang_keys[yushang_id]
                yushang_buffer = ctypes.create_string_buffer(yushang_data)
                yushang_count._obj.value = len(yushang_data)
                yushang_out._obj.value = ctypes.addressof(yushang_buffer)
                yushang_buffers[yushang_out._obj.value] = yushang_buffer
            return 0

        def yushang_free_content(yushang_attrs, yushang_data):
            self.assertIsNone(yushang_attrs)
            del yushang_buffers[yushang_data.value]
            return 0

        def yushang_delete(yushang_item):
            del yushang_keys[yushang_items[yushang_item.value]]
            return 0

        def yushang_release(yushang_ref):
            if yushang_ref.value != 47:
                del yushang_items[yushang_ref.value]

        yushang_security = SimpleNamespace(SecKeychainCopyDefault=Mock(side_effect=yushang_default),
                                            SecKeychainAddGenericPassword=Mock(side_effect=yushang_add),
                                            SecKeychainFindGenericPassword=Mock(side_effect=yushang_find),
                                            SecKeychainItemFreeContent=Mock(side_effect=yushang_free_content),
                                            SecKeychainItemDelete=Mock(side_effect=yushang_delete))
        yushang_cf = SimpleNamespace(CFRelease=Mock(side_effect=yushang_release))
        self._yushang_patch(ctypes, "CDLL", side_effect=[yushang_security, yushang_cf])
        self.assertEqual(yushang_vault.yushang_backend(), "macos")
        self._yushang_round_trip()
        self.assertIn(yushang_other_service, yushang_keys)
        self.assertEqual(yushang_buffers, {})
        self.assertEqual(yushang_items, {})
        self.assertEqual(yushang_cf.CFRelease.call_count, yushang_security.SecKeychainCopyDefault.call_count + 1)
        yushang_security.SecKeychainFindGenericPassword.side_effect = None
        yushang_security.SecKeychainFindGenericPassword.return_value = -25308
        with self.assertRaises(yushang_vault.YushangVaultError):
            yushang_vault.yushang_load(_YUSHANG_ACCOUNT)

    @unittest.skipIf(ctypes is None, "ctypes is not installed")
    def test_yushang_windows_contract_and_competing_creates(self):
        self._yushang_patch(yushang_vault.sys, "platform", "win32")
        yushang_other_service = "other.service/" + _YUSHANG_ACCOUNT
        yushang_keys = {yushang_other_service: b"synthetic-other-service"}
        yushang_buffers = {}
        yushang_mutex, yushang_state = Lock(), local()
        yushang_type = yushang_vault._YushangCredential

        def yushang_miss():
            yushang_state.yushang_error = 1168
            return 0

        def yushang_read(yushang_target, yushang_kind, yushang_flags, yushang_out):
            self.assertTrue(yushang_target.startswith(_YUSHANG_SERVICE + "/"))
            self.assertEqual((yushang_kind, yushang_flags), (1, 0))
            if yushang_target not in yushang_keys:
                return yushang_miss()
            yushang_data = yushang_keys[yushang_target]
            yushang_blob = ctypes.create_string_buffer(yushang_data)
            yushang_record = yushang_type(CredentialBlob=ctypes.addressof(yushang_blob), CredentialBlobSize=len(yushang_data))
            ctypes.cast(yushang_out, ctypes.POINTER(ctypes.POINTER(yushang_type)))[0] = ctypes.pointer(yushang_record)
            yushang_buffers[ctypes.addressof(yushang_record)] = (yushang_record, yushang_blob)
            return 1

        def yushang_write(yushang_arg, yushang_flags):
            self.assertTrue(yushang_mutex.locked())
            yushang_record = yushang_arg._obj
            self.assertEqual((yushang_record.Type, yushang_record.Persist, yushang_flags), (1, 2, 0))
            self.assertTrue(yushang_record.TargetName.startswith(_YUSHANG_SERVICE + "/"))
            yushang_keys[yushang_record.TargetName] = ctypes.string_at(yushang_record.CredentialBlob, yushang_record.CredentialBlobSize)
            return 1

        def yushang_delete(yushang_target, yushang_kind, yushang_flags):
            self.assertTrue(yushang_mutex.locked())
            self.assertTrue(yushang_target.startswith(_YUSHANG_SERVICE + "/"))
            self.assertEqual((yushang_kind, yushang_flags), (1, 0))
            return 1 if yushang_keys.pop(yushang_target, None) is not None else yushang_miss()

        def yushang_create(yushang_attrs, yushang_owned, yushang_name):
            self.assertIsNone(yushang_attrs)
            self.assertFalse(yushang_owned)
            self.assertIn(yushang_name, [f"Global\\{_YUSHANG_SERVICE}.{yushang_id}" for yushang_id in (_YUSHANG_ACCOUNT, _YUSHANG_OTHER)])
            return 47

        def yushang_unlock(yushang_handle):
            yushang_mutex.release()
            return 1

        yushang_advapi = SimpleNamespace(CredReadW=Mock(side_effect=yushang_read), CredWriteW=Mock(side_effect=yushang_write),
                                         CredDeleteW=Mock(side_effect=yushang_delete),
                                         CredFree=Mock(side_effect=lambda yushang_p: yushang_buffers.pop(ctypes.addressof(yushang_p.contents))))
        yushang_kernel = SimpleNamespace(CreateMutexW=Mock(side_effect=yushang_create),
                                         WaitForSingleObject=Mock(side_effect=lambda yushang_handle, yushang_timeout: 0 if yushang_mutex.acquire(timeout=1) else 0x102),
                                         ReleaseMutex=Mock(side_effect=yushang_unlock), CloseHandle=Mock(return_value=1))
        def yushang_library(yushang_name, *, use_last_error, winmode):
            self.assertTrue(use_last_error)
            self.assertEqual(winmode, 0x800)
            return {"advapi32.dll": yushang_advapi, "kernel32.dll": yushang_kernel}[yushang_name]

        self._yushang_patch(ctypes, "WinDLL", create=True, side_effect=yushang_library)
        self._yushang_patch(ctypes, "get_last_error", create=True, side_effect=lambda: yushang_state.yushang_error)
        self.assertEqual(yushang_vault.yushang_backend(), "windows")
        self._yushang_round_trip()
        self.assertIn(yushang_other_service, yushang_keys)
        self.assertEqual(ctypes.sizeof(yushang_type), 80 if ctypes.sizeof(ctypes.c_void_p) == 8 else 52)
        with self.assertRaises(yushang_vault.YushangVaultError):
            yushang_vault.yushang_store(_YUSHANG_ACCOUNT, "测" * 854)
        self.assertEqual(yushang_advapi.CredWriteW.call_count, 2)

        def yushang_try_store(yushang_index):
            try:
                yushang_vault.yushang_store(_YUSHANG_ACCOUNT, str(yushang_index))
            except yushang_vault.YushangVaultError:
                return False
            return True

        with ThreadPoolExecutor(max_workers=8) as yushang_pool:
            yushang_results = list(yushang_pool.map(yushang_try_store, range(16)))
        self.assertEqual(sum(yushang_results), 1)
        self.assertEqual(yushang_vault.yushang_load(_YUSHANG_ACCOUNT), str(yushang_results.index(True)))
        self.assertEqual(yushang_advapi.CredWriteW.call_count, 3)
        self.assertFalse(yushang_mutex.locked())
        self.assertEqual(yushang_buffers, {})
        self.assertEqual(yushang_kernel.CloseHandle.call_count, yushang_kernel.CreateMutexW.call_count)
        yushang_wait = yushang_kernel.WaitForSingleObject
        yushang_wait.side_effect = None
        yushang_wait.return_value = 0x102
        with self.assertRaises(yushang_vault.YushangVaultError):
            yushang_vault.yushang_forget(_YUSHANG_ACCOUNT)
        self.assertEqual(yushang_kernel.CloseHandle.call_count, yushang_kernel.CreateMutexW.call_count)

    @unittest.skipIf(ctypes is None, "ctypes is not installed")
    def test_yushang_native_load_failure_is_redacted_not_downgraded(self):
        self._yushang_patch(yushang_vault.sys, "platform", "darwin")
        self._yushang_patch(ctypes, "CDLL", side_effect=OSError("fixture-detail-that-must-not-leak"))
        self.assertEqual(yushang_vault.yushang_backend(), "macos")
        with self.assertRaises(yushang_vault.YushangVaultError) as yushang_result:
            yushang_vault.yushang_store(_YUSHANG_ACCOUNT, _YUSHANG_KEY)
        self.assertIsNone(yushang_result.exception.__context__)
        yushang_trace = "".join(traceback.format_exception(yushang_result.exception))
        self.assertNotIn("fixture-detail-that-must-not-leak", yushang_trace)
        self.assertNotIn(_YUSHANG_ACCOUNT, yushang_trace)
        self.assertNotIn(_YUSHANG_KEY, yushang_trace)

    @unittest.skipIf(yushang_vault.yushang_backend() == "memory", "no supported host library")
    def test_yushang_host_loads_symbols_without_accessing_credentials(self):
        self.assertIsNotNone(yushang_vault._yushang_adapter(yushang_vault.yushang_backend()))


if __name__ == "__main__":
    unittest.main()

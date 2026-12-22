//! Per-user credential store. No plaintext disk or command-line fallback.
const YUSHANG_SERVICE: &str = "com.pulse.selfhosted";
const YUSHANG_SLOT: &str = "endpoint-settings-v1";
pub const YUSHANG_VAULT_ERROR: &str = "系统凭据存储不可用";

#[cfg(target_os = "macos")]
pub fn yushang_read() -> Result<Option<Vec<u8>>, &'static str> {
    use security_framework::passwords::get_generic_password;
    match get_generic_password(YUSHANG_SERVICE, YUSHANG_SLOT) {
        Ok(yushang_data) => Ok(Some(yushang_data)),
        Err(yushang_err) if yushang_err.code() == -25300 => Ok(None), // errSecItemNotFound
        Err(_) => Err(YUSHANG_VAULT_ERROR),
    }
}

#[cfg(target_os = "macos")]
pub fn yushang_write(yushang_data: &[u8]) -> Result<(), &'static str> {
    use security_framework::passwords::{delete_generic_password, set_generic_password};
    if yushang_data.is_empty() {
        return match delete_generic_password(YUSHANG_SERVICE, YUSHANG_SLOT) {
            Ok(()) => Ok(()),
            Err(yushang_err) if yushang_err.code() == -25300 => Ok(()),
            Err(_) => Err(YUSHANG_VAULT_ERROR),
        };
    }
    set_generic_password(YUSHANG_SERVICE, YUSHANG_SLOT, yushang_data)
        .map_err(|_| YUSHANG_VAULT_ERROR)
}

#[cfg(windows)]
fn yushang_target() -> Vec<u16> {
    format!("{YUSHANG_SERVICE}/{YUSHANG_SLOT}\0")
        .encode_utf16()
        .collect()
}

#[cfg(windows)]
pub fn yushang_read() -> Result<Option<Vec<u8>>, &'static str> {
    use windows_sys::Win32::{Foundation::ERROR_NOT_FOUND, Security::Credentials::*};
    let yushang_target = yushang_target();
    let mut yushang_record: *mut CREDENTIALW = std::ptr::null_mut();
    // SAFETY: The target is nul-terminated; CredReadW owns the returned allocation until CredFree.
    unsafe {
        if CredReadW(
            yushang_target.as_ptr(),
            CRED_TYPE_GENERIC,
            0,
            &mut yushang_record,
        ) == 0
        {
            return if std::io::Error::last_os_error().raw_os_error() == Some(ERROR_NOT_FOUND as i32)
            {
                Ok(None)
            } else {
                Err(YUSHANG_VAULT_ERROR)
            };
        }
        let yushang_blob = &*yushang_record;
        let yushang_data = if yushang_blob.CredentialBlobSize == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(
                yushang_blob.CredentialBlob,
                yushang_blob.CredentialBlobSize as usize,
            )
            .to_vec()
        };
        CredFree(yushang_record.cast());
        Ok(Some(yushang_data))
    }
}

#[cfg(windows)]
pub fn yushang_write(yushang_data: &[u8]) -> Result<(), &'static str> {
    use windows_sys::Win32::{Foundation::ERROR_NOT_FOUND, Security::Credentials::*};
    let mut yushang_target = yushang_target();
    // SAFETY: All pointers passed to the Win32 APIs remain valid until the call returns.
    unsafe {
        if yushang_data.is_empty() {
            return if CredDeleteW(yushang_target.as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                || std::io::Error::last_os_error().raw_os_error() == Some(ERROR_NOT_FOUND as i32)
            {
                Ok(())
            } else {
                Err(YUSHANG_VAULT_ERROR)
            };
        }
        let mut yushang_record: CREDENTIALW = std::mem::zeroed();
        yushang_record.Type = CRED_TYPE_GENERIC;
        yushang_record.TargetName = yushang_target.as_mut_ptr();
        yushang_record.CredentialBlobSize = yushang_data.len() as u32;
        yushang_record.CredentialBlob = yushang_data.as_ptr() as *mut u8;
        yushang_record.Persist = CRED_PERSIST_LOCAL_MACHINE;
        if CredWriteW(&yushang_record, 0) == 0 {
            Err(YUSHANG_VAULT_ERROR)
        } else {
            Ok(())
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn yushang_read() -> Result<Option<Vec<u8>>, &'static str> {
    Ok(None)
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn yushang_write(yushang_data: &[u8]) -> Result<(), &'static str> {
    if yushang_data.is_empty() {
        Ok(())
    } else {
        Err(YUSHANG_VAULT_ERROR)
    }
}

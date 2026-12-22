//! The paired collector grants permission; the pinned release key authenticates the package.
//! Neither a renderer-supplied URL nor the collector credential enters the download request.

use crate::yushang_network::{yushang_headers, YushangRoute};
use crate::yushang_settings::{
    yushang_current, yushang_current_primary, yushang_private_collector, yushang_secret_transport, yushang_url,
    yushang_while_primary, YushangSettings,
};
use reqwest::header::{HeaderMap, ACCEPT, ACCEPT_ENCODING, CACHE_CONTROL};
use reqwest::{StatusCode, Url};
use ring::{digest, rand, signature};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

const YUSHANG_RELEASE_KEY: &str = include_str!("../../collector/yushang_release_key.txt");
const YUSHANG_VERSION_PATH: &str = "/v1/system/version";
const YUSHANG_RSA_BYTES: usize = 384;
const YUSHANG_MAX_RECEIPT: usize = 128 * 1024;
const YUSHANG_MAX_PAYLOAD: usize = 24 * 1024;
const YUSHANG_MAX_NOTES: usize = 8 * 1024;
const YUSHANG_MAX_PACKAGE: u64 = 1024 * 1024 * 1024;
const YUSHANG_CHANGED: &str = "采集端配对或更新放行已改变，请重新检查并确认";
const YUSHANG_STAGE_ERROR: &str = "无法创建或验证安装包暂存文件";

// Serializes checks and installs; a matching confirmation consumes the previous offer.
// The remembered pair only contains the base and a fingerprint, never the API key.
static YUSHANG_CONFIRMED_OFFER: tokio::sync::Mutex<Option<YushangBinding>> =
    tokio::sync::Mutex::const_new(None);

#[derive(PartialEq, Eq)]
struct YushangPair {
    yushang_base: String,
    yushang_key_digest: [u8; 32],
}

struct YushangCollector {
    yushang_pair: YushangPair,
    yushang_endpoint: Url,
    yushang_headers: HeaderMap,
}

struct YushangBinding {
    yushang_pair: YushangPair,
    yushang_release: String,
    yushang_manifest_digest: [u8; 32],
    yushang_primary_revision: u64,
}

#[derive(Clone, Copy)]
struct YushangPlatform {
    yushang_target: &'static str,
    yushang_suffix: &'static str,
}

const YUSHANG_MAC: YushangPlatform = YushangPlatform {
    yushang_target: "darwin-aarch64",
    yushang_suffix: ".pkg",
};
const YUSHANG_WIN: YushangPlatform = YushangPlatform {
    yushang_target: "windows-x86_64",
    yushang_suffix: ".msi",
};

fn yushang_platform() -> Option<YushangPlatform> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some(YUSHANG_MAC)
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some(YushangPlatform {
            yushang_target: "darwin-x86_64",
            ..YUSHANG_MAC
        })
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some(YUSHANG_WIN)
    } else {
        None
    }
}

struct YushangPackage {
    yushang_url: Url,
    yushang_bytes: u64,
    yushang_sha256: Vec<u8>,
}

struct YushangOffer {
    yushang_release: String,
    yushang_version: String,
    yushang_notes: String,
    yushang_package: YushangPackage,
    yushang_manifest_digest: [u8; 32],
}

struct YushangCheck {
    yushang_status: &'static str,
    yushang_collector: Option<String>,
    yushang_offer: Option<YushangOffer>,
}

impl YushangCheck {
    fn yushang_empty(yushang_status: &'static str, yushang_collector: Option<&str>) -> Self {
        Self {
            yushang_status,
            yushang_collector: yushang_collector.map(str::to_owned),
            yushang_offer: None,
        }
    }

    fn yushang_result(&self, yushang_current: &str, yushang_status: &str) -> Value {
        let yushang_offer = self.yushang_offer.as_ref();
        json!({
            "status": yushang_status,
            "current": yushang_current,
            "collector": self.yushang_collector.as_deref(),
            "release": yushang_offer.map(|yushang_offer| yushang_offer.yushang_release.as_str()),
            "version": yushang_offer.map(|yushang_offer| yushang_offer.yushang_version.as_str()),
            "notes": yushang_offer.map(|yushang_offer| yushang_offer.yushang_notes.as_str()),
            "bytes": yushang_offer.map(|yushang_offer| yushang_offer.yushang_package.yushang_bytes),
        })
    }
}

impl YushangBinding {
    fn yushang_matches(&self, yushang_pair: &YushangPair, yushang_check: &YushangCheck) -> bool {
        &self.yushang_pair == yushang_pair
            && yushang_check.yushang_status == "available"
            && yushang_check
                .yushang_offer
                .as_ref()
                .is_some_and(|yushang_offer| {
                    self.yushang_release == yushang_offer.yushang_release
                        && self.yushang_manifest_digest == yushang_offer.yushang_manifest_digest
                })
    }
}

fn yushang_digest(yushang_bytes: &[u8]) -> [u8; 32] {
    let mut yushang_hash = [0u8; 32];
    yushang_hash.copy_from_slice(digest::digest(&digest::SHA256, yushang_bytes).as_ref());
    yushang_hash
}

pub(crate) fn yushang_hex(yushang_text: &str, yushang_size: usize) -> Option<Vec<u8>> {
    if yushang_text.len() != yushang_size * 2 {
        return None;
    }
    fn yushang_nibble(yushang_byte: u8) -> Option<u8> {
        match yushang_byte {
            b'0'..=b'9' => Some(yushang_byte - b'0'),
            b'a'..=b'f' => Some(yushang_byte - b'a' + 10),
            _ => None,
        }
    }
    yushang_text
        .as_bytes()
        .chunks_exact(2)
        .map(|yushang_pair| {
            Some((yushang_nibble(yushang_pair[0])? << 4) | yushang_nibble(yushang_pair[1])?)
        })
        .collect()
}

fn yushang_public_key(yushang_key: &str) -> Result<Option<Vec<u8>>, &'static str> {
    let yushang_key = yushang_key.trim();
    if yushang_key.is_empty() {
        return Ok(None);
    }
    let yushang_modulus = yushang_hex(yushang_key, YUSHANG_RSA_BYTES)
        .filter(|yushang_bytes| {
            yushang_bytes[0] & 0x80 != 0 && yushang_bytes[YUSHANG_RSA_BYTES - 1] & 1 != 0
        })
        .ok_or("桌面更新公钥格式无效")?;
    Ok(Some(yushang_modulus))
}

fn yushang_verify(
    yushang_modulus: &[u8],
    yushang_payload: &str,
    yushang_sig: &str,
) -> Result<(), &'static str> {
    let yushang_sig = yushang_hex(yushang_sig, YUSHANG_RSA_BYTES).ok_or("桌面更新签名格式无效")?;
    signature::RsaPublicKeyComponents {
        n: yushang_modulus,
        e: &[0x01u8, 0x00, 0x01][..],
    }
    .verify(
        &signature::RSA_PKCS1_2048_8192_SHA256,
        yushang_payload.as_bytes(),
        &yushang_sig,
    )
    .map_err(|_| "桌面更新签名校验失败")
}

// The stable release channel uses canonical X.Y.Z versions, compared numerically.
fn yushang_version(yushang_value: &str) -> Option<[u32; 3]> {
    let mut yushang_parts = yushang_value.split('.');
    let mut yushang_version = [0; 3];
    for yushang_number in &mut yushang_version {
        let yushang_part = yushang_parts.next()?;
        if yushang_part.is_empty()
            || yushang_part.len() > 9
            || (yushang_part.len() > 1 && yushang_part.starts_with('0'))
            || !yushang_part
                .bytes()
                .all(|yushang_byte| yushang_byte.is_ascii_digit())
        {
            return None;
        }
        *yushang_number = yushang_part.parse().ok()?;
    }
    yushang_parts.next().is_none().then_some(yushang_version)
}

fn yushang_package_url(yushang_raw: &str, yushang_platform: YushangPlatform) -> Option<Url> {
    if yushang_raw.len() > 1024 {
        return None;
    }
    let yushang_url = Url::parse(yushang_raw).ok()?;
    if crate::yushang_providers::yushang_market_address(&yushang_url)
        || yushang_url.as_str() != yushang_raw
        || yushang_url.scheme() != "https"
        || yushang_url.port().is_some()
        || !yushang_url.username().is_empty()
        || yushang_url.password().is_some()
        || yushang_url.query().is_some()
        || yushang_url.fragment().is_some()
    {
        return None;
    }
    let yushang_segments: Vec<_> = yushang_url.path_segments()?.collect();
    if !yushang_segments.iter().all(|yushang_segment| {
        !yushang_segment.is_empty()
            && *yushang_segment != "."
            && *yushang_segment != ".."
            && yushang_segment.bytes().all(|yushang_byte| {
                yushang_byte.is_ascii_alphanumeric() || matches!(yushang_byte, b'.' | b'_' | b'-')
            })
    }) || !yushang_segments
        .last()?
        .strip_suffix(yushang_platform.yushang_suffix)
        .is_some_and(|yushang_stem| {
            yushang_stem
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
        })
    {
        return None;
    }
    let yushang_allowed = match (yushang_url.host_str()?, yushang_segments.as_slice()) {
        ("antione.cc", ["updates", _, ..]) => true,
        ("github.com", [_, _, "releases", "download", _, _]) => true,
        _ => false,
    };
    yushang_allowed.then_some(yushang_url)
}

// serde_json::Value retains the last duplicate key. Both the native client
// and collector reject ambiguity, including escaped spellings of the same key.
pub(crate) fn yushang_parse_json(yushang_raw: &[u8]) -> Option<Value> {
    let yushang_parsed = serde_json::from_slice(yushang_raw).ok()?;
    let mut yushang_stack = Vec::new();
    let mut yushang_index = 0;
    while let Some(&yushang_byte) = yushang_raw.get(yushang_index) {
        match yushang_byte {
            b'{' => yushang_stack.push(Some(HashSet::new())),
            b'[' => yushang_stack.push(None),
            b'}' | b']' => {
                yushang_stack.pop();
            }
            b'"' => {
                let yushang_start = yushang_index;
                yushang_index += 1;
                loop {
                    match *yushang_raw.get(yushang_index)? {
                        b'"' => break,
                        b'\\' => yushang_index += 2,
                        _ => yushang_index += 1,
                    }
                }
                if let Some(Some(yushang_keys)) = yushang_stack.last_mut() {
                    if yushang_raw[yushang_index + 1..]
                        .iter()
                        .find(|yushang_byte| !yushang_byte.is_ascii_whitespace())
                        == Some(&b':')
                    {
                        let yushang_key = serde_json::from_slice::<String>(
                            &yushang_raw[yushang_start..=yushang_index],
                        )
                        .ok()?;
                        if !yushang_keys.insert(yushang_key) {
                            return None;
                        }
                    }
                }
            }
            _ => (),
        }
        yushang_index += 1;
    }
    Some(yushang_parsed)
}

fn yushang_evaluate(
    yushang_response: &Value,
    yushang_current: &str,
    yushang_platform: YushangPlatform,
    yushang_modulus: &[u8],
) -> Result<YushangCheck, &'static str> {
    let yushang_collector = yushang_response["collector"]
        .as_str()
        .ok_or("采集端版本回执无效")?;
    let yushang_collector_version = yushang_version(yushang_collector).ok_or("采集端版本号无效")?;
    let yushang_api = yushang_response["api"]
        .as_u64()
        .filter(|&yushang_api| (1..=65535).contains(&yushang_api))
        .ok_or("采集端 API 版本无效")?;
    let yushang_ready = yushang_response["ready"]
        .as_bool()
        .ok_or("采集端就绪标志无效")?;
    let yushang_empty =
        |yushang_status| YushangCheck::yushang_empty(yushang_status, Some(yushang_collector));
    let yushang_envelope = yushang_response
        .get("desktop")
        .ok_or("采集端更新回执缺少清单")?;
    if yushang_envelope.is_null() {
        return Ok(yushang_empty("none"));
    }
    let yushang_payload = yushang_envelope["payload"]
        .as_str()
        .filter(|yushang_payload| (1..=YUSHANG_MAX_PAYLOAD).contains(&yushang_payload.len()))
        .ok_or("桌面更新缺少有效的签名原文")?;
    let yushang_sig = yushang_envelope["signature"]
        .as_str()
        .ok_or("桌面更新缺少签名")?;
    yushang_verify(yushang_modulus, yushang_payload, yushang_sig)?;
    let yushang_manifest =
        yushang_parse_json(yushang_payload.as_bytes()).ok_or("桌面更新清单不是有效 JSON")?;
    if yushang_manifest["schema"].as_str() != Some("antitone.release/v1") {
        return Err("桌面更新清单格式不受支持");
    }
    let yushang_release = yushang_manifest["release"]
        .as_str()
        .filter(|yushang_value| yushang_version(yushang_value).is_some())
        .ok_or("桌面发布编号无效")?;
    let yushang_expected = &yushang_manifest["collector"];
    let yushang_desktop = &yushang_manifest["desktop"];
    let yushang_target = yushang_desktop["version"]
        .as_str()
        .ok_or("桌面更新版本号缺失")?;
    let yushang_target_version = yushang_version(yushang_target).ok_or("桌面更新版本号无效")?;
    let yushang_current_version =
        yushang_version(yushang_current).ok_or("当前桌面不在稳定更新通道")?;
    if yushang_target_version <= yushang_current_version {
        return Ok(yushang_empty("none"));
    }
    let yushang_min = yushang_desktop["min_collector"]
        .as_str()
        .and_then(yushang_version)
        .ok_or("最低采集端版本号无效")?;
    if !yushang_ready
        || yushang_expected["version"].as_str() != Some(yushang_collector)
        || yushang_expected["api"].as_u64() != Some(yushang_api)
        || yushang_desktop["api"].as_u64() != Some(yushang_api)
        || yushang_collector_version < yushang_min
    {
        return Ok(yushang_empty("incompatible"));
    }
    let yushang_notes = yushang_desktop["notes"]
        .as_str()
        .filter(|yushang_notes| {
            yushang_notes.len() <= YUSHANG_MAX_NOTES && !yushang_notes.contains('\0')
        })
        .ok_or("桌面更新说明无效")?;
    let yushang_packages = yushang_desktop["packages"]
        .as_object()
        .ok_or("桌面更新安装包清单无效")?;
    let Some(yushang_package) = yushang_packages.get(yushang_platform.yushang_target) else {
        return Ok(yushang_empty("unsupported"));
    };
    let yushang_url = yushang_package["url"]
        .as_str()
        .and_then(|yushang_value| yushang_package_url(yushang_value, yushang_platform))
        .ok_or("桌面安装包地址不在允许范围内")?;
    let yushang_bytes = yushang_package["bytes"]
        .as_u64()
        .filter(|&yushang_bytes| (1..=YUSHANG_MAX_PACKAGE).contains(&yushang_bytes))
        .ok_or("桌面安装包长度无效")?;
    let yushang_sha256 = yushang_package["sha256"]
        .as_str()
        .and_then(|yushang_value| yushang_hex(yushang_value, 32))
        .ok_or("桌面安装包 SHA256 格式无效")?;
    Ok(YushangCheck {
        yushang_status: "available",
        yushang_collector: Some(yushang_collector.to_owned()),
        yushang_offer: Some(YushangOffer {
            yushang_release: yushang_release.to_owned(),
            yushang_version: yushang_target.to_owned(),
            yushang_notes: yushang_notes.to_owned(),
            yushang_package: YushangPackage {
                yushang_url,
                yushang_bytes,
                yushang_sha256,
            },
            yushang_manifest_digest: yushang_digest(yushang_payload.as_bytes()),
        }),
    })
}

fn yushang_collector(
    yushang_app: &tauri::AppHandle,
) -> Result<Option<YushangCollector>, &'static str> {
    yushang_collector_from_settings(&yushang_current(yushang_app)?)
}

fn yushang_collector_from_settings(yushang_settings: &YushangSettings) -> Result<Option<YushangCollector>, &'static str> {
    if yushang_settings.yushang_market_selected() { return Ok(None); }
    let yushang_base = yushang_settings.yushang_get("newshub", "base_url");
    let Some(yushang_key) = yushang_settings.yushang_key("newshub") else {
        return Ok(None);
    };
    let yushang_endpoint = yushang_url(&format!(
        "{}{YUSHANG_VERSION_PATH}",
        yushang_base.trim_end_matches('/')
    ))?;
    if crate::yushang_providers::yushang_market_address(&yushang_endpoint)
        || !matches!(yushang_endpoint.scheme(), "https" | "http")
        || yushang_endpoint.query().is_some()
        || !(yushang_secret_transport(&yushang_endpoint)
            || yushang_private_collector(&yushang_endpoint, yushang_key))
    {
        return Err("请使用已保存的 HTTPS、本机或可信内网采集端配对");
    }
    Ok(Some(YushangCollector {
        yushang_pair: YushangPair {
            yushang_base: yushang_base.to_owned(),
            yushang_key_digest: yushang_digest(yushang_key.as_bytes()),
        },
        yushang_endpoint,
        yushang_headers: yushang_headers(yushang_settings, &YushangRoute::Collector, &[])?,
    }))
}

async fn yushang_probe(
    yushang_collector: &YushangCollector,
    yushang_current: &str,
    yushang_platform: YushangPlatform,
    yushang_modulus: &[u8],
) -> Result<YushangCheck, &'static str> {
    let mut yushang_response = crate::yushang_client(false, true)?
        .get(yushang_collector.yushang_endpoint.clone())
        .headers(yushang_collector.yushang_headers.clone())
        .header(ACCEPT, "application/json")
        .header(CACHE_CONTROL, "no-cache, no-store")
        .send()
        .await
        .map_err(|_| "无法访问已配对采集端的版本接口")?;
    match yushang_response.status() {
        StatusCode::OK => (),
        StatusCode::NOT_FOUND | StatusCode::NOT_IMPLEMENTED => {
            return Ok(YushangCheck::yushang_empty("unsupported", None))
        }
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Ok(YushangCheck::yushang_empty("unconfigured", None))
        }
        _ => return Err("采集端版本接口未返回有效响应"),
    }
    if yushang_response
        .content_length()
        .is_some_and(|yushang_len| yushang_len > YUSHANG_MAX_RECEIPT as u64)
    {
        return Err("采集端更新回执过大");
    }
    let mut yushang_body = Vec::new();
    while let Some(yushang_chunk) = yushang_response
        .chunk()
        .await
        .map_err(|_| "采集端更新回执读取失败")?
    {
        if yushang_chunk.len() > YUSHANG_MAX_RECEIPT - yushang_body.len() {
            return Err("采集端更新回执过大");
        }
        yushang_body.extend_from_slice(&yushang_chunk);
    }
    let yushang_json = yushang_parse_json(&yushang_body).ok_or("采集端版本回执不是有效 JSON")?;
    yushang_evaluate(
        &yushang_json,
        yushang_current,
        yushang_platform,
        yushang_modulus,
    )
}

struct YushangIntegrity {
    yushang_hash: digest::Context,
    yushang_size: u64,
}

impl YushangIntegrity {
    fn yushang_new() -> Self {
        Self {
            yushang_hash: digest::Context::new(&digest::SHA256),
            yushang_size: 0,
        }
    }

    fn yushang_add(&mut self, yushang_data: &[u8], yushang_bytes: u64) -> Result<(), &'static str> {
        self.yushang_size = self
            .yushang_size
            .checked_add(yushang_data.len() as u64)
            .filter(|&yushang_size| yushang_size <= yushang_bytes)
            .ok_or("安装包长度超过已签名长度")?;
        self.yushang_hash.update(yushang_data);
        Ok(())
    }

    fn yushang_finish(self, yushang_package: &YushangPackage) -> Result<(), &'static str> {
        if self.yushang_size != yushang_package.yushang_bytes {
            return Err("安装包长度与清单不一致");
        }
        if self.yushang_hash.finish().as_ref() != yushang_package.yushang_sha256.as_slice() {
            return Err("安装包 SHA256 与清单不一致");
        }
        Ok(())
    }
}

struct YushangStage {
    yushang_dir: PathBuf,
    yushang_path: PathBuf,
    #[cfg(unix)]
    yushang_identity: (u64, u64),
    yushang_keep: bool,
}

#[cfg(unix)]
fn yushang_file_identity(yushang_meta: &Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (yushang_meta.dev(), yushang_meta.ino())
}

fn yushang_plain(yushang_metadata: &Metadata) -> bool {
    if yushang_metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const YUSHANG_REPARSE_POINT: u32 = 0x400;
        if yushang_metadata.file_attributes() & YUSHANG_REPARSE_POINT != 0 {
            return false;
        }
    }
    true
}

fn yushang_stable_dir(yushang_path: &Path) -> bool {
    fs::symlink_metadata(yushang_path)
        .is_ok_and(|yushang_meta| yushang_meta.is_dir() && yushang_plain(&yushang_meta))
        && yushang_path
            .canonicalize()
            .is_ok_and(|yushang_canonical| yushang_canonical == yushang_path)
}

impl YushangStage {
    fn yushang_create(
        yushang_root: &Path,
        yushang_platform: YushangPlatform,
    ) -> Result<(Self, File), &'static str> {
        let yushang_root = yushang_root
            .canonicalize()
            .map_err(|_| YUSHANG_STAGE_ERROR)?;
        if !yushang_stable_dir(&yushang_root) {
            return Err(YUSHANG_STAGE_ERROR);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let yushang_mode = fs::metadata(&yushang_root)
                .map_err(|_| YUSHANG_STAGE_ERROR)?
                .mode();
            // Shared temp roots such as /tmp must be sticky; otherwise a peer
            // can swap the private directory irrespective of its 0700 mode.
            if yushang_mode & 0o022 != 0 && yushang_mode & 0o1000 == 0 {
                return Err(YUSHANG_STAGE_ERROR);
            }
        }
        #[cfg(windows)]
        yushang_windows_path(&yushang_root)?;
        let mut yushang_nonce = [0u8; 16];
        rand::SecureRandom::fill(&rand::SystemRandom::new(), &mut yushang_nonce)
            .map_err(|_| YUSHANG_STAGE_ERROR)?;
        let mut yushang_name = String::from("antitone-update-");
        for yushang_byte in yushang_nonce {
            use std::fmt::Write as _;
            write!(&mut yushang_name, "{yushang_byte:02x}").map_err(|_| YUSHANG_STAGE_ERROR)?;
        }
        let yushang_dir = yushang_root.join(yushang_name);
        let mut yushang_builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            yushang_builder.mode(0o700);
        }
        yushang_builder
            .create(&yushang_dir)
            .map_err(|_| YUSHANG_STAGE_ERROR)?;
        if !yushang_stable_dir(&yushang_dir) {
            let _ = fs::remove_dir(&yushang_dir);
            return Err(YUSHANG_STAGE_ERROR);
        }
        let yushang_path = yushang_dir.join(format!(
            "Antitone-Update{}",
            yushang_platform.yushang_suffix
        ));
        let mut yushang_options = OpenOptions::new();
        yushang_options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            yushang_options.mode(0o600);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            yushang_options.share_mode(0);
        }
        let yushang_file = yushang_options.open(&yushang_path).map_err(|_| {
            let _ = fs::remove_dir(&yushang_dir);
            YUSHANG_STAGE_ERROR
        })?;
        #[cfg(unix)]
        let yushang_identity = yushang_file
            .metadata()
            .map(|yushang_meta| yushang_file_identity(&yushang_meta))
            .map_err(|_| {
                let _ = fs::remove_file(&yushang_path);
                let _ = fs::remove_dir(&yushang_dir);
                YUSHANG_STAGE_ERROR
            })?;
        Ok((
            Self {
                yushang_dir,
                yushang_path,
                #[cfg(unix)]
                yushang_identity,
                yushang_keep: false,
            },
            yushang_file,
        ))
    }

    fn yushang_valid_file(&self, yushang_meta: &Metadata) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if yushang_file_identity(yushang_meta) != self.yushang_identity
                || yushang_meta.nlink() != 1
            {
                return false;
            }
        }
        yushang_meta.is_file() && yushang_plain(yushang_meta)
    }

    fn yushang_open_verified(
        &self,
        yushang_package: &YushangPackage,
    ) -> Result<File, &'static str> {
        self.yushang_validate_path()?;
        let mut yushang_options = OpenOptions::new();
        yushang_options.read(true);
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            // Darwin O_NOFOLLOW | O_NONBLOCK: never follow a final symlink or
            // block opening a replaced FIFO. Verify the open file's identity below.
            const YUSHANG_OPEN_PRIVATE: i32 = 0x0100 | 0x0004;
            yushang_options.custom_flags(YUSHANG_OPEN_PRIVATE);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Permit installer reads, but deny write/delete while verifying and handing off.
            const YUSHANG_SHARE_READ: u32 = 1;
            const YUSHANG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
            yushang_options
                .share_mode(YUSHANG_SHARE_READ)
                .custom_flags(YUSHANG_OPEN_REPARSE_POINT);
        }
        let mut yushang_file = yushang_options
            .open(&self.yushang_path)
            .map_err(|_| YUSHANG_STAGE_ERROR)?;
        let yushang_meta = yushang_file.metadata().map_err(|_| YUSHANG_STAGE_ERROR)?;
        if !self.yushang_valid_file(&yushang_meta)
            || yushang_meta.len() != yushang_package.yushang_bytes
        {
            return Err(YUSHANG_STAGE_ERROR);
        }
        let mut yushang_integrity = YushangIntegrity::yushang_new();
        let mut yushang_buffer = [0u8; 64 * 1024];
        loop {
            let yushang_len = yushang_file
                .read(&mut yushang_buffer)
                .map_err(|_| YUSHANG_STAGE_ERROR)?;
            if yushang_len == 0 {
                break;
            }
            yushang_integrity.yushang_add(
                &yushang_buffer[..yushang_len],
                yushang_package.yushang_bytes,
            )?;
        }
        yushang_integrity.yushang_finish(yushang_package)?;
        self.yushang_validate_path()?;
        Ok(yushang_file)
    }

    fn yushang_validate_path(&self) -> Result<(), &'static str> {
        let yushang_meta =
            fs::symlink_metadata(&self.yushang_path).map_err(|_| YUSHANG_STAGE_ERROR)?;
        if !yushang_stable_dir(&self.yushang_dir)
            || !self.yushang_valid_file(&yushang_meta)
            || self
                .yushang_path
                .canonicalize()
                .map_err(|_| YUSHANG_STAGE_ERROR)?
                != self.yushang_path
        {
            return Err(YUSHANG_STAGE_ERROR);
        }
        Ok(())
    }
}

impl Drop for YushangStage {
    fn drop(&mut self) {
        if !self.yushang_keep && yushang_stable_dir(&self.yushang_dir) {
            if self.yushang_validate_path().is_ok() {
                let _ = fs::remove_file(&self.yushang_path);
            }
            let _ = fs::remove_dir(&self.yushang_dir);
        }
    }
}

async fn yushang_download(
    yushang_stage: &YushangStage,
    mut yushang_file: File,
    yushang_package: &YushangPackage,
) -> Result<(), &'static str> {
    // This client has no proxy or redirects, public DNS results only and no saved credentials.
    let mut yushang_response = crate::yushang_client(false, false)?
        .get(yushang_package.yushang_url.clone())
        .header(ACCEPT_ENCODING, "identity")
        .timeout(Duration::from_secs(15 * 60))
        .send()
        .await
        .map_err(|_| "无法下载桌面安装包")?;
    if yushang_response.status() != StatusCode::OK {
        return Err("安装包须由允许的地址直接返回 HTTP 200（不跟随重定向）");
    }
    if yushang_response
        .content_length()
        .is_some_and(|yushang_len| yushang_len != yushang_package.yushang_bytes)
    {
        return Err("安装包响应长度与清单不一致");
    }
    let mut yushang_integrity = YushangIntegrity::yushang_new();
    while let Some(yushang_chunk) = yushang_response
        .chunk()
        .await
        .map_err(|_| "安装包下载中断")?
    {
        yushang_integrity.yushang_add(&yushang_chunk, yushang_package.yushang_bytes)?;
        yushang_file
            .write_all(&yushang_chunk)
            .map_err(|_| YUSHANG_STAGE_ERROR)?;
    }
    yushang_integrity.yushang_finish(yushang_package)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        yushang_file
            .set_permissions(fs::Permissions::from_mode(0o400))
            .map_err(|_| YUSHANG_STAGE_ERROR)?;
    }
    yushang_file.sync_all().map_err(|_| YUSHANG_STAGE_ERROR)?;
    drop(yushang_file);
    yushang_stage.yushang_validate_path()
}

#[cfg(windows)]
fn yushang_windows_path(yushang_path: &Path) -> Result<PathBuf, &'static str> {
    use std::path::{Component, Prefix};
    let mut yushang_components = yushang_path.components();
    let Some(Component::Prefix(yushang_prefix)) = yushang_components.next() else {
        return Err(YUSHANG_STAGE_ERROR);
    };
    let (Prefix::Disk(yushang_drive) | Prefix::VerbatimDisk(yushang_drive)) = yushang_prefix.kind()
    else {
        return Err(YUSHANG_STAGE_ERROR);
    };
    if yushang_components.next() != Some(Component::RootDir) {
        return Err(YUSHANG_STAGE_ERROR);
    }
    let mut yushang_native = PathBuf::from(format!("{}:\\", char::from(yushang_drive)));
    for yushang_component in yushang_components {
        let Component::Normal(yushang_name) = yushang_component else {
            return Err(YUSHANG_STAGE_ERROR);
        };
        yushang_native.push(yushang_name);
    }
    Ok(yushang_native)
}

#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
fn yushang_msiexec() -> Result<PathBuf, &'static str> {
    use std::os::windows::ffi::OsStringExt;
    #[link(name = "kernel32")]
    extern "system" {
        #[link_name = "GetSystemDirectoryW"]
        fn yushang_get_system_directory(yushang_buffer: *mut u16, yushang_length: u32) -> u32;
    }
    let mut yushang_buffer = [0u16; 1024];
    // SAFETY: the buffer is writable for the specified number of UTF-16 units.
    let yushang_len = unsafe {
        yushang_get_system_directory(yushang_buffer.as_mut_ptr(), yushang_buffer.len() as u32)
    } as usize;
    if yushang_len == 0 || yushang_len >= yushang_buffer.len() {
        return Err("Windows 安装程序目录不可用");
    }
    let yushang_system = PathBuf::from(std::ffi::OsString::from_wide(
        &yushang_buffer[..yushang_len],
    ));
    Ok(yushang_windows_path(&yushang_system)?.join("msiexec.exe"))
}

fn yushang_launch(yushang_path: &Path) -> Result<(), &'static str> {
    #[cfg(target_os = "macos")]
    return std::process::Command::new("/usr/bin/open")
        .args(["-a", "/System/Library/CoreServices/Installer.app"])
        .arg(yushang_path)
        .output()
        .map_err(|_| "无法打开 macOS 安装程序")
        .and_then(|yushang_output| {
            yushang_output
                .status
                .success()
                .then_some(())
                .ok_or("无法打开 macOS 安装程序")
        });
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        let yushang_exe = yushang_msiexec()?;
        let yushang_system = yushang_exe.parent().ok_or("Windows 安装程序目录不可用")?;
        return std::process::Command::new(&yushang_exe)
            .current_dir(yushang_system)
            .arg("/i")
            .arg(yushang_windows_path(yushang_path)?)
            .args(["/qf", "/norestart"])
            .spawn()
            .map(|_| ())
            .map_err(|_| "无法打开 Windows 安装程序");
    }
    #[cfg(not(any(
        target_os = "macos",
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    {
        let _ = yushang_path;
        Err("当前平台不支持桌面安装")
    }
}

#[tauri::command]
pub async fn yushang_desktop_update(
    yushang_app: tauri::AppHandle,
    action: String,
    release: Option<String>,
) -> Result<Value, String> {
    let yushang_install = match (action.as_str(), release.as_deref()) {
        ("check", None) => false,
        ("install", Some(yushang_release)) if yushang_version(yushang_release).is_some() => true,
        _ => return Err("只支持检查更新或确认精确的发布编号".into()),
    };
    let mut yushang_cached = YUSHANG_CONFIRMED_OFFER
        .try_lock()
        .map_err(|_| "已有桌面更新操作正在进行")?;
    if !yushang_install {
        *yushang_cached = None;
    }
    let yushang_current = yushang_app.package_info().version.to_string();
    let yushang_empty = |yushang_status| {
        YushangCheck::yushang_empty(yushang_status, None)
            .yushang_result(&yushang_current, yushang_status)
    };
    let (yushang_settings, mut yushang_revision) = yushang_current_primary(&yushang_app)?;
    let yushang_revision_id = *yushang_revision.borrow();
    if yushang_settings.yushang_market_selected() {
        *yushang_cached = None;
        return if yushang_install {
            Err("市场服务不提供桌面软件更新，请先切回自建主服务".into())
        } else {
            Ok(yushang_empty("unsupported"))
        };
    }
    let Some(yushang_platform) = yushang_platform() else {
        return if yushang_install {
            Err("当前平台不支持桌面安装".into())
        } else {
            Ok(yushang_empty("unsupported"))
        };
    };
    let Some(yushang_modulus) = yushang_public_key(YUSHANG_RELEASE_KEY)? else {
        return if yushang_install {
            Err("桌面更新通道未配置".into())
        } else {
            Ok(yushang_empty("unconfigured"))
        };
    };
    let Some(yushang_collector) = yushang_collector_from_settings(&yushang_settings)? else {
        return if yushang_install {
            Err(YUSHANG_CHANGED.into())
        } else {
            Ok(yushang_empty("unconfigured"))
        };
    };
    if !yushang_install {
        let yushang_check = yushang_while_primary(&mut yushang_revision, yushang_probe(
            &yushang_collector,
            &yushang_current,
            yushang_platform,
            &yushang_modulus,
        )).await??;
        if let Some(yushang_offer) = &yushang_check.yushang_offer {
            let yushang_latest = self::yushang_collector(&yushang_app)?.ok_or(YUSHANG_CHANGED)?;
            if yushang_latest.yushang_pair != yushang_collector.yushang_pair {
                return Err(YUSHANG_CHANGED.into());
            }
            *yushang_cached = Some(YushangBinding {
                yushang_pair: yushang_collector.yushang_pair,
                yushang_release: yushang_offer.yushang_release.clone(),
                yushang_manifest_digest: yushang_offer.yushang_manifest_digest,
                yushang_primary_revision: yushang_revision_id,
            });
        }
        return Ok(yushang_check.yushang_result(&yushang_current, yushang_check.yushang_status));
    }
    if !yushang_cached.as_ref().is_some_and(|yushang_pending| {
        Some(yushang_pending.yushang_release.as_str()) == release.as_deref()
            && yushang_pending.yushang_pair == yushang_collector.yushang_pair
            && yushang_pending.yushang_primary_revision == yushang_revision_id
    }) {
        return Err(YUSHANG_CHANGED.into());
    }
    let yushang_binding = yushang_cached.take().ok_or(YUSHANG_CHANGED)?;
    let yushang_check = yushang_while_primary(&mut yushang_revision, yushang_probe(
        &yushang_collector,
        &yushang_current,
        yushang_platform,
        &yushang_modulus,
    )).await??;
    let yushang_latest = self::yushang_collector(&yushang_app)?.ok_or(YUSHANG_CHANGED)?;
    if !yushang_binding.yushang_matches(&yushang_latest.yushang_pair, &yushang_check) {
        return Err(YUSHANG_CHANGED.into());
    }
    let yushang_package = &yushang_check
        .yushang_offer
        .as_ref()
        .ok_or(YUSHANG_CHANGED)?
        .yushang_package;
    let (mut yushang_stage, yushang_file) =
        YushangStage::yushang_create(&std::env::temp_dir(), yushang_platform)?;
    yushang_while_primary(&mut yushang_revision, yushang_download(&yushang_stage, yushang_file, yushang_package)).await??;
    let yushang_file_guard = yushang_stage.yushang_open_verified(yushang_package)?;

    // Fresh native settings read on both sides of the last authorization request. Do not
    // send the updated credential to a different instance if the pairing changed in flight.
    let yushang_recheck_collector =
        self::yushang_collector(&yushang_app)?.ok_or(YUSHANG_CHANGED)?;
    if yushang_recheck_collector.yushang_pair != yushang_binding.yushang_pair {
        return Err(YUSHANG_CHANGED.into());
    }
    let yushang_recheck = yushang_while_primary(&mut yushang_revision, yushang_probe(
        &yushang_recheck_collector,
        &yushang_current,
        yushang_platform,
        &yushang_modulus,
    )).await??;
    let yushang_latest = self::yushang_collector(&yushang_app)?.ok_or(YUSHANG_CHANGED)?;
    if !yushang_binding.yushang_matches(&yushang_latest.yushang_pair, &yushang_recheck) {
        return Err(YUSHANG_CHANGED.into());
    }
    yushang_stage.yushang_validate_path()?;
    crate::yushang_settings::yushang_primary_commit(&yushang_revision, || yushang_launch(&yushang_stage.yushang_path))??;
    yushang_stage.yushang_keep = true; // The OS installer may read the package after spawn returns.
    drop(yushang_file_guard);
    Ok(yushang_recheck.yushang_result(&yushang_current, "opened"))
}

#[cfg(test)]
mod yushang_tests {
    use super::*;

    #[test]
    fn yushang_update_never_uses_a_previous_collector_in_market_mode() {
        let yushang_self_hosted = YushangSettings::yushang_fixture(json!({
            "newshub":{"base_url":"http://127.0.0.1:8101","api_key":"self-hosted-fixture-key"}
        }));
        assert!(yushang_collector_from_settings(&yushang_self_hosted).unwrap().is_some());
        let mut yushang_market = YushangSettings::yushang_fixture(json!({
            "newshub":{"base_url":"http://127.0.0.1:8101","api_key":"self-hosted-fixture-key"},
            "yushang_provider":{"id":"alpha","api_key":"market-fixture-key"}
        }));
        assert!(yushang_market.yushang_provider_key().is_some());
        assert!(yushang_collector_from_settings(&yushang_market).unwrap().is_none());
        yushang_market.yushang_public["yushang_provider"] = json!({"id":"unlisted"});
        assert!(yushang_collector_from_settings(&yushang_market).unwrap().is_none());
    }

    #[test]
    fn yushang_http_data_permission_does_not_open_public_plaintext_update_pairing() {
        let yushang_key = format!("att_{}", "a".repeat(64));
        for yushang_host in ["example.org", "172.32.0.2"] {
            let yushang_cfg=YushangSettings::yushang_fixture(json!({"newshub":{
                "base_url":format!("http://{yushang_host}"), "api_key":yushang_key
            }}));
            assert!(yushang_collector_from_settings(&yushang_cfg).is_err());
        }
    }

    // Offline known-answer fixture; only the test public modulus and signature
    // are embedded. The whitespace and UTF-8 characters are part of the message.
    const YUSHANG_TEST_MODULUS: &str = concat!(
        "d68bff6acaf734727d59db84e3f7b4784cde10b633ab967f8eec97d754e64dfeb91c4a169157f129bd8d4635afe1cec4",
        "c6687ec45d8233a2ef8e99b78247ff833f581d0848d8bc6c811f311264f1ed2ec6ede40146002da828360c724960ba6d",
        "6be7f641dd7c96a11a9272772c4522fc4398a7c7f46bc985e65d199b2e406a0fb8fe54b075f45ee36630873bf7db7d4c",
        "e7a43f1d5508850ba3aa4e1e0f437c8a10fbb2703c506f0660046c526bf67d9226a5fc86a6306fde1bd974574cc84428",
        "735cfaa5f3b6f1bd727f7beff60172d4f28f659d670b87ced0a79152a0a8e7562798f87841a58e0726ef61cb082ddf50",
        "7a0faee03dc8e3e5c99887f3ad83745da3b53887a5e27a5567f8aede76fefbe69becdbd8778ebe87031ca907ae480dc3",
        "9ed6b10a921dfb3b1e46a7b27114c2bff9205498f0391838c016c0e8c49f86c02fa674d1695372a7e6fe752555e9c4b1",
        "c656df809081d96a5f68666ae88aa08ab332cf0ec3cd937c7701dafdf7d2176fac1970f1f27db2f55e8503f7b45eefe5",
    );
    const YUSHANG_TEST_SIGNATURE: &str = concat!(
        "ba67dfffa3e11f9ef66e8e03c0d735530b09bb3009995d3c25e532220b0dc4da0bde059bcc81b1160bad4d340cf747cb",
        "48a526f96e11e04b428e04d84aec8814b02a12e17e85de068d2e6c1ed6c6ff35a99d4e468fe98f76ddd89495db8b3c08",
        "2767bbec2b70eaceb0d90b752629c57c89e68b3f84003a9cdc64b61a9d94a6661e0f7024fb3234463b3aa9270b237bd4",
        "50d479d282626d36596502265eb89e26c1de98f5a8382ee98756f35225086b0ed30c1844f2256d3ebcf909acc9ea0498",
        "96f30382ee0093ab8343d2daa24f156588489f14f08ac34ca302ba4cea910df5a230dd097289f29886bb7ba288edcf79",
        "9961feab34a3472860de66a2c2b54f4b568a9ffeb56beedb130c8302107ff216e8143d73bbca3cc50ef5c3c52fc67fd2",
        "bf66c5d550cce78224a0faeab92d73a93f4b5e6debff01af4e0fa30f22bb55e40b5484c8964c298e4f53ca880b0373e9",
        "14a44fa2f6839cc2c39b94dbbb95a4b434863d1d727ab9c0c19944ecc041b4e24480bf104cabe87c227a84016d305362",
    );
    const YUSHANG_TEST_PAYLOAD: &str = concat!(
        "{\n\"schema\":\"antitone.release/v1\", \"release\":\"1.2.3\",\n",
        "\"collector\":{\"version\":\"1.2.0\",\"api\":1},\n",
        "\"desktop\":{\"version\":\"1.2.3\",\"min_collector\":\"1.2.0\",\"api\":1,\"notes\":\"更新说明\",\n",
        "\"packages\":{\"darwin-aarch64\":{\"url\":\"https://antione.cc/updates/demo.pkg\",\"bytes\":3,\n",
        "\"sha256\":\"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\"}}}}\n",
    );

    fn yushang_receipt() -> Value {
        json!({"collector":"1.2.0","api":1,"ready":true,
            "desktop":{"payload":YUSHANG_TEST_PAYLOAD,"signature":YUSHANG_TEST_SIGNATURE}})
    }

    fn yushang_test_key() -> Vec<u8> {
        yushang_public_key(YUSHANG_TEST_MODULUS).unwrap().unwrap()
    }

    #[test]
    fn yushang_signatures_cover_the_exact_utf8_payload_and_strict_hex() {
        let yushang_n = yushang_test_key();
        assert!(yushang_verify(&yushang_n, YUSHANG_TEST_PAYLOAD, YUSHANG_TEST_SIGNATURE).is_ok());
        for yushang_payload in [YUSHANG_TEST_PAYLOAD.trim(), "{}"] {
            assert!(yushang_verify(&yushang_n, yushang_payload, YUSHANG_TEST_SIGNATURE).is_err());
        }
        assert!(yushang_verify(
            &yushang_n,
            YUSHANG_TEST_PAYLOAD,
            &YUSHANG_TEST_SIGNATURE.to_uppercase()
        )
        .is_err());
        let mut yushang_other = yushang_n;
        yushang_other[9] ^= 0x08;
        assert!(
            yushang_verify(&yushang_other, YUSHANG_TEST_PAYLOAD, YUSHANG_TEST_SIGNATURE).is_err()
        );
        assert!(yushang_public_key(" \n").unwrap().is_none());
        assert!(yushang_public_key(&"1".repeat(768)).is_err());
        assert!(yushang_public_key(&"a".repeat(768)).is_err());
    }

    #[test]
    fn yushang_rejects_duplicate_json_keys_without_confusing_separate_objects() {
        assert!(yushang_parse_json(br#"{"ready":true,"r\u0065ady":false}"#).is_none());
        assert!(
            yushang_parse_json(br#"{"nested":{"version":"1.2.3","version":"1.2.4"}}"#).is_none()
        );
        assert!(yushang_parse_json(
            br#"{"nested":[{"version":"1.2.3"},{"version":"1.2.4"}],"notes":"escaped \" : }"}"#
        )
        .is_some());
    }

    #[test]
    fn yushang_offer_only_follows_a_matching_ready_collector_and_an_upgrade() {
        let yushang_n = yushang_test_key();
        let yushang_response = yushang_receipt();
        let yushang_check =
            yushang_evaluate(&yushang_response, "1.2.2", YUSHANG_MAC, &yushang_n).unwrap();
        assert_eq!(
            yushang_check.yushang_result("1.2.2", yushang_check.yushang_status),
            json!({
                "status":"available","current":"1.2.2","collector":"1.2.0",
                "release":"1.2.3","version":"1.2.3","notes":"更新说明","bytes":3
            })
        );
        for (yushang_field, yushang_value) in [
            ("collector", json!("1.2.1")),
            ("api", json!(2)),
            ("ready", json!(false)),
        ] {
            let mut yushang_response = yushang_receipt();
            yushang_response[yushang_field] = yushang_value;
            assert_eq!(
                yushang_evaluate(&yushang_response, "1.2.2", YUSHANG_MAC, &yushang_n)
                    .unwrap()
                    .yushang_status,
                "incompatible"
            );
        }
        for yushang_installed in ["1.2.3", "1.2.10", "2.0.0"] {
            assert_eq!(
                yushang_evaluate(
                    &yushang_response,
                    yushang_installed,
                    YUSHANG_MAC,
                    &yushang_n
                )
                .unwrap()
                .yushang_status,
                "none"
            );
        }
        assert_eq!(
            yushang_evaluate(&yushang_response, "1.2.2", YUSHANG_WIN, &yushang_n)
                .unwrap()
                .yushang_status,
            "unsupported"
        );
        let mut yushang_no_release = yushang_response;
        yushang_no_release["desktop"] = Value::Null;
        assert_eq!(
            yushang_evaluate(&yushang_no_release, "1.2.2", YUSHANG_MAC, &yushang_n)
                .unwrap()
                .yushang_status,
            "none"
        );
        yushang_no_release
            .as_object_mut()
            .unwrap()
            .remove("desktop");
        assert!(yushang_evaluate(&yushang_no_release, "1.2.2", YUSHANG_MAC, &yushang_n).is_err());
    }

    #[test]
    fn yushang_package_urls_require_a_canonical_direct_package_and_platform_extension() {
        for yushang_good in [
            "https://antione.cc/updates/0.12.0/Antitone-arm64.pkg",
            "https://github.com/antitone/desktop/releases/download/v0.12.0/Antitone-x64.msi",
        ] {
            let yushang_platform = if yushang_good.ends_with(".pkg") {
                YUSHANG_MAC
            } else {
                YUSHANG_WIN
            };
            assert!(yushang_package_url(yushang_good, yushang_platform).is_some());
        }
        for yushang_bad in [
            "http://antione.cc/updates/demo.pkg",
            "https://127.0.0.1/updates/demo.pkg",
            "https://user@antione.cc/updates/demo.pkg",
            "https://@antione.cc/updates/demo.pkg",
            "https://antione.cc:443/updates/demo.pkg",
            "https://antione.cc:8443/updates/demo.pkg",
            "https://antione.cc.example/updates/demo.pkg",
            "https://antione.cc./updates/demo.pkg",
            "https://antione.cc/updates/demo.pkg?key=secret",
            "https://antione.cc/updates/demo.pkg#tag",
            "https://antione.cc/upload/../updates/demo.pkg",
            "https://antione.cc/updates/%2e%2e/demo.pkg",
            "https://antione.cc/updates/demo%2fpkg.pkg",
            "https://antione.cc/updates//demo.pkg",
            "https://antione.cc/updates/demo.msi",
            "https://antione.cc/updates/demo.pkg.exe",
            "https://github.com/org/repo/releases/latest/download/demo.pkg",
            "https://github.com/org/repo/releases/download/v1/nested/demo.pkg",
            "https://release-assets.githubusercontent.com/updates/demo.pkg",
        ] {
            assert!(
                yushang_package_url(yushang_bad, YUSHANG_MAC).is_none(),
                "{yushang_bad}"
            );
        }
    }

    #[test]
    fn yushang_binding_checks_origin_credential_and_exact_manifest_again() {
        let yushang_check = yushang_evaluate(
            &yushang_receipt(),
            "1.2.2",
            YUSHANG_MAC,
            &yushang_test_key(),
        )
        .unwrap();
        let yushang_offer = yushang_check.yushang_offer.as_ref().unwrap();
        let mut yushang_binding = YushangBinding {
            yushang_pair: YushangPair {
                yushang_base: "http://127.0.0.1:1234".into(),
                yushang_key_digest: yushang_digest(b"fixture-a"),
            },
            yushang_release: yushang_offer.yushang_release.clone(),
            yushang_manifest_digest: yushang_offer.yushang_manifest_digest,
            yushang_primary_revision: 0,
        };
        let mut yushang_pair = YushangPair {
            yushang_base: yushang_binding.yushang_pair.yushang_base.clone(),
            yushang_key_digest: yushang_binding.yushang_pair.yushang_key_digest,
        };
        assert!(yushang_binding.yushang_matches(&yushang_pair, &yushang_check));
        yushang_pair.yushang_base = "http://127.0.0.1:4321".into();
        assert!(!yushang_binding.yushang_matches(&yushang_pair, &yushang_check));
        yushang_pair.yushang_base = yushang_binding.yushang_pair.yushang_base.clone();
        yushang_pair.yushang_key_digest = yushang_digest(b"fixture-b");
        assert!(!yushang_binding.yushang_matches(&yushang_pair, &yushang_check));
        yushang_pair.yushang_key_digest = yushang_binding.yushang_pair.yushang_key_digest;
        assert!(!yushang_binding.yushang_matches(
            &yushang_pair,
            &YushangCheck::yushang_empty("none", Some("1.2.0"))
        ));
        yushang_binding.yushang_manifest_digest[0] ^= 1;
        assert!(!yushang_binding.yushang_matches(&yushang_pair, &yushang_check));
    }

    fn yushang_test_package() -> YushangPackage {
        yushang_evaluate(
            &yushang_receipt(),
            "1.2.2",
            YUSHANG_MAC,
            &yushang_test_key(),
        )
        .unwrap()
        .yushang_offer
        .unwrap()
        .yushang_package
    }

    #[test]
    fn yushang_integrity_requires_exact_length_and_sha256_across_chunks() {
        let yushang_package = yushang_test_package();
        let mut yushang_integrity = YushangIntegrity::yushang_new();
        yushang_integrity
            .yushang_add(b"a", yushang_package.yushang_bytes)
            .unwrap();
        yushang_integrity
            .yushang_add(b"bc", yushang_package.yushang_bytes)
            .unwrap();
        assert!(yushang_integrity.yushang_finish(&yushang_package).is_ok());
        for yushang_wrong in [b"ab".as_slice(), b"abd".as_slice()] {
            let mut yushang_integrity = YushangIntegrity::yushang_new();
            yushang_integrity
                .yushang_add(yushang_wrong, yushang_package.yushang_bytes)
                .unwrap();
            assert!(yushang_integrity.yushang_finish(&yushang_package).is_err());
        }
        assert!(YushangIntegrity::yushang_new()
            .yushang_add(b"abcd", yushang_package.yushang_bytes)
            .is_err());
    }

    #[test]
    fn yushang_stage_is_unique_and_failed_handoffs_do_not_leave_packages() {
        let yushang_root = std::env::temp_dir();
        let yushang_package = yushang_test_package();
        let (yushang_first, mut yushang_file) =
            YushangStage::yushang_create(&yushang_root, YUSHANG_MAC).unwrap();
        let (yushang_second, yushang_other_file) =
            YushangStage::yushang_create(&yushang_root, YUSHANG_MAC).unwrap();
        drop(yushang_other_file);
        assert_ne!(yushang_first.yushang_dir, yushang_second.yushang_dir);
        yushang_file.write_all(b"abc").unwrap();
        drop(yushang_file);
        assert!(yushang_first
            .yushang_open_verified(&yushang_package)
            .is_ok());
        assert!(yushang_second
            .yushang_open_verified(&yushang_package)
            .is_err());
        let yushang_path = yushang_first.yushang_path.clone();
        drop(yushang_first);
        assert!(!yushang_path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn yushang_stage_rejects_a_symlink_even_if_the_target_has_the_expected_bytes() {
        use std::os::unix::fs::symlink;
        let yushang_package = yushang_test_package();
        let (yushang_stage, yushang_file) =
            YushangStage::yushang_create(&std::env::temp_dir(), YUSHANG_MAC).unwrap();
        drop(yushang_file);
        let yushang_original = yushang_stage.yushang_dir.join("fixture-original");
        fs::rename(&yushang_stage.yushang_path, &yushang_original).unwrap();
        fs::write(&yushang_original, b"abc").unwrap();
        symlink(&yushang_original, &yushang_stage.yushang_path).unwrap();
        assert!(yushang_stage
            .yushang_open_verified(&yushang_package)
            .is_err());
        fs::remove_file(&yushang_stage.yushang_path).unwrap();
        fs::rename(yushang_original, &yushang_stage.yushang_path).unwrap();
    }
}

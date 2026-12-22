#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::OpenOptions;
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{Emitter, Manager, State};

mod yushang_catalog;
mod yushang_experience;
mod yushang_market;
mod yushang_network;
mod yushang_providers;
mod yushang_updates;
mod yushang_settings;
mod yushang_vault;
use yushang_network::{
    yushang_headers, yushang_http_target, yushang_provider_body, yushang_resolve, yushang_scope_http, yushang_scope_sse,
    yushang_scope_ws, yushang_webhook_response, YushangResolver, YushangRoute,
};
use yushang_settings::{yushang_current, yushang_current_primary, yushang_url, yushang_while_primary, YUSHANG_PRIMARY_CHANGED};

struct BootState(Mutex<Option<String>>);
struct SseState(Mutex<Option<Arc<AtomicBool>>>);

/// 不回落到 reqwest 默认的代理/重定向策略。
static YUSHANG_HTTP: OnceLock<Result<reqwest::Client, &'static str>> = OnceLock::new();
static YUSHANG_PUBLIC_HTTP: OnceLock<Result<reqwest::Client, &'static str>> = OnceLock::new();
static YUSHANG_STREAM: OnceLock<Result<reqwest::Client, &'static str>> = OnceLock::new();

fn yushang_client(yushang_stream: bool, yushang_local: bool) -> Result<&'static reqwest::Client, &'static str> {
    let yushang_cell = match (yushang_stream, yushang_local) {
        (true, _) => &YUSHANG_STREAM, (false, true) => &YUSHANG_HTTP, (false, false) => &YUSHANG_PUBLIC_HTTP,
    };
    match yushang_cell.get_or_init(|| {
        let mut yushang_builder = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .connect_timeout(Duration::from_secs(8))
            .no_proxy()
            .dns_resolver(Arc::new(YushangResolver(yushang_local)))
            .redirect(reqwest::redirect::Policy::none());
        if !yushang_stream { yushang_builder = yushang_builder.timeout(Duration::from_secs(15)); }
        yushang_builder.build().map_err(|_| "网络组件初始化失败")
    }) {
        Ok(yushang_client) => Ok(yushang_client),
        Err(yushang_error) => Err(*yushang_error),
    }
}

fn yushang_network_error(yushang_error: reqwest::Error) -> &'static str {
    if yushang_error.is_timeout() { "网络请求超时" }
    else if yushang_error.is_connect() { "网络连接失败，请检查端点或证书" }
    else { "网络请求失败" }
}

fn yushang_require_direct(yushang_status: reqwest::StatusCode) -> Result<(), &'static str> {
    if yushang_status.is_redirection() { Err("端点返回重定向，请配置最终地址") } else { Ok(()) }
}

fn yushang_redact(yushang_text: String, yushang_settings: &yushang_settings::YushangSettings) -> String {
    yushang_redact_values(yushang_text, &yushang_settings.yushang_secret_values())
}

fn yushang_redact_values(yushang_text: String, yushang_secrets: &[String]) -> String {
    if yushang_secrets.is_empty() {
        return yushang_text;
    }
    // 避免短密钥命中脱敏标记，引发重复扩张或把该密钥重新写回响应。
    let yushang_marker = ["[redacted]", "***", ""].into_iter()
        .find(|yushang_marker| yushang_secrets.iter().all(|yushang_secret| !yushang_marker.contains(yushang_secret)))
        .unwrap_or_default();
    let mut yushang_output = yushang_text;
    // JSON 可用 Unicode、斜线等转义回显密钥。只替换命中的字符串标记，保留普通新闻与流帧格式。
    if yushang_output.contains('\\') {
        let yushang_bytes = yushang_output.as_bytes();
        let (mut yushang_cursor, mut yushang_written) = (0, 0);
        let mut yushang_buffer = String::new();
        while yushang_cursor < yushang_bytes.len() {
            if yushang_bytes[yushang_cursor] != b'"' {
                yushang_cursor += 1;
                continue;
            }
            let yushang_start = yushang_cursor;
            yushang_cursor += 1;
            let mut yushang_escaped = false;
            while let Some(&yushang_byte) = yushang_bytes.get(yushang_cursor) {
                yushang_cursor += 1;
                if yushang_byte == b'"' { break; }
                if yushang_byte == b'\\' {
                    yushang_escaped = true;
                    yushang_cursor += 1;
                }
            }
            if !yushang_escaped { continue; }
            let Some(yushang_token) = yushang_output.get(yushang_start..yushang_cursor) else { break };
            if let Ok(yushang_decoded) = serde_json::from_str::<String>(yushang_token) {
                let mut yushang_clean = yushang_decoded.clone();
                for yushang_secret in yushang_secrets {
                    yushang_clean = yushang_clean.replace(yushang_secret, yushang_marker);
                }
                if yushang_clean != yushang_decoded {
                    yushang_buffer.push_str(&yushang_output[yushang_written..yushang_start]);
                    yushang_buffer.push_str(&serde_json::to_string(&yushang_clean).expect("JSON string serializes"));
                    yushang_written = yushang_cursor;
                }
            }
        }
        if yushang_written != 0 {
            yushang_buffer.push_str(&yushang_output[yushang_written..]);
            yushang_output = yushang_buffer;
        }
    }
    for yushang_secret in yushang_secrets {
        let yushang_encoded = serde_json::to_string(yushang_secret).expect("JSON string serializes");
        let yushang_url_encoded: String = url::form_urlencoded::byte_serialize(yushang_secret.as_bytes()).collect();
        if yushang_url_encoded != *yushang_secret {
            yushang_output = yushang_output.replace(&yushang_url_encoded, yushang_marker);
        }
        yushang_output = yushang_output.replace(&yushang_encoded[1..yushang_encoded.len() - 1], yushang_marker);
        yushang_output = yushang_output.replace(yushang_secret, yushang_marker);
    }
    yushang_output
}

/// http_request 响应体上限 8MB，超出截断（防巨型响应打爆内存）
const MAX_HTTP_BODY: usize = 8 * 1024 * 1024;
const YUSHANG_MAX_WEBHOOK_RECEIPT: usize = 64 * 1024;

/// store 的合法 kind 白名单（signals = 信号验证数据持久化）
fn valid_store_kind(kind: &str) -> bool {
    matches!(kind, "news" | "brief" | "signals" | "sent") /* sent：情绪采样点历史（曲线 24h 完整回放） */
}

/// splash 完成冷启动：缓存预载数据，展示主窗口，关闭启动窗
#[tauri::command]
fn complete_boot(payload: String, state: State<BootState>, app: tauri::AppHandle) {
    *state.0.lock().unwrap() = Some(payload);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
    if let Some(splash) = app.get_webview_window("splash") {
        let _ = splash.close();
    }
}

/// 主窗口启动后取走 splash 预载的数据
#[tauri::command]
fn get_boot_payload(state: State<BootState>) -> Option<String> {
    // 仅在本次进程首次启动时打开设置；不接收外部地址、配置值或任意页面。
    static YUSHANG_SETTINGS_REQUESTED: AtomicBool = AtomicBool::new(false);
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--open-settings"))
        && !YUSHANG_SETTINGS_REQUESTED.swap(true, Ordering::Relaxed)
    {
        return Some(r#"{"mode":"local","yushang_open_settings":true}"#.to_owned());
    }
    state.0.lock().unwrap().clone()
}

/// 原生 HTTP：仅访问已保存端点的业务路径或限定的公开行情与用户群机器人。
#[tauri::command]
async fn http_request(
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    timeout_ms: Option<u64>,
    yushang_app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    let (yushang_settings, mut yushang_revision) = yushang_current_primary(&yushang_app)?;
    let yushang_method: reqwest::Method = method.parse().map_err(|_| "请求方法无效")?;
    let (yushang_endpoint, yushang_route) = yushang_http_target(&yushang_settings, &url, &yushang_method)?;
    let yushang_active = matches!(yushang_route, YushangRoute::Collector | YushangRoute::Provider { .. } | YushangRoute::LocalHealth);
    let yushang_work = yushang_dispatch_http(&yushang_settings, yushang_method, yushang_endpoint, yushang_route, &headers, body, timeout_ms);
    if yushang_active { yushang_while_primary(&mut yushang_revision, yushang_work).await? } else { yushang_work.await }
}

#[cfg(test)]
async fn yushang_send_http(
    yushang_settings: &yushang_settings::YushangSettings,
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<serde_json::Value, String> {
    let yushang_method: reqwest::Method = method.parse().map_err(|_| "请求方法无效")?;
    let (yushang_endpoint, yushang_route) = yushang_http_target(yushang_settings, url, &yushang_method)?;
    yushang_dispatch_http(yushang_settings, yushang_method, yushang_endpoint, yushang_route, headers, body, timeout_ms).await
}

async fn yushang_dispatch_http(
    yushang_settings: &yushang_settings::YushangSettings,
    yushang_method: reqwest::Method,
    yushang_endpoint: reqwest::Url,
    yushang_route: YushangRoute,
    headers: &[(String, String)],
    body: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<serde_json::Value, String> {
    if body.as_ref().is_some_and(|yushang_body| yushang_body.len() > MAX_HTTP_BODY) {
        return Err("请求体过大".into());
    }
    let body = yushang_network::yushang_http_body(yushang_settings, &yushang_route, body)?;
    if let Some(yushang_scope) = yushang_settings.yushang_provider_scope() {
        let yushang_scope = [yushang_scope.to_owned()];
        if yushang_network::yushang_has_secret(yushang_endpoint.as_str(), &yushang_scope)
            || headers.iter().any(|(yushang_name, yushang_value)| yushang_network::yushang_has_secret(yushang_name, &yushang_scope)
                || yushang_network::yushang_has_secret(yushang_value, &yushang_scope))
            || body.as_ref().is_some_and(|yushang_body| yushang_network::yushang_has_local_scope(yushang_body, &yushang_scope))
        { return Err("本地市场分区不能用于网络请求".into()); }
    }
    if yushang_method == reqwest::Method::GET && body.as_ref().is_some_and(|yushang_body| !yushang_body.is_empty()) {
        return Err("GET 不支持请求体".into());
    }
    if yushang_route == YushangRoute::Ai && yushang_method == reqwest::Method::POST {
        let yushang_payload: serde_json::Value = serde_json::from_str(body.as_deref().unwrap_or_default()).map_err(|_| "模型请求体无效")?;
        if yushang_payload["model"].as_str() != Some(yushang_settings.yushang_get("ai", "model")) {
            return Err("请求模型与已保存设置不一致".into());
        }
    }
    if let YushangRoute::Provider { yushang_provider, yushang_epoch } = &yushang_route {
        let yushang_body = yushang_provider_body(yushang_settings, &yushang_method, body.as_deref())?;
        let yushang_headers = yushang_headers(yushang_settings, &yushang_route, headers)?;
        return yushang_market::yushang_while_market(yushang_provider, *yushang_epoch, async {
            let yushang_lease = match yushang_market::yushang_business_lease(yushang_settings, yushang_provider, *yushang_epoch).await {
                Ok(yushang_lease) => yushang_lease,
                Err(yushang_status) => return Ok(serde_json::json!({ "status": yushang_status.yushang_http(), "body": "" })),
            };
            let mut yushang_authorization = reqwest::header::HeaderValue::from_str(&format!("Bearer {}", yushang_lease.yushang_token))
                .map_err(|_| "市场会话不可用")?;
            yushang_authorization.set_sensitive(true);
            let mut yushang_request = yushang_client(false, false)?.request(yushang_method, yushang_endpoint).headers(yushang_headers)
                .header(reqwest::header::AUTHORIZATION, yushang_authorization);
            if let Some(yushang_body) = yushang_body { yushang_request = yushang_request.body(yushang_body); }
            if let Some(yushang_ms) = timeout_ms { yushang_request = yushang_request.timeout(Duration::from_millis(yushang_ms.clamp(1, 15_000))); }
            let mut yushang_response = yushang_request.send().await.map_err(yushang_network_error)?;
            let yushang_status = yushang_response.status();
            yushang_require_direct(yushang_status)?;
            if yushang_status.is_informational() { return Err("市场主服务不支持升级连接".into()); }
            yushang_market::yushang_business_result(yushang_settings, yushang_provider, *yushang_epoch, &yushang_lease, &mut yushang_response).await;
            let yushang_text = if !yushang_status.is_success() { String::new() } else {
                if yushang_response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|yushang_type| yushang_type.to_str().ok())
                    .is_some_and(|yushang_type| yushang_type.to_ascii_lowercase().starts_with("text/event-stream"))
                { return Err("市场主服务仅支持 JSON 数据响应".into()); }
                let yushang_bytes = read_body_capped(yushang_response).await?;
                let yushang_host = yushang_provider.yushang_root.host_str().expect("validated market origin");
                yushang_provider_response(&yushang_bytes, yushang_host, yushang_settings, Some(&yushang_lease.yushang_token))?
            };
            Ok(serde_json::json!({ "status": yushang_status.as_u16(), "body": yushang_text }))
        }).await?;
    }
    let yushang_headers = yushang_headers(yushang_settings, &yushang_route, headers)?;
    let yushang_local = matches!(yushang_route, YushangRoute::Collector | YushangRoute::Ai | YushangRoute::LocalHealth)
        || (matches!(yushang_route, YushangRoute::NewsService { .. })
            && (yushang_endpoint.scheme() == "http" || yushang_settings::yushang_is_loopback(&yushang_endpoint)))
        || (cfg!(debug_assertions) && yushang_settings::yushang_is_loopback(&yushang_endpoint));
    let mut req = yushang_client(false, yushang_local)?.request(yushang_method, yushang_endpoint).headers(yushang_headers);
    if let Some(b) = body { req = req.body(b); }
    if let Some(ms) = timeout_ms { req = req.timeout(Duration::from_millis(ms.clamp(1, 120_000))); }
    let resp = req.send().await.map_err(yushang_network_error)?;
    if let YushangRoute::Webhook(yushang_platform) = yushang_route {
        let yushang_status = resp.status();
        let yushang_receipt = if yushang_status.is_success() {
            yushang_read_webhook_receipt(resp).await
        } else {
            None
        };
        return Ok(yushang_webhook_response(yushang_status, yushang_platform, yushang_receipt.as_deref()));
    }
    yushang_require_direct(resp.status())?;
    let status = resp.status().as_u16();
    let text = if status >= 400 && yushang_route != YushangRoute::Public {
        String::new() // 上游错误可能回显请求凭据或带票据的 URL
    } else {
        let bytes = read_body_capped(resp).await?;
        yushang_redact(decode_body(&bytes), yushang_settings)
    };
    Ok(serde_json::json!({ "status": status, "body": text }))
}

fn yushang_provider_response(yushang_body: &[u8], yushang_host: &str, yushang_settings: &yushang_settings::YushangSettings, yushang_token: Option<&str>) -> Result<String, &'static str> {
    if yushang_body.is_empty() { return Ok(String::new()); }
    use serde_json::Value;
    let mut yushang_value: Value = serde_json::from_str(&decode_body(yushang_body)).map_err(|_| "市场主服务返回了无效 JSON")?;
    let mut yushang_secrets = yushang_settings.yushang_secret_values();
    if let Some(yushang_token) = yushang_token { yushang_secrets.insert(0, yushang_token.to_owned()); }
    let yushang_marker = ["[redacted]", "***", ""].into_iter().find(|yushang_marker| {
        yushang_secrets.iter().all(|yushang_secret| !yushang_marker.contains(yushang_secret))
    }).unwrap_or_default();
    let yushang_clean = |yushang_text: &str| {
        let mut yushang_text = yushang_text.to_owned();
        let yushang_lower = yushang_text.to_ascii_lowercase();
        for (yushang_at, _) in yushang_lower.rmatch_indices(yushang_host) {
            yushang_text.replace_range(yushang_at..yushang_at + yushang_host.len(), yushang_marker);
        }
        for yushang_secret in &yushang_secrets {
            yushang_text = yushang_text.replace(yushang_secret, yushang_marker);
        }
        // Also suppress percent-encoded copies; keep ordinary encoded article links unchanged.
        if yushang_network::yushang_has_secret(&yushang_text, &yushang_secrets)
            || yushang_network::yushang_decoded_contains_host(&yushang_text, yushang_host)
        { return yushang_marker.to_owned(); }
        yushang_text
    };
    fn yushang_clean_json(yushang_value: &mut Value, yushang_clean: &impl Fn(&str) -> String) {
        match yushang_value {
            Value::String(yushang_text) => *yushang_text = yushang_clean(yushang_text),
            Value::Array(yushang_items) => yushang_items.iter_mut().for_each(|yushang_item| yushang_clean_json(yushang_item, yushang_clean)),
            Value::Object(yushang_fields) => {
                for (yushang_key, mut yushang_entry) in std::mem::take(yushang_fields) {
                    yushang_clean_json(&mut yushang_entry, yushang_clean);
                    yushang_fields.insert(yushang_clean(&yushang_key), yushang_entry);
                }
            }
            Value::Bool(_) | Value::Number(_) => {
                let yushang_text = yushang_value.to_string();
                if yushang_clean(&yushang_text) != yushang_text { *yushang_value = Value::Null; }
            }
            Value::Null => (),
        }
    }
    yushang_clean_json(&mut yushang_value, &yushang_clean);
    Ok(yushang_value.to_string())
}

/// 二进制 GET（放映厅配音 wav 等）：原始字节经 tauri::ipc::Response 直接回前端 ArrayBuffer（不走文本解码/base64）。
/// 非 2xx 返回 Err("HTTP <status>")；响应体同样受 MAX_HTTP_BODY 上限约束。
#[tauri::command]
async fn http_bytes(
    url: String,
    headers: Vec<(String, String)>,
    timeout_ms: Option<u64>,
    yushang_app: tauri::AppHandle,
) -> Result<tauri::ipc::Response, String> {
    let yushang_settings = yushang_current(&yushang_app)?;
    let yushang_endpoint = yushang_url(&url)?;
    let yushang_route = yushang_scope_http(&yushang_settings, &yushang_endpoint, &reqwest::Method::GET)?;
    if yushang_route != YushangRoute::Public { return Err("二进制请求仅支持公开数据或开发素材".into()); }
    let yushang_local = cfg!(debug_assertions) && yushang_settings::yushang_is_loopback(&yushang_endpoint);
    let mut req = yushang_client(false, yushang_local)?.get(yushang_endpoint)
        .headers(yushang_headers(&yushang_settings, &yushang_route, &headers)?);
    if let Some(ms) = timeout_ms { req = req.timeout(Duration::from_millis(ms.clamp(1, 120_000))); }
    let resp = req.send().await.map_err(yushang_network_error)?;
    let status = resp.status();
    yushang_require_direct(status)?;
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    let bytes = read_body_capped(resp).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Webhook 回执须读完整：超限、不完整或读取出错时，绝不解析已接收的前缀。
async fn yushang_read_webhook_receipt(yushang_response: reqwest::Response) -> Option<Vec<u8>> {
    use futures_util::StreamExt;
    let mut yushang_body = Vec::new();
    let mut yushang_stream = yushang_response.bytes_stream();
    while let Some(yushang_chunk) = yushang_stream.next().await {
        let yushang_chunk = yushang_chunk.ok()?;
        if yushang_chunk.len() > YUSHANG_MAX_WEBHOOK_RECEIPT - yushang_body.len() {
            return None;
        }
        yushang_body.extend_from_slice(&yushang_chunk);
    }
    Some(yushang_body)
}

/// 流式读取响应体，超过 MAX_HTTP_BODY 即截断（不再一次性 bytes() 全量入内存）
async fn read_body_capped(resp: reqwest::Response) -> Result<Vec<u8>, String> {
    use futures_util::StreamExt;
    let mut buf = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(yushang_network_error)?;
        if buf.len() + chunk.len() > MAX_HTTP_BODY {
            buf.extend_from_slice(&chunk[..MAX_HTTP_BODY - buf.len()]);
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// 响应体是 gzip 但服务端没声明 Content-Encoding（reqwest 不会自动解）：按魔数 1f 8b 识别后解压；
/// 解压结果同样受 MAX_HTTP_BODY 上限约束（防压缩炸弹）；不是 gzip 或解压失败则原样返回。
fn maybe_gunzip(bytes: &[u8]) -> std::borrow::Cow<'_, [u8]> {
    if bytes.len() > 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut out = Vec::new();
        let mut dec = flate2::read::GzDecoder::new(bytes).take(MAX_HTTP_BODY as u64);
        if dec.read_to_end(&mut out).is_ok() && !out.is_empty() {
            return std::borrow::Cow::Owned(out);
        }
    }
    std::borrow::Cow::Borrowed(bytes)
}

/// UTF-8 优先；截断导致结尾半个字符时保留有效前缀；其余按 GBK 兜底解码
fn decode_body(bytes: &[u8]) -> String {
    let bytes: &[u8] = &maybe_gunzip(bytes);
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(e) => {
            if e.error_len().is_none() && e.valid_up_to() > 0 {
                // 截断点在 UTF-8 多字节字符中间：保留有效前缀，避免落入 GBK 乱码
                String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned()
            } else {
                let (cow, _, _) = encoding_rs::GBK.decode(bytes);
                cow.into_owned()
            }
        }
    }
}

/// 原生 SSE：EventSource 受 CORS 约束，改由原生流式读取，帧通过 nh-sse 事件转发前端
#[tauri::command]
async fn sse_start(
    url: String,
    headers: Vec<(String, String)>,
    state: State<'_, SseState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let (yushang_settings, mut yushang_revision) = yushang_current_primary(&app)?;
    let yushang_endpoint = yushang_url(&url)?;
    if !yushang_scope_sse(&yushang_settings, &yushang_endpoint) || !yushang_settings::yushang_secret_transport(&yushang_endpoint) {
        return Err("SSE 不在已配置的采集实例范围内，或需要 HTTPS".into());
    }
    let alive2 = Arc::new(AtomicBool::new(true));
    if let Some(old) = state.0.lock().unwrap().replace(alive2.clone()) {
        old.store(false, Ordering::SeqCst);
    }

    let req = yushang_client(true, true)?.get(yushang_endpoint)
        .headers(yushang_headers(&yushang_settings, &YushangRoute::Public, &headers)?)
        .header("accept", "text/event-stream");
    let resp = yushang_while_primary(&mut yushang_revision, tokio::time::timeout(Duration::from_secs(15), req.send())).await?
        .map_err(|_| "SSE 连接超时")?.map_err(yushang_network_error)?;
    yushang_require_direct(resp.status())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    if !alive2.load(Ordering::SeqCst) { return Err("SSE 连接已停止".into()); }

    tauri::async_runtime::spawn(async move {
        use futures_util::StreamExt;
        let mut stream = resp.bytes_stream();
        let mut buf = String::new();
        while alive2.load(Ordering::SeqCst) {
            let yushang_next = match yushang_while_primary(&mut yushang_revision, tokio::time::timeout(Duration::from_secs(2), stream.next())).await {
                Ok(Ok(yushang_next)) => yushang_next,
                Ok(Err(_)) => continue,
                Err(_) => return,
            };
            if !alive2.load(Ordering::SeqCst) || yushang_revision.has_changed().unwrap_or(true) { return; }
            match yushang_next {
                Some(Ok(bytes)) => {
                    buf.push_str(&String::from_utf8_lossy(&bytes));
                    if buf.len() > MAX_HTTP_BODY { break; }
                    while let Some(pos) = buf.find("\n\n") {
                        let frame: String = buf.drain(..pos + 2).collect();
                        if app.emit_to("main", "nh-sse", yushang_redact(frame, &yushang_settings)).is_err() {
                            return;
                        }
                    }
                }
                Some(Err(_)) => break,
                None => break,
            }
        }
        if alive2.load(Ordering::SeqCst) { let _ = app.emit_to("main", "nh-sse", "__sse_closed__"); }
    });
    Ok(())
}

#[tauri::command]
fn sse_stop(state: State<SseState>) {
    if let Some(old) = state.0.lock().unwrap().take() {
        old.store(false, Ordering::SeqCst);
    }
}

/* ================= 原生 WebSocket 桥 =================
   WKWebView 会协商 permessage-deflate，而服务端对该扩展的入站解压有缺陷
   （压缩上行帧 → 认证帧永远无法解析 → 4401）。Rust 侧 tungstenite 不协商
   压缩扩展，行为与裸客户端一致 —— 实时通道由此绕开 WebView。 */
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

struct WsBridge {
    alive: Arc<AtomicBool>,
    tx: Arc<Mutex<Option<mpsc::UnboundedSender<Message>>>>,
    yushang_revision: yushang_settings::YushangPrimaryRevision,
}
struct WsState(Mutex<Option<WsBridge>>);
impl Default for WsState {
    fn default() -> Self {
        WsState(Mutex::new(None))
    }
}

#[tauri::command]
async fn ws_start(
    url: String,
    subprotocol: String,
    state: State<'_, WsState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    use futures_util::{SinkExt, StreamExt};
    let (yushang_settings, mut yushang_revision) = yushang_current_primary(&app)?;
    let yushang_endpoint = yushang_url(&url)?;
    if !yushang_scope_ws(&yushang_settings, &yushang_endpoint, &subprotocol) {
        return Err("实时通道不在已配置的采集实例范围内".into());
    }
    let yushang_host = yushang_endpoint.host_str().ok_or("实时通道地址无效")?.trim_matches(['[', ']']);
    let yushang_port = yushang_endpoint.port_or_known_default().ok_or("实时通道端口无效")?;
    /* 复用防线：旧桥未清时先停 */
    if let Some(old) = state.0.lock().unwrap().take() {
        old.alive.store(false, Ordering::SeqCst);
    }
    let mut req = tokio_tungstenite::tungstenite::client::IntoClientRequest::into_client_request(
            yushang_endpoint.as_str(),
        )
        .map_err(|_| "实时通道地址无效")?;
    req.headers_mut().insert("Sec-WebSocket-Protocol", tauri::http::HeaderValue::from_str(&subprotocol).map_err(|_| "实时通道协议无效")?);
    /* 连接超时（2026-09-16）：黑洞路由/丢包时 connect_async 会无限挂起，
       前端的 await invoke('ws_start') 就永不 settle —— 直连试不通也回不了头。
       8s 内必须出结果（成功或失败），前端另有 4.5s 看门狗做兜底。 */
    let (mut ws, _resp) = yushang_while_primary(&mut yushang_revision, tokio::time::timeout(Duration::from_secs(8), async {
        let yushang_addresses = yushang_resolve(yushang_host, yushang_port, true).await.map_err(|_| "实时通道地址解析失败")?;
        let yushang_tcp = tokio::net::TcpStream::connect(yushang_addresses.as_slice()).await.map_err(|_| "实时通道连接失败")?;
        tokio_tungstenite::client_async_tls(req, yushang_tcp).await.map_err(|_| "实时通道握手失败，请检查端点或证书")
    })).await?.map_err(|_| "实时通道连接超时")??;
    if let Some(yushang_key) = yushang_settings.yushang_key("newshub") {
        let yushang_auth = serde_json::json!({"action":"auth","api_key":yushang_key});
        yushang_while_primary(&mut yushang_revision, tokio::time::timeout(Duration::from_secs(5), ws.send(Message::Text(yushang_auth.to_string()))))
            .await?.map_err(|_| "实时通道认证超时")?.map_err(|_| "实时通道认证发送失败")?;
    }
    if yushang_revision.has_changed().unwrap_or(true) { return Err(YUSHANG_PRIMARY_CHANGED.into()); }
    let alive = Arc::new(AtomicBool::new(true));
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
    let (sink, mut stream) = ws.split();

    /* 写任务：前端 ws_send → mpsc → sink */
    let alive_w = alive.clone();
    let mut yushang_write_revision = yushang_revision.clone();
    tauri::async_runtime::spawn(async move {
        let mut sink = sink;
        while alive_w.load(Ordering::SeqCst) {
            let msg = match yushang_while_primary(&mut yushang_write_revision, tokio::time::timeout(Duration::from_secs(2), rx.recv())).await {
                Ok(Ok(Some(msg))) => msg,
                Ok(Err(_)) => continue,
                _ => break,
            };
            if !alive_w.load(Ordering::SeqCst) { break; }
            if !matches!(yushang_while_primary(&mut yushang_write_revision, tokio::time::timeout(Duration::from_secs(5), sink.send(msg))).await, Ok(Ok(Ok(())))) {
                break;
            }
        }
        let _ = yushang_while_primary(&mut yushang_write_revision, tokio::time::timeout(Duration::from_secs(2), sink.close())).await;
    });

    /* 读任务：服务端帧 → nh-ws 事件；关闭 → nh-ws-close "code|reason" */
    let alive_r = alive.clone();
    let app_r = app.clone();
    let tx_r = tx.clone();
    let mut yushang_read_revision = yushang_revision.clone();
    tauri::async_runtime::spawn(async move {
        while alive_r.load(Ordering::SeqCst) {
            let yushang_next = match yushang_while_primary(&mut yushang_read_revision, tokio::time::timeout(Duration::from_secs(2), stream.next())).await {
                Ok(Ok(yushang_next)) => yushang_next,
                Ok(Err(_)) => continue,
                Err(_) => break,
            };
            if !alive_r.load(Ordering::SeqCst) || yushang_read_revision.has_changed().unwrap_or(true) { break; }
            match yushang_next {
                Some(Ok(Message::Text(t))) => {
                    if app_r.emit_to("main", "nh-ws", yushang_redact(t, &yushang_settings)).is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Ping(p))) => {
                    let _ = tx_r.send(Message::Pong(p));
                }
                Some(Ok(Message::Close(f))) => {
                    let (code, reason) = match f {
                        Some(c) => (u16::from(c.code), yushang_redact(c.reason.to_string(), &yushang_settings)),
                        None => (1005u16, String::new()),
                    };
                    let _ = app_r.emit_to("main", "nh-ws-close", format!("{}|{}", code, reason));
                    break;
                }
                Some(Ok(_)) => {}
                Some(Err(_)) => {
                    let _ = app_r.emit_to("main", "nh-ws-close", "1006|stream error");
                    break;
                }
                None => {
                    let _ = app_r.emit_to("main", "nh-ws-close", "1006|stream ended");
                    break;
                }
            }
        }
        alive_r.store(false, Ordering::SeqCst);
    });
    *state.0.lock().unwrap() = Some(WsBridge {
        alive,
        tx: Arc::new(Mutex::new(Some(tx))),
        yushang_revision,
    });
    /* 握手和原生认证帧已发送，通知主窗口。 */
    let _ = app.emit_to("main", "nh-ws-open", "");
    Ok(())
}

#[tauri::command]
fn ws_send(text: String, state: State<WsState>) -> Result<(), String> {
    if text.len() > 64 * 1024 { return Err("实时通道帧过大".into()); }
    let yushang_frame: serde_json::Value = serde_json::from_str(&text).map_err(|_| "实时通道帧无效")?;
    if yushang_frame["action"].as_str() == Some("auth") { return Ok(()); } // 兼容既有前端，无二次认证/占位符外发
    if !matches!(yushang_frame["action"].as_str(), Some("subscribe" | "unsubscribe" | "ping" | "pong" | "resume")) {
        return Err("实时通道帧不在允许范围内".into());
    }
    if let Some(b) = state.0.lock().unwrap().as_ref() {
        if b.yushang_revision.has_changed().unwrap_or(true) { return Err(YUSHANG_PRIMARY_CHANGED.into()); }
        if let Some(tx) = b.tx.lock().unwrap().as_ref() {
            return tx.send(Message::Text(text)).map_err(|e| e.to_string());
        }
    }
    Err("ws bridge not active".into())
}

#[tauri::command]
fn ws_stop(state: State<WsState>) {
    if let Some(b) = state.0.lock().unwrap().take() {
        b.alive.store(false, Ordering::SeqCst);
        if let Some(tx) = b.tx.lock().unwrap().take() {
            let _ = tx.send(Message::Close(None));
        }
    }
}

/// 在系统默认浏览器打开原文链接（跨平台：macOS open / Windows start / Linux xdg-open）
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let yushang_link = yushang_browser_url(&url)?;
    let url = yushang_link.as_str();
    #[cfg(target_os = "macos")]
    let mut child = std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    let mut child = {
        // explorer.exe：GUI 子系统，直开默认浏览器且不弹控制台窗口；失败兜底 rundll32
        // （旧实现 cmd /C start 会因 args 二次转义把 url 当文件名 + 闪黑框）
        match std::process::Command::new("explorer").arg(&url).spawn() {
            Ok(c) => c,
            Err(_) => std::process::Command::new("rundll32")
                .arg("url.dll,FileProtocolHandler")
                .arg(&url)
                .spawn()
                .map_err(|e| e.to_string())?,
        }
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut child = std::process::Command::new("xdg-open")
        .arg(&url)
        .spawn()
        .map_err(|e| e.to_string())?;
    // 保留句柄：spawn 后在线程中 wait 回收，防僵尸子进程
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn yushang_browser_url(yushang_raw: &str) -> Result<reqwest::Url, &'static str> {
    let mut yushang_link = reqwest::Url::parse(yushang_raw).map_err(|_| "invalid url")?;
    let yushang_signed = yushang_providers::yushang_public_link(yushang_raw);
    if yushang_signed.as_ref().is_some_and(|yushang_public| yushang_public.as_str() == "https://antione.cc/") {
        return Ok(yushang_link);
    }
    match yushang_catalog::yushang_catalog_link(&yushang_link) {
        Some(true) if yushang_signed.is_some() => return Ok(yushang_link),
        Some(_) => return Err("不在签名目录的公开链接范围内"),
        None => (),
    }
    // Keep existing article and local management links. Verified provider roots never
    // enter this fallback even when a supplier uses a distinct public site.
    let yushang_fragment = yushang_link.fragment().map(str::to_string);
    yushang_link.set_fragment(None);
    let mut yushang_link = yushang_url(yushang_link.as_str())?;
    if yushang_providers::yushang_market_address(&yushang_link) || !matches!(yushang_link.scheme(), "http" | "https") { return Err("invalid url scheme or origin"); }
    yushang_link.set_fragment(yushang_fragment.as_deref());
    Ok(yushang_link)
}

fn store_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("selfhosted-store-v1");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn day_bucket() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() / 86400)
        .unwrap_or(0)
}

/// 追加 JSONL 到本地存储（按天分片，保留 14 天）
#[tauri::command]
fn store_append_many(kind: String, lines: Vec<String>, app: tauri::AppHandle) -> Result<(), String> {
    if !valid_store_kind(&kind) {
        return Err("unknown store kind".into());
    }
    let dir = store_dir(&app)?;
    let day = day_bucket();
    let path = dir.join(format!("{}-{}.jsonl", kind, day));
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    for l in &lines {
        writeln!(f, "{}", l).map_err(|e| e.to_string())?;
    }
    // 清理 14 天前的分片
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if let Some(dstr) = name
                .strip_prefix(&format!("{}-", kind))
                .and_then(|s| s.strip_suffix(".jsonl"))
            {
                if let Ok(d) = dstr.parse::<u64>() {
                    if d + 14 < day {
                        let _ = std::fs::remove_file(e.path());
                    }
                }
            }
        }
    }
    Ok(())
}

/// 从文件尾按块倒读，最多取 cap 字节；从中间切入时丢弃首个不完整行
fn read_tail_bytes(path: &std::path::Path, cap: u64) -> std::io::Result<Vec<u8>> {
    let mut f = std::fs::File::open(path)?;
    let len = f.metadata()?.len();
    let start = len.saturating_sub(cap);
    f.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    f.take(cap).read_to_end(&mut buf)?;
    if start > 0 {
        match buf.iter().position(|&b| b == b'\n') {
            Some(pos) => {
                buf.drain(..=pos);
            }
            None => buf.clear(), // 整窗不足一行，视为无有效行
        }
    }
    Ok(buf)
}

/// 读取最近分片的尾部 N 行（最近 3 天内）
#[tauri::command]
fn store_read_tail(kind: String, n: usize, app: tauri::AppHandle) -> Result<Vec<String>, String> {
    if !valid_store_kind(&kind) {
        return Err("unknown store kind".into());
    }
    let dir = store_dir(&app)?;
    let day = day_bucket();
    const MAX_TAIL_CAP: u64 = 8 * 1024 * 1024;
    let mut out: Vec<String> = vec![];
    // 从最新分片向旧分片读取，凑够 n 行即止；每个分片只按块倒读尾部，不再整文件入内存
    for d in ((day.saturating_sub(2))..=day).rev() {
        if out.len() >= n {
            break;
        }
        let p = dir.join(format!("{}-{}.jsonl", kind, d));
        let fsize = match std::fs::metadata(&p) {
            Ok(m) => m.len(),
            Err(_) => continue,
        };
        if fsize == 0 {
            continue;
        }
        let need = n - out.len();
        // 按估计行长（约 2KB）开窗口，不够再 ×4 放大，封顶 min(文件大小, 8MB)
        let mut cap = ((need as u64) * 2048).clamp(64 * 1024, MAX_TAIL_CAP);
        let mut lines: Vec<String> = vec![];
        loop {
            if let Ok(buf) = read_tail_bytes(&p, cap.min(fsize)) {
                lines = String::from_utf8_lossy(&buf)
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .map(|l| l.to_string())
                    .collect();
            }
            if lines.len() >= need || cap >= fsize || cap >= MAX_TAIL_CAP {
                break;
            }
            cap = (cap * 4).min(fsize).min(MAX_TAIL_CAP);
        }
        let take = lines.len().min(need);
        let mut tail = lines.split_off(lines.len() - take);
        tail.extend(out);
        out = tail;
    }
    Ok(out)
}

/// 按时间范围读取（叙事织机 72h 用）：分片按写入日（UTC 天），条目收到时刻 ≥ 发稿时刻，
/// 故时间 t 的条目只可能在 day(t) 及之后的分片里 → 扫 day(from)..=今天（最多 14 天）。
/// 逐行解析 time/id：按 time 过滤、按基准 id（':' 前）后者覆盖去重（合并追平会重复落盘同 id），
/// 升序返回；超过 max 时保留最新的 max 条。无 8MB 截断（与 store_read_tail 不同）。
/// async：整读数十 MB JSONL 不占主线程（同步命令跑在主线程，会卡 WebView）。
#[tauri::command]
async fn store_read_range(
    kind: String,
    from_ms: u64,
    to_ms: u64,
    max: usize,
    app: tauri::AppHandle,
) -> Result<Vec<String>, String> {
    if !valid_store_kind(&kind) {
        return Err("unknown store kind".into());
    }
    let dir = store_dir(&app)?;
    let today = day_bucket();
    let first = (from_ms / 1000 / 86400).max(today.saturating_sub(14));
    let mut by_id: std::collections::HashMap<String, (u64, String)> = std::collections::HashMap::new();
    for d in first..=today {
        let p = dir.join(format!("{}-{}.jsonl", kind, d));
        let text = match std::fs::read_to_string(&p) {
            Ok(t) => t,
            Err(_) => continue,
        };
        for line in text.lines() {
            if line.trim().is_empty() {
                continue;
            }
            let v: serde_json::Value = match serde_json::from_str(line) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let t = v.get("time").and_then(|x| x.as_f64()).unwrap_or(0.0) as u64;
            if t < from_ms || t > to_ms {
                continue;
            }
            let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("");
            let base = id.split(':').next().unwrap_or(id).to_string();
            by_id.insert(base, (t, line.to_string()));
        }
    }
    let mut rows: Vec<(u64, String)> = by_id.into_values().collect();
    rows.sort_by_key(|r| r.0);
    if max > 0 && rows.len() > max {
        rows.drain(..rows.len() - max);
    }
    Ok(rows.into_iter().map(|r| r.1).collect())
}

/// 元信息读写（流游标等）
#[tauri::command]
fn store_meta_write(json: String, app: tauri::AppHandle) -> Result<(), String> {
    let dir = store_dir(&app)?;
    std::fs::write(dir.join("meta.json"), json).map_err(|e| e.to_string())
}

#[tauri::command]
fn store_meta_read(app: tauri::AppHandle) -> Option<String> {
    let dir = store_dir(&app).ok()?;
    std::fs::read_to_string(dir.join("meta.json")).ok()
}

/// 系统原生通知（后台时 imp5 警报触达）
#[tauri::command]
fn notify(title: String, body: String, app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

/// 语音播报（macOS say 中文 Tingting；Windows 走 PowerShell System.Speech；其余平台静默失败）
/// K9：文本不再拼进命令行——macOS 以 `--` 截断选项解析；Windows 经环境变量传给常量脚本
/// （此前单引号转义可被中文弯引号 ‘’ 绕过：PowerShell 把它们也当引号 → 注入，同时也是朗读失败的根因）。
#[tauri::command]
fn speak(text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut child = std::process::Command::new("say")
        .arg("-v")
        .arg("Tingting")
        .arg("--")
        .arg(text)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    let mut child = {
        use std::os::windows::process::CommandExt; /* creation_flags */
        std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Add-Type -AssemblyName System.Speech; \
                 $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
                 $s.Speak([string]$env:ANTITONE_SPEAK_TEXT); $s.Dispose()",
            ])
            .env("ANTITONE_SPEAK_TEXT", text)
            .creation_flags(0x08000000) /* CREATE_NO_WINDOW：不闪黑窗 */
            .spawn()
            .map_err(|e| e.to_string())?
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = text;
        return Err("speak unsupported on this platform".into());
    }
    // 保留句柄：spawn 后在线程中 wait 回收，防僵尸子进程
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// 悬浮迷你模式：窗口缩小 + 置顶（恢复时还原原位置与尺寸）
static MINI_PREV: OnceLock<std::sync::Mutex<Option<(i32, i32, u32, u32)>>> = OnceLock::new();

#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn app_is_dev() -> bool {
    cfg!(debug_assertions)
}

/// 在访达/资源管理器中显示「下载」里本应用保存的文件（save_download 产物）。
/// K4：只接受 下载目录 直接子文件、文件名须是 save_download 净化后的形态且扩展名在白名单内；
/// 默认 reveal（选中而不打开）；reveal=false 仅允许媒体/文本类，杜绝借此执行任意程序。
#[tauri::command]
fn open_path(path: String, reveal: Option<bool>, app: tauri::AppHandle) -> Result<(), String> {
    let reveal = reveal.unwrap_or(true);
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let p = std::path::Path::new(&path);
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if name.is_empty()
        || name.starts_with('.')
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err("path not allowed".into());
    }
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    const OPEN_EXT: [&str; 9] = ["mp4", "webm", "png", "jpg", "json", "csv", "txt", "wav", "pptx"];
    if !(OPEN_EXT.contains(&ext.as_str()) || (reveal && ext == "bin")) {
        return Err("path not allowed".into());
    }
    let target = dir.join(name);
    /* 父目录必须就是「下载」（防 ../ 与符号链接跳出） */
    let (Ok(cd), Ok(ct)) = (dir.canonicalize(), target.canonicalize()) else {
        return Err("file not found".into());
    };
    if ct.parent() != Some(cd.as_path()) || !ct.is_file() {
        return Err("path not allowed".into());
    }
    #[cfg(target_os = "macos")]
    {
        let mut c = std::process::Command::new("/usr/bin/open");
        if reveal {
            c.arg("-R");
        }
        c.arg(&target).spawn().map(|_| ()).map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    {
        let mut c = std::process::Command::new("explorer");
        if reveal {
            let mut a = std::ffi::OsString::from("/select,");
            a.push(target.as_os_str());
            c.arg(a);
        } else {
            c.arg(&target);
        }
        c.spawn().map(|_| ()).map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (target, reveal);
    Ok(())
}

/// 下载文件名净化：只取最后一段（防路径穿越）、仅留 [A-Za-z0-9._-]、去开头的点与连续点、限长，
/// 扩展名白名单外追加 .bin
fn sanitize_download_name(raw: &str) -> String {
    let base = raw.rsplit(|c| c == '/' || c == '\\').next().unwrap_or("");
    let mut s: String = base
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    while s.contains("..") {
        s = s.replace("..", ".");
    }
    let s = s.trim_start_matches('.').to_string();
    let (stem, ext) = match s.rfind('.') {
        Some(i) if i > 0 => (s[..i].to_string(), s[i + 1..].to_ascii_lowercase()),
        _ => (s.clone(), String::new()),
    };
    const OK_EXT: [&str; 9] = ["mp4", "webm", "png", "jpg", "json", "csv", "txt", "wav", "pptx"];
    let stem: String = if stem.is_empty() { "download".into() } else { stem.chars().take(100).collect() };
    if OK_EXT.contains(&ext.as_str()) {
        format!("{}.{}", stem, ext)
    } else if ext.is_empty() {
        format!("{}.bin", stem)
    } else {
        format!("{}_{}.bin", stem, ext.chars().take(8).collect::<String>())
    }
}

/// 保存到「下载」：前端以原始 IPC 请求体传字节（invoke('save_download', Uint8Array, {headers:{'x-filename':…}})，
/// 免 base64 膨胀）；文件名净化、重名自动加序号（name-1.ext …），返回完整路径。放映厅 MP4 / 导演观点卡 PNG 共用。
#[tauri::command]
async fn save_download(request: tauri::ipc::Request<'_>, app: tauri::AppHandle) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("save_download expects raw bytes body".into());
    };
    let raw = request
        .headers()
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("download.bin");
    /* 前端 encodeURIComponent 过：这里只做 %XX 解码（ASCII 以外字符随后被净化替换） */
    let decoded = {
        let b = raw.as_bytes();
        let mut out = Vec::with_capacity(b.len());
        let mut i = 0;
        while i < b.len() {
            /* 按字节切片再转 str：直接按下标切 &str 遇到多字节字符会 panic */
            if b[i] == b'%' && i + 2 < b.len() {
                if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
            out.push(b[i]);
            i += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    };
    let name = sanitize_download_name(&decoded);
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let (stem, ext) = match name.rfind('.') {
        Some(i) => (name[..i].to_string(), name[i..].to_string()),
        None => (name.clone(), String::new()),
    };
    let mut dest = dir.join(&name);
    let mut n = 1;
    while dest.exists() {
        if n > 999 {
            return Err("too many files with the same name".into());
        }
        dest = dir.join(format!("{}-{}{}", stem, n, ext));
        n += 1;
    }
    std::fs::write(&dest, data).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn set_mini(on: bool, app: tauri::AppHandle) -> Result<(), String> {
    let w = app.get_webview_window("main").ok_or("no main window")?;
    let cell = MINI_PREV.get_or_init(|| std::sync::Mutex::new(None));
    if on {
        /* 记录迷你前的位置与尺寸，恢复时原位还原（用户要求：恢复全屏应回到原位置） */
        if let (Ok(pos), Ok(size)) = (w.outer_position(), w.outer_size()) {
            if let Ok(mut g) = cell.lock() {
                *g = Some((pos.x, pos.y, size.width, size.height));
            }
        }
        w.set_always_on_top(true).map_err(|e| e.to_string())?;
        w.set_size(tauri::LogicalSize::new(560.0, 420.0))
            .map_err(|e| e.to_string())?;
    } else {
        w.set_always_on_top(false).map_err(|e| e.to_string())?;
        let prev = cell.lock().ok().and_then(|g| *g);
        if let Some((x, y, pw, ph)) = prev {
            let _ = w.set_size(tauri::PhysicalSize::new(pw, ph));
            let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
        } else {
            w.set_size(tauri::LogicalSize::new(1560.0, 960.0))
                .map_err(|e| e.to_string())?;
            let _ = w.center();
        }
    }
    Ok(())
}

// macOS embeds a single Info.plist symbol. Share the generated context with ACL tests.
fn yushang_app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn main() {
    /* 2026-09-23：显式安装 rustls 的 crypto provider。
       rustls 0.23 起不再自动推断 provider；若进程内未装，任何 wss:// 握手都会在
       tokio worker 上 panic（实测启动即可复现，wss 桥全废）。
       用 ring 后端（与 Cargo.toml 的 rustls features 一致）。
       已在别处装过时 install_default 返回 Err，忽略即可。 */
    let _ = rustls::crypto::ring::default_provider().install_default();
    let yushang_context = yushang_app_context();
    #[cfg(target_os = "macos")]
    let yushang_context = {
        // tauri-utils 2.9.3 将 JSON dataStoreIdentifier 错写为 Vec，而窗口需要定长数组。
        // 同一个自托管标识仍供启动窗和主窗共用，也不触碰旧版 WebKit 存储。
        const YUSHANG_WEBKIT_STORE: [u8; 16] = [
            68, 9, 191, 163, 177, 95, 73, 66, 149, 215, 225, 1, 108, 234, 140, 79,
        ];
        let mut yushang_context = yushang_context;
        for yushang_window in &mut yushang_context.config_mut().app.windows {
            if matches!(yushang_window.label.as_str(), "splash" | "main") {
                yushang_window.data_store_identifier = Some(YUSHANG_WEBKIT_STORE);
            }
        }
        yushang_context
    };
    #[cfg(unix)]
    if let Some(yushang_mode)=std::env::args().nth(1).filter(|s|matches!(s.as_str(),"--check-collector-stdin"|"--pair-collector-stdin"|"--check-local-ready")){
        let mut yushang_pair_context=yushang_context;
        yushang_pair_context.config_mut().app.windows.clear();
        let yushang_pair_app=tauri::Builder::default().build(yushang_pair_context).expect("本机设置不可用");
        // Local deployment preflight: no windows, no network or writes, no credential output.
        if yushang_mode == "--check-local-ready" {
            let Ok(yushang_cfg) = yushang_current(yushang_pair_app.handle()) else {
                eprintln!("系统凭据或本机配置不可用"); std::process::exit(2);
            };
            match yushang_local_ready(&yushang_cfg) {
                Ok(yushang_base) => { println!("local-ready {}", yushang_base); return; }
                Err((yushang_code, yushang_error)) => { eprintln!("{yushang_error}"); std::process::exit(yushang_code); }
            }
        }
        if let Err(yushang_error)=yushang_settings::yushang_pair_stdin(yushang_pair_app.handle(),yushang_mode=="--check-collector-stdin"){
            eprintln!("{}",yushang_error);std::process::exit(2);
        }
        println!("collector-pair-ok");return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(BootState(Mutex::new(None)))
        .manage(SseState(Mutex::new(None)))
        .manage(WsState::default())
        .setup(|yushang_app| {
            yushang_catalog::yushang_catalog_start(yushang_app.handle().clone());
            yushang_market::yushang_market_start(yushang_app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            complete_boot,
            get_boot_payload,
            yushang_settings::read_config,
            yushang_settings::write_config,
            http_request,
            http_bytes,
            sse_start,
            sse_stop,
            ws_start,
            ws_send,
            ws_stop,
            open_url,
            store_append_many,
            store_read_tail,
            store_read_range,
            store_meta_write,
            store_meta_read,
            notify,
            speak,
            set_mini,
            app_version,
            yushang_updates::yushang_desktop_update,
            yushang_catalog::yushang_catalog,
            yushang_market::yushang_market_session,
            yushang_experience::yushang_experience,
            app_is_dev,
            open_path,
            save_download
        ])
        .build(yushang_context)
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                yushang_market::yushang_release_on_exit(app);
            }
        });
}

#[cfg(unix)]
fn yushang_local_ready(yushang_cfg: &yushang_settings::YushangSettings) -> Result<&str, (i32, &'static str)> {
    if yushang_cfg.yushang_market_selected() {
        return Err((4, "当前主服务不是自建采集端"));
    }
    if yushang_cfg.yushang_public["push"]["enabled"] == true {
        return Err((3, "个人自动推送已开启"));
    }
    let yushang_base = yushang_cfg.yushang_get("newshub", "base_url");
    if !yushang_url(yushang_base).is_ok_and(|yushang_endpoint| yushang_settings::yushang_is_loopback(&yushang_endpoint)
        && yushang_endpoint.path() == "/" && yushang_endpoint.query().is_none())
        || !yushang_cfg.yushang_key("newshub").is_some_and(yushang_settings::yushang_data_key)
    { return Err((4, "本机采集端尚未配对")); }
    Ok(yushang_base)
}

#[cfg(test)]
mod yushang_native_acl_tests {
    #[test]
    fn yushang_desktop_commands_are_scoped_to_their_windows() {
        use tauri::ipc::Origin;

        let mut yushang_context: tauri::Context<tauri::Wry> = super::yushang_app_context();
        let yushang_acl = yushang_context.runtime_authority_mut();
        let yushang_remote = Origin::Remote { url: "https://example.invalid/".parse().unwrap() };
        for (yushang_command, yushang_allowed, yushang_denied) in [
            ("complete_boot", "splash", "main"),
            ("read_config", "main", "splash"),
            ("yushang_desktop_update", "main", "splash"),
            ("yushang_catalog", "main", "splash"),
            ("yushang_market_session", "main", "splash"),
            ("yushang_experience", "main", "splash"),
            ("write_config", "main", "splash"),
            ("open_url", "main", "splash"),
        ] {
            assert!(yushang_acl.resolve_access(yushang_command, yushang_allowed, yushang_allowed, &Origin::Local).is_some(), "{yushang_command} must be allowed in {yushang_allowed}");
            assert!(yushang_acl.resolve_access(yushang_command, yushang_denied, yushang_denied, &Origin::Local).is_none(), "{yushang_command} must be denied in {yushang_denied}");
            assert!(yushang_acl.resolve_access(yushang_command, yushang_allowed, yushang_allowed, &yushang_remote).is_none(), "{yushang_command} must be denied on a remote origin");
        }
        for yushang_window in ["main", "splash"] {
            assert!(yushang_acl.resolve_access("yushang_collector_manage", yushang_window, yushang_window, &Origin::Local).is_none());
        }
    }
}

#[cfg(test)]
mod yushang_http_tests {
    use super::*;
    use serde_json::{json, Value};

    const YUSHANG_FIXTURE_ID: &str = "dddddddddddddddddddddddddddddddd";
    const YUSHANG_FIXTURE_KEY: &str = "independent-news-fixture-key";

    fn yushang_accept_fixture(yushang_listener: &std::net::TcpListener) -> (std::net::TcpStream, String) {
        let yushang_deadline = std::time::Instant::now() + Duration::from_secs(4);
        let mut yushang_conn = loop {
            match yushang_listener.accept() {
                Ok((yushang_conn, _)) => break yushang_conn,
                Err(yushang_err) if yushang_err.kind() == std::io::ErrorKind::WouldBlock && std::time::Instant::now() < yushang_deadline => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(yushang_err) => panic!("isolated fixture did not receive a request: {yushang_err}"),
            }
        };
        yushang_conn.set_nonblocking(false).unwrap();
        yushang_conn.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut yushang_received = Vec::new();
        let mut yushang_buf = [0; 1024];
        while !yushang_received.ends_with(b"\r\n\r\n") && yushang_received.len() < 8192 {
            let yushang_len = yushang_conn.read(&mut yushang_buf).unwrap();
            assert_ne!(yushang_len, 0);
            yushang_received.extend_from_slice(&yushang_buf[..yushang_len]);
        }
        (yushang_conn, String::from_utf8(yushang_received).unwrap())
    }

    fn yushang_fixture_reply(mut yushang_conn: std::net::TcpStream, yushang_status: &str, yushang_headers: &str, yushang_body: &str) {
        write!(yushang_conn, "HTTP/1.1 {yushang_status}\r\n{yushang_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{yushang_body}", yushang_body.len()).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn yushang_local_preflight_requires_the_local_instance_to_be_the_active_primary() {
        let yushang_local = json!({"base_url":"http://127.0.0.1:8101","api_key":format!("att_{}", "a".repeat(64))});
        let yushang_self = yushang_settings::YushangSettings::yushang_fixture(json!({"newshub":yushang_local}));
        assert_eq!(yushang_local_ready(&yushang_self), Ok("http://127.0.0.1:8101"));
        let mut yushang_market = yushang_settings::YushangSettings::yushang_fixture(json!({"newshub":yushang_local,
            "yushang_provider":{"id":"alpha","api_key":"market-fixture-key"}}));
        assert_eq!(yushang_local_ready(&yushang_market), Err((4, "当前主服务不是自建采集端")));
        yushang_market.yushang_public["yushang_provider"] = json!({"id":"retired"});
        assert_eq!(yushang_local_ready(&yushang_market), Err((4, "当前主服务不是自建采集端")));
    }

    #[test]
    fn yushang_market_response_redacts_address_and_credentials_before_the_renderer() {
        let yushang_settings = yushang_settings::YushangSettings::yushang_fixture(json!({
            "newshub":{"api_key":"self-fixture-key"},
            "ai":{"base_url":"https://model.example.invalid","api_key":"model+fixture-key"},
            "yushang_provider":{"id":"alpha","api_key":"market-fixture-key"}
        }));
        let yushang_body = br#"{"title":"good","links":["https://ALPHA.market-fixture.invalid/a","HTTPS://alph\u0061.market-fixture.invalid/b","https://alpha%2Emarket-fixture.invalid/b"],"keys":["market-fixture-key","\u0073elf-fixture-key","model%2bfixture-key","ats_fixture_only_token"]}"#;
        let yushang_reply = yushang_provider_response(yushang_body, "alpha.market-fixture.invalid", &yushang_settings, Some("ats_fixture_only_token")).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&yushang_reply).unwrap(), json!({
            "title":"good", "links":["https://[redacted]/a","HTTPS://[redacted]/b","[redacted]"],
            "keys":vec!["[redacted]";4],
        }));
        assert!(yushang_provider_response(b"event: update\n\ndata: some-token\n\n", "alpha.market-fixture.invalid", &yushang_settings, None).is_err());
        assert!(yushang_require_direct(reqwest::StatusCode::FOUND).is_err());
    }

    #[test]
    fn yushang_market_local_scope_cannot_be_forwarded_as_business_data() {
        let yushang_settings = yushang_settings::YushangSettings::yushang_fixture(json!({
            "yushang_provider":{"id":"signal-provider","api_key":"market-fixture-key"}
        }));
        let yushang_scope = yushang_settings.yushang_provider_scope().unwrap();
        let yushang_url = "https://signal-provider.antitone-provider.invalid/v1/signals/rules";
        let yushang_payload = format!(r#"{{"name":"\u{:04x}{}"}}"#, yushang_scope.as_bytes()[0], &yushang_scope[1..]);
        tauri::async_runtime::block_on(async {
            assert_eq!(yushang_send_http(&yushang_settings, "POST", yushang_url, &[], Some(yushang_payload), None).await.unwrap_err(), "本地市场分区不能用于网络请求");
            assert!(yushang_http_target(&yushang_settings, &format!("https://signal-provider.antitone-provider.invalid/v1/news?q={yushang_scope}"), &reqwest::Method::GET).is_err());
        });
    }

    #[test]
    fn yushang_news_http_dispatch_never_redirects_and_redacts_every_saved_credential() {
        // 完全独立的随机端口及内存配置；不访问 Tauri 配置、系统凭据或日常实例。
        let yushang_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        yushang_listener.set_nonblocking(true).unwrap();
        let yushang_base = format!("http://{}", yushang_listener.local_addr().unwrap());
        let yushang_other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        yushang_other.set_nonblocking(true).unwrap();
        let yushang_other_address = yushang_other.local_addr().unwrap();
        let yushang_settings = yushang_settings::YushangSettings::yushang_fixture(json!({
            "newshub":{"base_url":"https://primary.example.invalid","api_key":"primary-fixture-key"},
            "ai":{"base_url":"https://model.example.invalid","api_key":"model+fixture-key"},
            "push":{"platform":"wecom","url":"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=bot-fixture-token"},
            "yushang_services":[
                {"id":YUSHANG_FIXTURE_ID,"name":"读接口测试","enabled":true,"base_url":yushang_base,"api_key":YUSHANG_FIXTURE_KEY},
                {"id":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","name":"禁用测试","enabled":false,"base_url":format!("http://{yushang_other_address}"),"api_key":"disabled-fixture-key"}
            ]
        }));
        let yushang_server = std::thread::spawn(move || {
            let (yushang_conn, yushang_request) = yushang_accept_fixture(&yushang_listener);
            let yushang_request = yushang_request.to_ascii_lowercase();
            assert!(yushang_request.starts_with("get /v1/news?limit=1 http/1.1\r\n"));
            assert!(yushang_request.contains(&format!("\r\nx-api-key: {YUSHANG_FIXTURE_KEY}\r\n")));
            assert!(!yushang_request.contains("foreign-fixture-key"));
            assert!(!yushang_request.contains("primary-fixture-key"));
            let yushang_body = r#"{"title":"正常标题","data":["independent-news-fixture-key","\u0070rimary-fixture-key","model%2Bfixture-key","disabled-fixture-key","bot-fixture-token"]}"#;
            yushang_fixture_reply(yushang_conn, "200 OK", "Content-Type: application/json\r\n", yushang_body);
            let (yushang_conn, yushang_request) = yushang_accept_fixture(&yushang_listener);
            assert!(yushang_request.starts_with("GET /v1/stories/test-id HTTP/1.1\r\n"));
            yushang_fixture_reply(yushang_conn, "302 Found", &format!("Location: http://{yushang_other_address}/v1/news\r\n"), YUSHANG_FIXTURE_KEY);
            let (yushang_conn, yushang_request) = yushang_accept_fixture(&yushang_listener);
            assert!(yushang_request.starts_with("GET /v1/news/article_id HTTP/1.1\r\n"));
            yushang_fixture_reply(yushang_conn, "401 Unauthorized", "", YUSHANG_FIXTURE_KEY);
        });
        tauri::async_runtime::block_on(async {
            let yushang_headers = ["X-API-Key", "Authorization", "Cookie", "Accept"].map(|yushang_name| (yushang_name.into(), "foreign-fixture-key".into()));
            let yushang_result = yushang_send_http(&yushang_settings, "GET", &format!("{yushang_base}/v1/news?limit=1"), &yushang_headers, None, Some(2000)).await.unwrap();
            assert_eq!(yushang_result["status"], 200);
            let yushang_json: Value = serde_json::from_str(yushang_result["body"].as_str().unwrap()).unwrap();
            assert_eq!(yushang_json, json!({"title":"正常标题","data":vec!["[redacted]";5]}));
            assert_eq!(yushang_send_http(&yushang_settings, "GET", &format!("{yushang_base}/v1/stories/test-id"), &[], None, Some(2000)).await.unwrap_err(), "端点返回重定向，请配置最终地址");
            let yushang_result = yushang_send_http(&yushang_settings, "GET", &format!("{yushang_base}/v1/news/article_id"), &[], None, Some(2000)).await.unwrap();
            assert_eq!(yushang_result, json!({"status":401,"body":""}));
            assert!(yushang_send_http(&yushang_settings, "GET", &format!("http://{yushang_other_address}/v1/news"), &[], None, Some(2000)).await.is_err());
        });
        yushang_server.join().unwrap();
        assert_eq!(yushang_other.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);
    }
}

#[cfg(test)]
mod gunzip_tests {
    use super::*;
    #[test]
    fn decode_body_handles_undeclared_gzip() {
        let json = r#"{"pages":1,"data":[{"REPORT_TYPE":"中报","TOTALOPERATEREVE":1152245550.58}]}"#;
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(json.as_bytes()).unwrap();
        let gz = enc.finish().unwrap();
        assert_eq!(&gz[..2], &[0x1f, 0x8b]);
        assert_eq!(decode_body(&gz), json);
        assert_eq!(decode_body(json.as_bytes()), json); /* 明文原样 */
        /* 魔数对但内容损坏：不 panic，按原字节走常规解码 */
        let broken = [0x1f, 0x8b, 0x08, 0x00, 0x41, 0x42];
        assert_eq!(decode_body(&broken), decode_body_raw(&broken));
    }
    fn decode_body_raw(b: &[u8]) -> String {
        match std::str::from_utf8(b) { Ok(s) => s.to_string(), Err(_) => encoding_rs::GBK.decode(b).0.into_owned() }
    }
}

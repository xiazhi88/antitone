//! Market leases exist only in process memory. All transitions and concurrent renews serialize per process.
use crate::yushang_catalog::{yushang_catalog_now, yushang_catalog_revision};
use crate::yushang_providers::{yushang_provider, YushangProvider};
use crate::yushang_settings::{yushang_current_primary, yushang_while_primary, YushangSettings};
use reqwest::{
    header::{HeaderValue, ACCEPT, CONTENT_TYPE},
    StatusCode, Url,
};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::Duration;
use tokio::{sync::Mutex, time::Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum YushangMarketStatus {
    Ok,
    Conflict,
    Expired,
    Unavailable,
    Idle,
}
impl YushangMarketStatus {
    pub(crate) fn yushang_result(self, yushang_expires: Option<u64>) -> Value {
        let yushang_status = match self {
            Self::Ok => "ok",
            Self::Conflict => "conflict",
            Self::Expired => "expired",
            Self::Unavailable => "unavailable",
            Self::Idle => "idle",
        };
        json!({"status":yushang_status,"expires_at":yushang_expires})
    }
    pub(crate) fn yushang_http(self) -> u16 {
        match self {
            Self::Conflict => 409,
            Self::Expired => 403,
            Self::Idle => 401,
            Self::Unavailable | Self::Ok => 503,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct YushangBinding {
    yushang_id: String,
    yushang_provider_id: String,
    yushang_root: Url,
    yushang_key_digest: [u8; 32],
}
impl YushangBinding {
    fn yushang_new(yushang_provider: &YushangProvider, yushang_key: &str) -> Self {
        let yushang_hash = digest::digest(&digest::SHA256, yushang_key.as_bytes());
        Self {
            yushang_id: yushang_provider.yushang_id.clone(),
            yushang_provider_id: yushang_provider.yushang_provider_id.clone(),
            yushang_root: yushang_provider.yushang_root.clone(),
            yushang_key_digest: yushang_hash.as_ref().try_into().expect("SHA256 length"),
        }
    }
}

#[derive(Clone)]
pub(crate) struct YushangLease {
    pub(crate) yushang_token: String,
    yushang_customer: String,
    yushang_expires: Option<u64>,
    yushang_deadline: Instant,
}
impl YushangLease {
    fn yushang_decode(
        yushang_value: &Value,
        yushang_started: Instant,
        yushang_previous: Option<&Self>,
    ) -> Option<Self> {
        if yushang_value["status"].as_str()? != "ok" {
            return None;
        }
        let yushang_ttl = yushang_value["ttl"].as_u64()?;
        if yushang_ttl != 90 {
            return None;
        }
        let yushang_expires = match yushang_value.get("expires_at")? {
            Value::Null => None,
            yushang_value => Some(
                yushang_value
                    .as_u64()
                    .filter(|&yushang_value| (1..=253402300799).contains(&yushang_value))?,
            ),
        };
        let yushang_token = yushang_value["token"].as_str()?;
        if !(16..=1024).contains(&yushang_token.len())
            || !yushang_token.bytes().all(|yushang_byte| {
                yushang_byte.is_ascii_alphanumeric()
                    || matches!(yushang_byte, b'-' | b'_' | b'.' | b'~' | b'+' | b'/' | b'=')
            })
        {
            return None;
        }
        let yushang_customer = yushang_value["customer_id"].as_str()?;
        if yushang_customer.is_empty()
            || yushang_customer.len() > 256
            || yushang_customer.chars().any(char::is_control)
            || yushang_previous
                .is_some_and(|yushang_old| yushang_old.yushang_customer != yushang_customer)
        {
            return None;
        }
        let yushang_deadline = yushang_started + Duration::from_secs(yushang_ttl);
        Some(Self {
            yushang_token: yushang_token.to_owned(),
            yushang_customer: yushang_customer.to_owned(),
            yushang_expires,
            yushang_deadline,
        })
    }
}

struct YushangSlot {
    yushang_epoch: u64,
    yushang_scope: String,
    yushang_lease: Option<YushangLease>,
    // A terminal reply (or an explicit release) bars subsequent implicit opens, even after
    // many business calls, switching away/back or an offline retry. Only user takeover clears it.
    yushang_block: Option<YushangMarketStatus>,
    yushang_retry: Option<Instant>,
}

#[derive(Default)]
struct YushangMarket {
    yushang_clients: HashMap<String, String>,
    yushang_slots: HashMap<YushangBinding, YushangSlot>,
}
static YUSHANG_MARKET: LazyLock<Mutex<YushangMarket>> =
    LazyLock::new(|| Mutex::new(YushangMarket::default()));

impl YushangMarket {
    fn yushang_client_id(&mut self, yushang_service: &str) -> Result<String, YushangMarketStatus> {
        if let Some(yushang_id) = self.yushang_clients.get(yushang_service) {
            return Ok(yushang_id.clone());
        }
        if self.yushang_clients.len() >= 512 {
            return Err(YushangMarketStatus::Unavailable);
        }
        let mut yushang_random = [0u8; 16];
        SystemRandom::new()
            .fill(&mut yushang_random)
            .map_err(|_| YushangMarketStatus::Unavailable)?;
        let yushang_id = format!("{:032x}", u128::from_be_bytes(yushang_random));
        self.yushang_clients
            .insert(yushang_service.to_owned(), yushang_id.clone());
        Ok(yushang_id)
    }

    fn yushang_slot(
        &mut self,
        yushang_binding: &YushangBinding,
        yushang_epoch: u64,
        yushang_scope: &str,
    ) -> Result<&mut YushangSlot, YushangMarketStatus> {
        if self.yushang_slots.len() >= 1024 && !self.yushang_slots.contains_key(yushang_binding) {
            return Err(YushangMarketStatus::Unavailable);
        }
        let yushang_slot =
            self.yushang_slots
                .entry(yushang_binding.clone())
                .or_insert(YushangSlot {
                    yushang_epoch,
                    yushang_scope: yushang_scope.to_owned(),
                    yushang_lease: None,
                    yushang_block: None,
                    yushang_retry: None,
                });
        if yushang_slot.yushang_scope != yushang_scope {
            // Only an explicit plaintext save changes this scope. It never enters a request.
            if yushang_slot.yushang_epoch != yushang_epoch {
                yushang_slot.yushang_lease = None;
            }
            yushang_slot.yushang_epoch = yushang_epoch;
            yushang_slot.yushang_scope = yushang_scope.to_owned();
            if yushang_slot.yushang_block != Some(YushangMarketStatus::Conflict) {
                yushang_slot.yushang_block = None;
            }
            yushang_slot.yushang_retry = None;
        }
        Ok(yushang_slot)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum YushangMarketAction {
    Status,
    Takeover,
    Release,
    Background,
}

fn yushang_current_authority(yushang_provider: &YushangProvider, yushang_epoch: u64) -> bool {
    yushang_provider_from_id(&yushang_provider.yushang_id).is_some_and(
        |(yushang_current, yushang_current_epoch)| {
            yushang_current_epoch == yushang_epoch
                && yushang_current.yushang_can_connect()
                && yushang_provider.yushang_same_authority(&yushang_current)
        },
    )
}
use yushang_provider as yushang_provider_from_id;

fn yushang_plan(
    yushang_slot: &mut YushangSlot,
    yushang_action: YushangMarketAction,
    yushang_now: Instant,
) -> Result<Option<&'static str>, YushangMarketStatus> {
    use YushangMarketStatus::{Idle, Unavailable};
    if yushang_action == YushangMarketAction::Release {
        yushang_slot.yushang_block = Some(Idle);
        return if yushang_slot.yushang_lease.is_some() {
            Ok(Some("release"))
        } else {
            Err(Idle)
        };
    }
    if yushang_action == YushangMarketAction::Takeover {
        return if yushang_slot.yushang_block == Some(YushangMarketStatus::Conflict) {
            Ok(Some("open"))
        } else {
            Err(yushang_slot.yushang_block.unwrap_or(Idle))
        };
    }
    if let Some(yushang_block) = yushang_slot.yushang_block {
        return Err(yushang_block);
    }
    if yushang_slot
        .yushang_retry
        .is_some_and(|yushang_retry| yushang_now < yushang_retry)
    {
        return Err(Unavailable);
    }
    if let Some(yushang_lease) = &yushang_slot.yushang_lease {
        if yushang_lease
            .yushang_expires
            .is_some_and(|yushang_expires| yushang_expires <= yushang_catalog_now())
        {
            yushang_slot.yushang_lease = None;
            yushang_slot.yushang_block = Some(YushangMarketStatus::Expired);
            Err(YushangMarketStatus::Expired)
        } else if yushang_now >= yushang_lease.yushang_deadline {
            yushang_slot.yushang_lease = None;
            yushang_slot.yushang_block = Some(YushangMarketStatus::Conflict);
            Err(YushangMarketStatus::Conflict)
        } else if yushang_now + Duration::from_secs(60) >= yushang_lease.yushang_deadline {
            Ok(Some("renew"))
        } else {
            Ok(None)
        }
    } else if yushang_action == YushangMarketAction::Background {
        Err(Idle)
    } else {
        Ok(Some("open"))
    }
}

fn yushang_session_request(
    yushang_client: &reqwest::Client,
    yushang_root: &Url,
    yushang_action: &str,
    yushang_client_id: &str,
    yushang_credential: &str,
    yushang_takeover: bool,
) -> Result<reqwest::RequestBuilder, YushangMarketStatus> {
    let mut yushang_endpoint = yushang_root.clone();
    yushang_endpoint.set_path("/v1/session");
    let (yushang_header, yushang_value) = if yushang_action == "open" {
        ("x-api-key", yushang_credential.to_owned())
    } else {
        ("authorization", format!("Bearer {yushang_credential}"))
    };
    let mut yushang_value =
        HeaderValue::from_str(&yushang_value).map_err(|_| YushangMarketStatus::Unavailable)?;
    yushang_value.set_sensitive(true);
    Ok(yushang_client.post(yushang_endpoint).header(ACCEPT, "application/json").header(CONTENT_TYPE, "application/json")
        .header(yushang_header, yushang_value).body(json!({"action":yushang_action,"client_id":yushang_client_id,"takeover":yushang_takeover}).to_string()))
}

fn yushang_session_failure(
    yushang_status: StatusCode,
    yushang_error: Option<&str>,
    yushang_has_lease: bool,
) -> Option<YushangMarketStatus> {
    use YushangMarketStatus::*;
    match yushang_status {
        StatusCode::CONFLICT => Some(Conflict),
        StatusCode::FORBIDDEN if yushang_error == Some("write_forbidden") => None,
        StatusCode::FORBIDDEN if yushang_error == Some("paused") => Some(Unavailable),
        StatusCode::FORBIDDEN => Some(Expired),
        // The provider intentionally does not disclose whether a Bearer was taken over,
        // timed out or revoked. An explicit takeover may try, but the server decides.
        StatusCode::UNAUTHORIZED => Some(if yushang_has_lease {
            Conflict
        } else {
            Unavailable
        }),
        _ => None,
    }
}

async fn yushang_session_body(yushang_response: &mut reqwest::Response) -> Option<Value> {
    let mut yushang_body = Vec::new();
    while let Some(yushang_chunk) = yushang_response.chunk().await.ok()? {
        if yushang_chunk.len() > 8192 - yushang_body.len() {
            return None;
        }
        yushang_body.extend_from_slice(&yushang_chunk);
    }
    crate::yushang_updates::yushang_parse_json(&yushang_body)
}

async fn yushang_exchange(
    yushang_request: reqwest::RequestBuilder,
    yushang_release: bool,
    yushang_previous: Option<&YushangLease>,
) -> Result<Option<YushangLease>, (YushangMarketStatus, bool)> {
    use YushangMarketStatus::Unavailable;
    let yushang_started = Instant::now();
    let mut yushang_response = yushang_request
        .send()
        .await
        .map_err(|_| (Unavailable, false))?;
    let yushang_status = yushang_response.status();
    if !yushang_status.is_success() {
        let yushang_value = if yushang_status == StatusCode::FORBIDDEN {
            yushang_session_body(&mut yushang_response).await
        } else {
            None
        };
        let yushang_error = yushang_value
            .as_ref()
            .and_then(|yushang_value| yushang_value["error"].as_str());
        return Err(yushang_session_failure(
            yushang_status,
            yushang_error,
            yushang_previous.is_some(),
        )
        .map_or((Unavailable, false), |yushang_status| {
            (yushang_status, true)
        }));
    }
    if yushang_release {
        return Ok(None);
    }
    let yushang_value = yushang_session_body(&mut yushang_response)
        .await
        .ok_or((Unavailable, false))?;
    YushangLease::yushang_decode(&yushang_value, yushang_started, yushang_previous)
        .map(Some)
        .ok_or((Unavailable, false))
}

async fn yushang_market_lease(
    yushang_provider: &YushangProvider,
    yushang_epoch: u64,
    yushang_key: &str,
    yushang_scope: &str,
    yushang_action: YushangMarketAction,
    yushang_secrets: &[String],
) -> Result<Option<YushangLease>, YushangMarketStatus> {
    use YushangMarketStatus::{Idle, Unavailable};
    let yushang_binding = YushangBinding::yushang_new(yushang_provider, yushang_key);
    let mut yushang_state = YUSHANG_MARKET.lock().await;
    let mut yushang_catalog_revision = yushang_catalog_revision();
    if !yushang_current_authority(yushang_provider, yushang_epoch) {
        return Err(Unavailable);
    }
    let yushang_client_id = yushang_state.yushang_client_id(&yushang_provider.yushang_id)?;
    let yushang_slot =
        yushang_state.yushang_slot(&yushang_binding, yushang_epoch, yushang_scope)?;
    let Some(yushang_action_name) = yushang_plan(yushang_slot, yushang_action, Instant::now())?
    else {
        return Ok(yushang_slot.yushang_lease.clone());
    };
    let yushang_key_open = yushang_action_name == "open";
    let yushang_release = yushang_action_name == "release";
    let yushang_previous = if yushang_release || yushang_action == YushangMarketAction::Takeover {
        yushang_slot.yushang_lease.take()
    } else {
        yushang_slot.yushang_lease.clone()
    };
    let yushang_auth = if yushang_key_open {
        yushang_key
    } else {
        &yushang_previous.as_ref().ok_or(Idle)?.yushang_token
    };
    let yushang_request = yushang_session_request(
        crate::yushang_client(false, false).map_err(|_| Unavailable)?,
        &yushang_provider.yushang_root,
        yushang_action_name,
        &yushang_client_id,
        yushang_auth,
        yushang_action == YushangMarketAction::Takeover,
    )?;
    let yushang_result = yushang_while_primary(
        &mut yushang_catalog_revision,
        yushang_exchange(
            yushang_request,
            yushang_release,
            (!yushang_key_open)
                .then_some(yushang_previous.as_ref())
                .flatten(),
        ),
    )
    .await;
    if !yushang_current_authority(yushang_provider, yushang_epoch) {
        return Err(Unavailable);
    }
    let yushang_result = yushang_result
        .unwrap_or(Err((Unavailable, false)))
        .and_then(|yushang_result| {
            if yushang_result
                .as_ref()
                .is_some_and(|yushang_lease| yushang_secrets.contains(&yushang_lease.yushang_token))
            {
                Err((Unavailable, true))
            } else {
                Ok(yushang_result)
            }
        });
    match yushang_result {
        Ok(yushang_lease) => {
            yushang_slot.yushang_lease = yushang_lease.clone();
            yushang_slot.yushang_retry = None;
            yushang_slot.yushang_block = if yushang_release { Some(Idle) } else { None };
            Ok(yushang_lease)
        }
        Err((yushang_status, yushang_terminal)) => {
            if yushang_release || yushang_terminal {
                yushang_slot.yushang_lease = None;
                yushang_slot.yushang_block = Some(if yushang_release {
                    Idle
                } else {
                    yushang_status
                });
            } else {
                yushang_slot.yushang_retry = Some(Instant::now() + Duration::from_secs(5));
            }
            Err(yushang_status)
        }
    }
}

pub(crate) async fn yushang_business_lease(
    yushang_settings: &YushangSettings,
    yushang_provider: &YushangProvider,
    yushang_epoch: u64,
) -> Result<YushangLease, YushangMarketStatus> {
    let yushang_key = yushang_settings
        .yushang_key_for_provider(yushang_provider, yushang_epoch)
        .ok_or(YushangMarketStatus::Unavailable)?;
    let yushang_lease = yushang_market_lease(
        yushang_provider,
        yushang_epoch,
        yushang_key,
        yushang_settings
            .yushang_provider_scope()
            .ok_or(YushangMarketStatus::Unavailable)?,
        YushangMarketAction::Status,
        &yushang_settings.yushang_secret_values(),
    )
    .await?
    .ok_or(YushangMarketStatus::Idle)?;
    if yushang_settings
        .yushang_secret_values()
        .contains(&yushang_lease.yushang_token)
    {
        return Err(YushangMarketStatus::Unavailable);
    }
    Ok(yushang_lease)
}

pub(crate) async fn yushang_business_result(
    yushang_settings: &YushangSettings,
    yushang_provider: &YushangProvider,
    yushang_epoch: u64,
    yushang_lease: &YushangLease,
    yushang_response: &mut reqwest::Response,
) {
    let yushang_status = yushang_response.status();
    if !matches!(
        yushang_status,
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::CONFLICT
    ) {
        return;
    }
    let yushang_value = if yushang_status == StatusCode::FORBIDDEN {
        yushang_session_body(yushang_response).await
    } else {
        None
    };
    let yushang_error = yushang_value
        .as_ref()
        .and_then(|yushang_value| yushang_value["error"].as_str());
    let Some(yushang_failure) = yushang_session_failure(yushang_status, yushang_error, true) else {
        return;
    };
    let Some(yushang_key) =
        yushang_settings.yushang_key_for_provider(yushang_provider, yushang_epoch)
    else {
        return;
    };
    let yushang_binding = YushangBinding::yushang_new(yushang_provider, yushang_key);
    let mut yushang_state = YUSHANG_MARKET.lock().await;
    if let Some(yushang_slot) = yushang_state.yushang_slots.get_mut(&yushang_binding) {
        if yushang_slot.yushang_epoch == yushang_epoch
            && yushang_settings.yushang_provider_scope()
                == Some(yushang_slot.yushang_scope.as_str())
            && yushang_slot
                .yushang_lease
                .as_ref()
                .is_some_and(|yushang_current| {
                    yushang_current.yushang_token == yushang_lease.yushang_token
                })
        {
            yushang_slot.yushang_lease = None;
            yushang_slot.yushang_block = Some(yushang_failure);
        }
    }
}

pub(crate) async fn yushang_while_market<F: std::future::Future>(
    yushang_provider: &YushangProvider,
    yushang_epoch: u64,
    yushang_work: F,
) -> Result<F::Output, &'static str> {
    let mut yushang_revision = yushang_catalog_revision();
    if !yushang_current_authority(yushang_provider, yushang_epoch) {
        return Err("市场服务授权已改变");
    }
    let yushang_result = yushang_while_primary(&mut yushang_revision, yushang_work).await?;
    if !yushang_current_authority(yushang_provider, yushang_epoch) {
        return Err("市场服务授权已改变");
    }
    Ok(yushang_result)
}

async fn yushang_selected_session(
    yushang_app: &tauri::AppHandle,
    yushang_action: YushangMarketAction,
) -> Result<Option<YushangLease>, YushangMarketStatus> {
    use YushangMarketStatus::{Idle, Unavailable};
    let (yushang_settings, mut yushang_revision) =
        yushang_current_primary(yushang_app).map_err(|_| Unavailable)?;
    if !yushang_settings.yushang_market_selected() {
        return Err(Idle);
    }
    let (yushang_provider, yushang_epoch) = yushang_settings
        .yushang_primary_provider()
        .ok_or(Unavailable)?;
    let yushang_key = yushang_settings
        .yushang_key_for_provider(&yushang_provider, yushang_epoch)
        .ok_or(Unavailable)?;
    yushang_while_primary(
        &mut yushang_revision,
        yushang_market_lease(
            &yushang_provider,
            yushang_epoch,
            yushang_key,
            yushang_settings
                .yushang_provider_scope()
                .ok_or(Unavailable)?,
            yushang_action,
            &yushang_settings.yushang_secret_values(),
        ),
    )
    .await
    .map_err(|_| Unavailable)?
}

// Exit is distinct from reloading a webview. Never open a session on exit; network
// failure or a hard kill is covered by the merchant's existing 90-second lease.
pub(crate) fn yushang_release_on_exit(app: &tauri::AppHandle) {
    let handle = app.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    tauri::async_runtime::spawn(async move {
        let leased = YUSHANG_MARKET.lock().await.yushang_slots.values()
            .any(|slot| slot.yushang_lease.is_some());
        if leased {
            let _ = yushang_selected_session(&handle, YushangMarketAction::Release).await;
        }
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_millis(1500));
}

pub(crate) fn yushang_market_start(yushang_app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let yushang_renewable = {
                let mut yushang_state = YUSHANG_MARKET.lock().await;
                let mut yushang_found = false;
                for yushang_slot in yushang_state.yushang_slots.values_mut() {
                    if let Some(yushang_lease) = &yushang_slot.yushang_lease {
                        if yushang_lease.yushang_deadline <= Instant::now() {
                            yushang_slot.yushang_lease = None;
                            yushang_slot.yushang_block = Some(YushangMarketStatus::Conflict);
                        } else {
                            yushang_found = true;
                        }
                    }
                }
                yushang_found
            };
            if !yushang_renewable {
                continue;
            }
            let _ = yushang_selected_session(&yushang_app, YushangMarketAction::Background).await;
        }
    });
}

#[cfg(test)]
#[path = "yushang_market_tests.rs"]
mod yushang_market_tests;

#[tauri::command]
pub(crate) async fn yushang_market_session(
    action: String,
    yushang_app: tauri::AppHandle,
) -> Result<Value, String> {
    let yushang_action = match action.as_str() {
        "status" => YushangMarketAction::Status,
        "takeover" => YushangMarketAction::Takeover,
        "release" => YushangMarketAction::Release,
        _ => return Err("未知市场会话操作".into()),
    };
    Ok(
        match yushang_selected_session(&yushang_app, yushang_action).await {
            Ok(Some(yushang_lease)) => {
                YushangMarketStatus::Ok.yushang_result(yushang_lease.yushang_expires)
            }
            Ok(None) => YushangMarketStatus::Idle.yushang_result(None),
            Err(yushang_status) => yushang_status.yushang_result(None),
        },
    )
}

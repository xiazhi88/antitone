//! Native-only trust root and an authenticated, expiring high-water catalog.
use crate::yushang_providers::{yushang_public_link, YushangProvider};
use crate::yushang_updates::{yushang_hex, yushang_parse_json};
use reqwest::header::{ACCEPT, CACHE_CONTROL, DATE};
use ring::signature;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;
use tokio::sync::watch;
use tokio::time::Instant;

const YUSHANG_CATALOG_KEY: &str = include_str!("../catalog.pub");
const YUSHANG_CATALOG_URL: &str = "https://antione.cc/services/catalog.json";
const YUSHANG_CATALOG_LIMIT: usize = 512 * 1024;
const YUSHANG_SKEW: u64 = 300;
const YUSHANG_REFRESH_INTERVAL: u64 = 300;
const YUSHANG_RETRY_INTERVAL: u64 = 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum YushangCatalogStatus {
    Ready,
    Closed,
    Offline,
    Unconfigured,
    Expired,
    Invalid,
}
impl YushangCatalogStatus {
    fn yushang_label(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Closed => "closed",
            Self::Offline => "offline",
            Self::Unconfigured => "unconfigured",
            Self::Expired => "expired",
            Self::Invalid => "invalid",
        }
    }
}

struct YushangCatalogData {
    yushang_envelope: Value,
    yushang_revision: u64,
    yushang_issued: u64,
    yushang_expires: u64,
    yushang_open: bool,
    yushang_services: Vec<YushangProvider>,
}

impl YushangCatalogData {
    fn yushang_decode(yushang_envelope: Value, yushang_key: &[u8]) -> Option<Self> {
        let yushang_payload = yushang_envelope["payload"].as_str()?;
        let yushang_sig = yushang_hex(yushang_envelope["signature"].as_str()?, 64)?;
        signature::UnparsedPublicKey::new(&signature::ED25519, yushang_key)
            .verify(yushang_payload.as_bytes(), &yushang_sig)
            .ok()?;
        let yushang_raw = yushang_parse_json(yushang_payload.as_bytes())?;
        if yushang_raw["schema"].as_str()? != "antitone.catalog/v1" {
            return None;
        }
        let yushang_revision = yushang_raw["revision"].as_u64()?;
        let yushang_issued = yushang_raw["issued_at"].as_u64()?;
        let yushang_expires = yushang_raw["expires_at"].as_u64()?;
        let yushang_open = yushang_raw["open"].as_bool()?;
        if yushang_revision == 0 || yushang_issued == 0 || yushang_expires <= yushang_issued {
            return None;
        }
        let yushang_rows = yushang_raw["services"].as_array()?;
        let mut yushang_ids = HashSet::new();
        let mut yushang_services = Vec::with_capacity(yushang_rows.len());
        if yushang_rows.len() > 512 {
            return None;
        }
        for yushang_row in yushang_rows {
            let yushang_provider = YushangProvider::yushang_decode(yushang_row)?;
            if !yushang_ids.insert(yushang_provider.yushang_id.clone()) {
                return None;
            }
            yushang_services.push(yushang_provider);
        }
        let yushang_envelope =
            json!({"payload": yushang_payload, "signature": yushang_envelope["signature"]});
        Some(Self {
            yushang_envelope,
            yushang_revision,
            yushang_issued,
            yushang_expires,
            yushang_open,
            yushang_services,
        })
    }

    fn yushang_status(&self, yushang_now: u64) -> YushangCatalogStatus {
        if self.yushang_expires <= yushang_now {
            YushangCatalogStatus::Expired
        } else if self.yushang_issued > yushang_now.saturating_add(YUSHANG_SKEW) {
            YushangCatalogStatus::Invalid
        } else if !self.yushang_open {
            YushangCatalogStatus::Closed
        } else {
            YushangCatalogStatus::Ready
        }
    }

    fn yushang_accepts(&self, yushang_next: &Self) -> bool {
        yushang_next.yushang_revision > self.yushang_revision
            && yushang_next.yushang_issued >= self.yushang_issued
            || yushang_next.yushang_revision == self.yushang_revision
                && yushang_next.yushang_envelope == self.yushang_envelope
    }
}

struct YushangCatalogClock {
    yushang_anchor: u64,
    yushang_instant: Instant,
}
impl YushangCatalogClock {
    fn yushang_new(yushang_anchor: u64) -> Self {
        Self {
            yushang_anchor,
            yushang_instant: Instant::now(),
        }
    }
    fn yushang_now(&self) -> u64 {
        self.yushang_anchor
            .saturating_add(self.yushang_instant.elapsed().as_secs())
    }
}

#[derive(Default)]
struct YushangCatalogState {
    yushang_initialized: bool,
    yushang_catalog: Option<YushangCatalogData>,
    yushang_clock: Option<YushangCatalogClock>,
    yushang_online_clock: bool,
    yushang_time_floor: u64,
    yushang_last_attempt: Option<Instant>,
    yushang_failure: Option<YushangCatalogStatus>,
    yushang_due: Option<Instant>,
    yushang_epochs: HashMap<String, u64>,
    yushang_link_hosts: HashSet<String>,
    // Keep previous in-process addresses reserved after removal, not just those of active services.
    yushang_reserved_hosts: HashSet<String>,
}

impl YushangCatalogState {
    fn yushang_now(&self) -> u64 {
        self.yushang_clock
            .as_ref()
            .map_or_else(yushang_wall, YushangCatalogClock::yushang_now)
    }

    fn yushang_ready(&self) -> Option<&YushangCatalogData> {
        self.yushang_catalog.as_ref().filter(|yushang_catalog| {
            self.yushang_failure != Some(YushangCatalogStatus::Invalid)
                && self.yushang_clock.is_some()
                && yushang_catalog.yushang_status(self.yushang_now()) == YushangCatalogStatus::Ready
        })
    }

    fn yushang_next_epochs(&self, yushang_next: &YushangCatalogData) -> HashMap<String, u64> {
        yushang_next
            .yushang_services
            .iter()
            .map(|yushang_provider| {
                let yushang_unchanged =
                    self.yushang_catalog
                        .as_ref()
                        .is_some_and(|yushang_catalog| {
                            yushang_catalog.yushang_revision == yushang_next.yushang_revision
                                || yushang_catalog.yushang_services.iter().any(|yushang_old| {
                                    yushang_old.yushang_same_binding(yushang_provider)
                                })
                        });
                let yushang_epoch = if yushang_unchanged {
                    self.yushang_epochs
                        .get(&yushang_provider.yushang_id)
                        .copied()
                        .unwrap_or(yushang_next.yushang_revision)
                } else {
                    yushang_next.yushang_revision
                };
                (yushang_provider.yushang_id.clone(), yushang_epoch)
            })
            .collect()
    }

    fn yushang_adopt(
        &mut self,
        yushang_next: YushangCatalogData,
        yushang_epochs: HashMap<String, u64>,
    ) {
        for yushang_provider in &yushang_next.yushang_services {
            self.yushang_reserved_hosts
                .insert(yushang_provider.yushang_root.host_str().unwrap().to_owned());
            self.yushang_link_hosts.extend(
                [
                    &yushang_provider.yushang_website,
                    &yushang_provider.yushang_claim_url,
                ]
                .into_iter()
                .filter_map(|yushang_url| yushang_url.host_str().map(str::to_owned)),
            );
        }
        self.yushang_epochs = yushang_epochs;
        self.yushang_catalog = Some(yushang_next);
    }

    fn yushang_status(&self) -> YushangCatalogStatus {
        if YUSHANG_CATALOG_KEY.trim().is_empty() {
            return YushangCatalogStatus::Unconfigured;
        }
        let yushang_status = self.yushang_catalog.as_ref().map(|yushang_catalog| {
            self.yushang_clock
                .as_ref()
                .map_or(YushangCatalogStatus::Invalid, |yushang_clock| {
                    yushang_catalog.yushang_status(yushang_clock.yushang_now())
                })
        });
        // Expired data is never usable, even if the last operation failed to get online.
        if yushang_status == Some(YushangCatalogStatus::Expired) {
            return YushangCatalogStatus::Expired;
        }
        if self.yushang_failure == Some(YushangCatalogStatus::Invalid) {
            return YushangCatalogStatus::Invalid;
        }
        if yushang_status == Some(YushangCatalogStatus::Closed) {
            return YushangCatalogStatus::Closed;
        }
        self.yushang_failure
            .or(yushang_status)
            .unwrap_or(YushangCatalogStatus::Offline)
    }
}

static YUSHANG_CATALOG: LazyLock<Mutex<YushangCatalogState>> =
    LazyLock::new(|| Mutex::new(YushangCatalogState::default()));
static YUSHANG_REFRESH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static YUSHANG_CATALOG_REVISION: LazyLock<watch::Sender<u64>> =
    LazyLock::new(|| watch::channel(0).0);
pub(crate) type YushangCatalogRevision = watch::Receiver<u64>;

pub(crate) fn yushang_catalog_revision() -> YushangCatalogRevision {
    YUSHANG_CATALOG_REVISION.subscribe()
}

pub(crate) fn yushang_catalog_provider(yushang_id: &str) -> Option<(YushangProvider, u64)> {
    let yushang_state = YUSHANG_CATALOG.lock().ok()?;
    let yushang_catalog = yushang_state.yushang_ready()?;
    let yushang_provider = yushang_catalog
        .yushang_services
        .iter()
        .find(|yushang_provider| yushang_provider.yushang_id == yushang_id)?;
    Some((
        yushang_provider.clone(),
        *yushang_state.yushang_epochs.get(yushang_id)?,
    ))
}

pub(crate) fn yushang_catalog_views() -> Vec<Value> {
    YUSHANG_CATALOG
        .lock()
        .ok()
        .and_then(|yushang_state| {
            Some(
                yushang_state
                    .yushang_ready()?
                    .yushang_services
                    .iter()
                    .map(YushangProvider::yushang_view)
                    .collect(),
            )
        })
        .unwrap_or_default()
}

pub(crate) fn yushang_reserved_market_host(yushang_host: &str) -> bool {
    YUSHANG_CATALOG.lock().map_or(true, |yushang_state| {
        yushang_state.yushang_reserved_hosts.contains(yushang_host)
    })
}

// True only for the exact signed URL (canonical URL object, including query and fragment).
pub(crate) fn yushang_catalog_link(yushang_url: &reqwest::Url) -> Option<bool> {
    let yushang_host = yushang_url.host_str()?.trim_end_matches('.');
    let yushang_state = YUSHANG_CATALOG.lock().ok()?;
    let yushang_current = yushang_state.yushang_catalog.as_ref()?;
    let yushang_ready = yushang_state.yushang_ready().is_some();
    if yushang_ready
        && yushang_current
            .yushang_services
            .iter()
            .any(|yushang_provider| {
                matches!(yushang_provider.yushang_status, "active" | "maintenance")
                    && [
                        &yushang_provider.yushang_website,
                        &yushang_provider.yushang_claim_url,
                    ]
                    .contains(&yushang_url)
            })
    {
        return Some(true);
    }
    yushang_state
        .yushang_link_hosts
        .contains(yushang_host)
        .then_some(false)
}

pub(crate) fn yushang_catalog_now() -> u64 {
    YUSHANG_CATALOG.lock().map_or_else(
        |_| yushang_wall(),
        |yushang_state| yushang_state.yushang_now(),
    )
}

fn yushang_wall() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

// Parse the HTTPS origin's standard IMF-fixdate. Date is never supplied by the renderer or a provider.
fn yushang_http_date(yushang_header: &str) -> Option<u64> {
    fn yushang_number(yushang_text: &str, yushang_digits: usize) -> Option<u64> {
        (yushang_text.len() == yushang_digits
            && yushang_text
                .bytes()
                .all(|yushang_byte| yushang_byte.is_ascii_digit()))
        .then(|| yushang_text.parse().ok())
        .flatten()
    }
    let yushang_parts: Vec<_> = yushang_header.split(' ').collect();
    let &[yushang_weekday, yushang_day, yushang_month, yushang_year, yushang_time, "GMT"] =
        yushang_parts.as_slice()
    else {
        return None;
    };
    let yushang_day = yushang_number(yushang_day, 2)?;
    let yushang_month = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    .iter()
    .position(|&yushang_value| yushang_value == yushang_month)?;
    let yushang_year = yushang_number(yushang_year, 4)?;
    let yushang_parts: Vec<_> = yushang_time.split(':').collect();
    let &[yushang_hour, yushang_minute, yushang_second] = yushang_parts.as_slice() else {
        return None;
    };
    let (yushang_hour, yushang_minute, yushang_second) = (
        yushang_number(yushang_hour, 2)?,
        yushang_number(yushang_minute, 2)?,
        yushang_number(yushang_second, 2)?,
    );
    let yushang_leap = |yushang_year: u64| {
        yushang_year % 4 == 0 && (yushang_year % 100 != 0 || yushang_year % 400 == 0)
    };
    let yushang_month_days = [
        31,
        if yushang_leap(yushang_year) { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if yushang_year < 1970
        || yushang_day == 0
        || yushang_day > yushang_month_days[yushang_month]
        || yushang_hour > 23
        || yushang_minute > 59
        || yushang_second > 59
    {
        return None;
    }
    let yushang_year_days: u64 = (1970..yushang_year)
        .map(|yushang_year| if yushang_leap(yushang_year) { 366 } else { 365 })
        .sum();
    let yushang_days =
        yushang_year_days + yushang_month_days[..yushang_month].iter().sum::<u64>() + yushang_day
            - 1;
    if ["Thu,", "Fri,", "Sat,", "Sun,", "Mon,", "Tue,", "Wed,"][(yushang_days % 7) as usize]
        != yushang_weekday
    {
        return None;
    }
    Some(yushang_days * 86400 + yushang_hour * 3600 + yushang_minute * 60 + yushang_second)
}

fn yushang_cache_path(yushang_app: &tauri::AppHandle) -> Option<PathBuf> {
    Some(
        yushang_app
            .path()
            .app_config_dir()
            .ok()?
            .join("market-catalog-v1.json"),
    )
}

fn yushang_load_cache(
    yushang_path: &Path,
    yushang_key: &[u8],
) -> Result<Option<(YushangCatalogData, u64, HashMap<String, u64>)>, ()> {
    let yushang_file = match std::fs::File::open(yushang_path) {
        Ok(yushang_file) => yushang_file,
        Err(yushang_error) if yushang_error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(None)
        }
        Err(_) => return Err(()),
    };
    let mut yushang_bytes = Vec::new();
    yushang_file
        .take(YUSHANG_CATALOG_LIMIT as u64 + 32768)
        .read_to_end(&mut yushang_bytes)
        .map_err(|_| ())?;
    if yushang_bytes.len() >= YUSHANG_CATALOG_LIMIT + 32768 {
        return Err(());
    }
    let yushang_cache = yushang_parse_json(&yushang_bytes).ok_or(())?;
    let yushang_catalog =
        YushangCatalogData::yushang_decode(yushang_cache["envelope"].clone(), yushang_key)
            .ok_or(())?;
    let yushang_seen = yushang_cache["seen_at"].as_u64().ok_or(())?;
    if yushang_seen.saturating_add(YUSHANG_SKEW) < yushang_catalog.yushang_issued {
        return Err(());
    }
    let mut yushang_epochs = HashMap::new();
    for yushang_provider in &yushang_catalog.yushang_services {
        let yushang_epoch = yushang_cache["epochs"][&yushang_provider.yushang_id]
            .as_u64()
            .filter(|yushang_epoch| (1..=yushang_catalog.yushang_revision).contains(yushang_epoch))
            .ok_or(())?;
        yushang_epochs.insert(yushang_provider.yushang_id.clone(), yushang_epoch);
    }
    Ok(Some((yushang_catalog, yushang_seen, yushang_epochs)))
}

fn yushang_save_cache(
    yushang_path: &Path,
    yushang_catalog: &YushangCatalogData,
    yushang_seen: u64,
    yushang_epochs: &HashMap<String, u64>,
) -> std::io::Result<()> {
    use ring::rand::{SecureRandom, SystemRandom};
    let yushang_parent = yushang_path
        .parent()
        .ok_or_else(|| std::io::Error::other("catalog directory unavailable"))?;
    std::fs::create_dir_all(yushang_parent)?;
    let mut yushang_nonce = [0u8; 12];
    SystemRandom::new()
        .fill(&mut yushang_nonce)
        .map_err(|_| std::io::Error::other("catalog staging unavailable"))?;
    let yushang_nonce: String = yushang_nonce
        .iter()
        .map(|yushang_byte| format!("{yushang_byte:02x}"))
        .collect();
    let yushang_temp = yushang_path.with_extension(format!("{yushang_nonce}.tmp"));
    let mut yushang_options = std::fs::OpenOptions::new();
    yushang_options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        yushang_options.mode(0o600);
    }
    let mut yushang_file = yushang_options.open(&yushang_temp)?;
    let yushang_written = yushang_file.write_all(json!({"envelope":yushang_catalog.yushang_envelope,"seen_at":yushang_seen,"epochs":yushang_epochs}).to_string().as_bytes())
        .and_then(|_| yushang_file.sync_all());
    drop(yushang_file);
    let yushang_written =
        yushang_written.and_then(|_| std::fs::rename(&yushang_temp, yushang_path));
    if yushang_written.is_err() {
        let _ = std::fs::remove_file(yushang_temp);
    }
    yushang_written
}

pub(crate) fn yushang_catalog_init(yushang_app: &tauri::AppHandle) {
    let Ok(mut yushang_state) = YUSHANG_CATALOG.lock() else {
        return;
    };
    if yushang_state.yushang_initialized {
        return;
    }
    yushang_state.yushang_initialized = true;
    if YUSHANG_CATALOG_KEY.trim().is_empty() {
        return;
    }
    let Some(yushang_key) = yushang_hex(YUSHANG_CATALOG_KEY.trim(), 32) else {
        yushang_state.yushang_failure = Some(YushangCatalogStatus::Invalid);
        return;
    };
    match yushang_cache_path(yushang_app)
        .ok_or(())
        .and_then(|yushang_path| yushang_load_cache(&yushang_path, &yushang_key))
    {
        Ok(Some((yushang_cached, yushang_seen, yushang_epochs))) => {
            // A reset wall clock must not make an expired cache usable again. Preserve its
            // signed revision even when clock confidence is lost, until a fresh HTTPS Date arrives.
            yushang_state.yushang_time_floor = yushang_seen;
            let yushang_wall = yushang_wall();
            if yushang_wall >= yushang_seen {
                yushang_state.yushang_clock = Some(YushangCatalogClock::yushang_new(yushang_wall));
            }
            yushang_state.yushang_adopt(yushang_cached, yushang_epochs);
        }
        Ok(None) => (),
        Err(()) => yushang_state.yushang_failure = Some(YushangCatalogStatus::Invalid),
    }
}

async fn yushang_fetch(
    yushang_key: &[u8],
) -> Result<(YushangCatalogData, u64), YushangCatalogStatus> {
    use YushangCatalogStatus::{Invalid, Offline};
    let yushang_endpoint = yushang_public_link(YUSHANG_CATALOG_URL).ok_or(Invalid)?;
    let mut yushang_response = crate::yushang_client(false, false)
        .map_err(|_| Offline)?
        .get(yushang_endpoint)
        .header(reqwest::header::USER_AGENT, "Antitone-Catalog/1")
        .header(ACCEPT, "application/json")
        .header(CACHE_CONTROL, "no-cache, no-store")
        .send()
        .await
        .map_err(|_| Offline)?;
    if yushang_response.status().is_redirection() {
        return Err(Invalid);
    }
    if yushang_response.status() != reqwest::StatusCode::OK {
        return Err(Offline);
    }
    let yushang_now = yushang_response
        .headers()
        .get(DATE)
        .and_then(|yushang_date| yushang_date.to_str().ok())
        .and_then(yushang_http_date)
        .ok_or(Invalid)?;
    let mut yushang_body = Vec::new();
    while let Some(yushang_chunk) = yushang_response.chunk().await.map_err(|_| Offline)? {
        if yushang_chunk.len() > YUSHANG_CATALOG_LIMIT - yushang_body.len() {
            return Err(Invalid);
        }
        yushang_body.extend_from_slice(&yushang_chunk);
    }
    let yushang_data = yushang_parse_json(&yushang_body)
        .and_then(|yushang_value| YushangCatalogData::yushang_decode(yushang_value, yushang_key))
        .ok_or(Invalid)?;
    Ok((yushang_data, yushang_now))
}

async fn yushang_refresh_catalog(yushang_app: &tauri::AppHandle, yushang_force: bool) {
    let Some(yushang_key) = yushang_hex(YUSHANG_CATALOG_KEY.trim(), 32) else {
        return;
    };
    let yushang_requested = Instant::now();
    let _yushang_refresh = YUSHANG_REFRESH.lock().await;
    if YUSHANG_CATALOG.lock().map_or(true, |yushang_state| {
        if yushang_force {
            yushang_state
                .yushang_last_attempt
                .is_some_and(|yushang_last| yushang_last >= yushang_requested)
        } else {
            yushang_state
                .yushang_due
                .is_some_and(|yushang_due| yushang_due > Instant::now())
        }
    }) {
        return;
    }
    let yushang_started = Instant::now();
    let yushang_result = yushang_fetch(&yushang_key).await;
    let Ok(mut yushang_state) = YUSHANG_CATALOG.lock() else {
        return;
    };
    yushang_state.yushang_last_attempt = Some(yushang_started);
    let yushang_result = yushang_result.and_then(|(yushang_next, yushang_date)| {
        use YushangCatalogStatus::{Expired, Invalid, Offline};
        if yushang_state
            .yushang_catalog
            .as_ref()
            .is_some_and(|yushang_previous| !yushang_previous.yushang_accepts(&yushang_next))
        {
            return Err(Invalid);
        }
        // Calibrate against a direct HTTPS response, but do not roll back time within a run.
        // A clock derived solely from disk/wall time is replaceable on the first real fetch.
        let yushang_date = if yushang_state.yushang_online_clock {
            yushang_date.max(yushang_state.yushang_now())
        } else {
            yushang_date.max(yushang_state.yushang_time_floor)
        };
        let yushang_status = yushang_next.yushang_status(yushang_date);
        if yushang_status == Invalid {
            return Err(Invalid);
        }
        let yushang_path = yushang_cache_path(yushang_app).ok_or(Offline)?;
        let yushang_epochs = yushang_state.yushang_next_epochs(&yushang_next);
        let yushang_persisted =
            yushang_save_cache(&yushang_path, &yushang_next, yushang_date, &yushang_epochs).is_ok();
        let yushang_changed =
            yushang_state
                .yushang_catalog
                .as_ref()
                .is_none_or(|yushang_previous| {
                    yushang_previous.yushang_revision != yushang_next.yushang_revision
                });
        let yushang_next_due = yushang_next
            .yushang_expires
            .saturating_sub(yushang_date)
            .saturating_sub(30)
            .clamp(5, YUSHANG_REFRESH_INTERVAL);
        yushang_state.yushang_adopt(yushang_next, yushang_epochs);
        yushang_state.yushang_clock = Some(YushangCatalogClock::yushang_new(yushang_date));
        yushang_state.yushang_online_clock = true;
        yushang_state.yushang_time_floor = yushang_date;
        if yushang_changed {
            YUSHANG_CATALOG_REVISION.send_modify(|yushang_revision| {
                *yushang_revision = yushang_revision.wrapping_add(1)
            });
        }
        if !yushang_persisted {
            Err(Invalid)
        } else if yushang_status == Expired {
            Err(Expired)
        } else {
            Ok(yushang_next_due)
        }
    });
    let yushang_delay = match yushang_result {
        Ok(yushang_delay) => {
            yushang_state.yushang_failure = None;
            yushang_delay
        }
        Err(yushang_failure) => {
            if yushang_failure == YushangCatalogStatus::Invalid
                && yushang_state.yushang_failure != Some(yushang_failure)
            {
                YUSHANG_CATALOG_REVISION.send_modify(|yushang_revision| {
                    *yushang_revision = yushang_revision.wrapping_add(1)
                });
            }
            if yushang_state.yushang_failure != Some(YushangCatalogStatus::Invalid)
                || yushang_failure != YushangCatalogStatus::Offline
            {
                yushang_state.yushang_failure = Some(yushang_failure);
            }
            YUSHANG_RETRY_INTERVAL
        }
    };
    yushang_state.yushang_due = Some(Instant::now() + Duration::from_secs(yushang_delay));
}

pub(crate) fn yushang_catalog_start(yushang_app: tauri::AppHandle) {
    // Startup only loads the local file; self-hosted sessions do not poll the official origin.
    yushang_catalog_init(&yushang_app);
}

#[cfg(test)]
#[path = "yushang_catalog_tests.rs"]
mod yushang_catalog_tests;

#[tauri::command]
pub(crate) async fn yushang_catalog(refresh: bool, yushang_app: tauri::AppHandle) -> Value {
    yushang_catalog_init(&yushang_app);
    yushang_refresh_catalog(&yushang_app, refresh).await;
    let yushang_status = YUSHANG_CATALOG
        .lock()
        .map_or(YushangCatalogStatus::Invalid, |yushang_state| {
            yushang_state.yushang_status()
        });
    json!({"status":yushang_status.yushang_label(), "services":yushang_catalog_views()})
}

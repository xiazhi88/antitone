//! Independent, release-gated opt-in. No collector/model credentials or settings are read.
use reqwest::redirect::Policy;
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;
use tokio::sync::watch;

const YUSHANG_ENDPOINT: &str = "https://antione.cc/experience/v1/summary";
const YUSHANG_SCHEMA: &str = "antitone.experience/v1";
const YUSHANG_POLICY: &str = "experience-v1";
const YUSHANG_STATE_FILE: &str = "yushang-experience-v1.json";
const YUSHANG_COUNTS: &[&str] = &[
    "launch",
    "connect_attempt",
    "connect_ok",
    "news_ok",
    "news_error",
    "news_fast",
    "news_medium",
    "news_slow",
    "astock_ok",
    "astock_error",
    "market_open",
    "view_radar",
    "view_loom",
    "view_gravity",
    "view_weather",
    "view_picker",
    "view_stock",
    "unclean_exit",
];

struct YushangExperienceState {
    yushang_revision: watch::Sender<u64>,
    yushang_blocked: bool,
    yushang_in_flight: bool,
}

static YUSHANG_EXPERIENCE_STATE: LazyLock<Mutex<YushangExperienceState>> = LazyLock::new(|| {
    Mutex::new(YushangExperienceState {
        yushang_revision: watch::channel(0).0,
        yushang_blocked: false,
        yushang_in_flight: false,
    })
});

struct YushangExperienceFlight;
impl Drop for YushangExperienceFlight {
    fn drop(&mut self) {
        if let Ok(mut yushang_state) = YUSHANG_EXPERIENCE_STATE.lock() {
            yushang_state.yushang_in_flight = false;
        }
    }
}

fn yushang_config() -> Option<&'static str> {
    // Compile-time release switch. An unconfigured or debug build does not even probe the endpoint.
    let yushang_storage = option_env!("YUSHANG_EXPERIENCE_STORAGE_REGION")?.trim();
    (cfg!(not(debug_assertions))
        && option_env!("YUSHANG_EXPERIENCE_RELEASE_POLICY") == Some(YUSHANG_POLICY)
        && matches!(std::env::consts::OS, "macos" | "windows" | "linux")
        && !yushang_storage.is_empty()
        && yushang_storage.chars().count() <= 80
        && !yushang_storage.chars().any(char::is_control))
    .then_some(yushang_storage)
}

fn yushang_random() -> Option<String> {
    let mut yushang_bytes = [0u8; 16];
    SystemRandom::new().fill(&mut yushang_bytes).ok()?;
    Some(
        yushang_bytes
            .iter()
            .map(|yushang_byte| format!("{yushang_byte:02x}"))
            .collect::<Vec<_>>()
            .join(""),
    )
}

fn yushang_calendar() -> Option<(u64, u64)> {
    let yushang_now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some((yushang_now, yushang_now.checked_add(8 * 3600)? / 86400))
}

fn yushang_date(mut yushang_days: u64) -> String {
    let mut yushang_year = 1970;
    loop {
        let yushang_leap =
            yushang_year % 4 == 0 && (yushang_year % 100 != 0 || yushang_year % 400 == 0);
        let yushang_year_days = if yushang_leap { 366 } else { 365 };
        if yushang_days >= yushang_year_days {
            yushang_days -= yushang_year_days;
            yushang_year += 1;
            if yushang_year > 9999 {
                return String::new();
            }
            continue;
        }
        for (yushang_month, yushang_length) in [
            31,
            if yushang_leap { 29 } else { 28 },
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
        ]
        .into_iter()
        .enumerate()
        {
            if yushang_days < yushang_length {
                return format!(
                    "{yushang_year:04}-{:02}-{:02}",
                    yushang_month + 1,
                    yushang_days + 1
                );
            }
            yushang_days -= yushang_length;
        }
    }
}

fn yushang_read(yushang_path: &Path) -> Result<Value, ()> {
    let yushang_file = match File::open(yushang_path) {
        Ok(yushang_file) => yushang_file,
        Err(yushang_error) if yushang_error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({}))
        }
        Err(_) => return Err(()),
    };
    let mut yushang_data = Vec::new();
    yushang_file
        .take(16385)
        .read_to_end(&mut yushang_data)
        .map_err(|_| ())?;
    if yushang_data.len() > 16384 {
        return Err(());
    }
    serde_json::from_slice::<Value>(&yushang_data)
        .ok()
        .filter(Value::is_object)
        .ok_or(())
}

fn yushang_write(yushang_path: &Path, yushang_data: &Value) -> Result<(), ()> {
    let yushang_parent = yushang_path.parent().ok_or(())?;
    fs::create_dir_all(yushang_parent).map_err(|_| ())?;
    let yushang_stage = yushang_path.with_extension("tmp");
    let mut yushang_options = OpenOptions::new();
    yushang_options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        yushang_options.mode(0o600);
    }
    let mut yushang_file = yushang_options.open(&yushang_stage).map_err(|_| ())?;
    let yushang_bytes = serde_json::to_vec(yushang_data).map_err(|_| ())?;
    yushang_file
        .write_all(&yushang_bytes)
        .and_then(|_| yushang_file.sync_all())
        .map_err(|_| ())?;
    drop(yushang_file);
    fs::rename(&yushang_stage, yushang_path).map_err(|_| ())
}

fn yushang_hex(yushang_value: &Value) -> Option<&str> {
    yushang_value.as_str().filter(|yushang_id| {
        yushang_id.len() == 32
            && yushang_id
                .bytes()
                .all(|yushang_byte| matches!(yushang_byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

fn yushang_refresh_months(yushang_data: &mut Value, yushang_day: u64) -> Option<bool> {
    let yushang_today = yushang_date(yushang_day);
    let yushang_month = yushang_today.get(..7)?;
    let yushang_oldest = yushang_date(yushang_day.saturating_sub(34));
    let yushang_min = yushang_oldest.get(..7)?;
    let yushang_months = yushang_data["months"].as_object_mut()?;
    let yushang_len = yushang_months.len();
    yushang_months.retain(|yushang_key, yushang_id| {
        yushang_key.len() == 7
            && (yushang_min..=yushang_month).contains(&yushang_key.as_str())
            && yushang_hex(yushang_id).is_some()
    });
    let mut yushang_changed = yushang_len != yushang_months.len();
    if !yushang_months.contains_key(yushang_month) {
        yushang_months.insert(yushang_month.into(), json!(yushang_random()?));
        yushang_changed = true;
    }
    let yushang_recent = yushang_data["recent"].as_array_mut()?;
    let yushang_old_len = yushang_recent.len();
    yushang_recent.retain(|yushang_item| {
        yushang_item["summary"]["date"]
            .as_str()
            .is_some_and(|yushang_date| yushang_date >= yushang_oldest.as_str())
    });
    Some(yushang_changed || yushang_old_len != yushang_recent.len())
}

fn yushang_status(
    yushang_state: Option<&Value>,
    yushang_message: &str,
    yushang_region: Option<&str>,
) -> Value {
    let mut yushang_result = json!({
        "enabled": yushang_state.is_some(), "status": yushang_message,
        "configured": yushang_region.is_some(), "storage_region": yushang_region,
        "version": env!("CARGO_PKG_VERSION"), "platform": std::env::consts::OS,
    });
    if let Some(yushang_data) = yushang_state {
        yushang_result["consent_stamp"] = yushang_data["consent_stamp"].clone();
        yushang_result["months"] = yushang_data["months"].clone();
        yushang_result["recent"] = yushang_data["recent"].clone();
    }
    yushang_result
}

fn yushang_payload(
    yushang_data: &Value,
    yushang_summary: Option<Value>,
    yushang_day: u64,
) -> Option<Value> {
    let yushang_summary = yushang_summary?;
    let yushang_keys = yushang_summary.as_object()?;
    if yushang_keys.len() != 4
        || yushang_summary["active"].as_bool() != Some(true)
        || yushang_summary["seq"].as_u64() != Some(1)
    {
        return None;
    }
    let yushang_date = yushang_summary["date"].as_str()?;
    if !(1..=3).any(|yushang_offset| yushang_date == yushang_date_at(yushang_day, yushang_offset)) {
        return None;
    }
    let yushang_counts = yushang_summary["counts"].as_object()?;
    if yushang_counts.len() > YUSHANG_COUNTS.len()
        || yushang_counts.iter().any(|(yushang_key, yushang_count)| {
            !YUSHANG_COUNTS.contains(&yushang_key.as_str())
                || !yushang_count
                    .as_u64()
                    .is_some_and(|yushang_count| (1..=1000).contains(&yushang_count))
        })
    {
        return None;
    }
    let yushang_month_id = yushang_hex(&yushang_data["months"][yushang_date.get(..7)?])?;
    Some(json!({
        "schema": YUSHANG_SCHEMA, "month_id": yushang_month_id, "date": yushang_date,
        "version": env!("CARGO_PKG_VERSION"), "platform": std::env::consts::OS,
        "seq": 1, "active": true, "counts": yushang_counts,
    }))
}

fn yushang_date_at(yushang_day: u64, yushang_offset: u64) -> String {
    yushang_date(yushang_day.saturating_sub(yushang_offset))
}

async fn yushang_post(yushang_payload: &Value) -> bool {
    let Ok(yushang_client) = reqwest::Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .https_only(true)
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .build()
    else {
        return false;
    };
    let Ok(mut yushang_response) = yushang_client
        .post(YUSHANG_ENDPOINT)
        .header(reqwest::header::USER_AGENT, "Antitone-Experience/1")
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(yushang_payload.to_string())
        .send()
        .await
    else {
        return false;
    };
    if yushang_response.status() != reqwest::StatusCode::OK {
        return false;
    }
    let mut yushang_body = Vec::new();
    loop {
        match yushang_response.chunk().await {
            Ok(Some(yushang_chunk)) if yushang_body.len() + yushang_chunk.len() <= 256 => {
                yushang_body.extend(&yushang_chunk)
            }
            Ok(None) => break,
            _ => return false,
        }
    }
    serde_json::from_slice::<Value>(&yushang_body)
        .is_ok_and(|yushang_reply| yushang_reply == json!({"ok": true}))
}

#[tauri::command]
pub async fn yushang_experience(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    action: String,
    summary: Option<Value>,
) -> Value {
    let yushang_region = yushang_config();
    if window.label() != "main"
        || !matches!(action.as_str(), "enable" | "disable" | "state" | "submit")
    {
        return yushang_status(None, "off", yushang_region);
    }
    if action != "disable" && yushang_region.is_none() {
        // A later unconfigured *release* loses old consent; debug builds do not touch it.
        if action == "state" && cfg!(not(debug_assertions)) {
            if let (Ok(yushang_path), Ok(mut yushang_guard)) =
                (app.path().app_config_dir(), YUSHANG_EXPERIENCE_STATE.lock())
            {
                let yushang_path = yushang_path.join(YUSHANG_STATE_FILE);
                if yushang_read(&yushang_path)
                    .is_ok_and(|yushang_data| yushang_data["enabled"].as_bool() == Some(true))
                {
                    yushang_guard.yushang_blocked = true;
                    if yushang_write(&yushang_path, &json!({"enabled": false})).is_err() {
                        return yushang_status(None, "offline", None);
                    }
                }
            }
        }
        return yushang_status(None, "unconfigured", None);
    }
    let Ok(yushang_path) = app
        .path()
        .app_config_dir()
        .map(|yushang_path| yushang_path.join(YUSHANG_STATE_FILE))
    else {
        return yushang_status(None, "offline", yushang_region);
    };
    let Some((yushang_now, yushang_day)) = yushang_calendar() else {
        return yushang_status(None, "offline", yushang_region);
    };
    let (yushang_payload, yushang_stamp, mut yushang_revision, _yushang_flight) = {
        let Ok(mut yushang_guard) = YUSHANG_EXPERIENCE_STATE.lock() else {
            return yushang_status(None, "offline", yushang_region);
        };
        if action == "disable" {
            yushang_guard.yushang_blocked = true;
            yushang_guard
                .yushang_revision
                .send_modify(|yushang_value| *yushang_value = yushang_value.wrapping_add(1));
            return yushang_status(
                None,
                if yushang_write(&yushang_path, &json!({"enabled": false})).is_ok() {
                    "off"
                } else {
                    "offline"
                },
                yushang_region,
            );
        }
        let yushang_policy = json!({"id": YUSHANG_POLICY, "region": yushang_region});
        let mut yushang_data = match yushang_read(&yushang_path) {
            Ok(yushang_data) => yushang_data,
            Err(_) if action == "enable" => json!({}),
            Err(_) => return yushang_status(None, "offline", yushang_region),
        };
        let yushang_enabled = !yushang_guard.yushang_blocked
            && yushang_data["enabled"].as_bool() == Some(true)
            && yushang_data["policy"] == yushang_policy
            && yushang_hex(&yushang_data["consent_stamp"]).is_some();
        let yushang_new = action == "enable" && !yushang_enabled;
        if yushang_new {
            let Some(yushang_stamp) = yushang_random() else {
                return yushang_status(None, "offline", yushang_region);
            };
            yushang_data = json!({"enabled": true, "policy": yushang_policy, "consent_stamp": yushang_stamp, "months": {}, "recent": []});
        } else if !yushang_enabled {
            // A disclosure change invalidates prior consent and purges its local identifiers.
            if !yushang_guard.yushang_blocked && yushang_data["enabled"].as_bool() == Some(true) {
                yushang_guard.yushang_blocked = true;
                if yushang_write(&yushang_path, &json!({"enabled": false})).is_err() {
                    return yushang_status(None, "offline", yushang_region);
                }
            }
            return yushang_status(None, "off", yushang_region);
        }
        let Some(yushang_changed) = yushang_refresh_months(&mut yushang_data, yushang_day) else {
            return yushang_status(None, "offline", yushang_region);
        };
        if (yushang_new || yushang_changed) && yushang_write(&yushang_path, &yushang_data).is_err()
        {
            return yushang_status(None, "offline", yushang_region);
        }
        if yushang_new {
            yushang_guard.yushang_blocked = false;
            yushang_guard
                .yushang_revision
                .send_modify(|yushang_value| *yushang_value = yushang_value.wrapping_add(1));
        }
        if action != "submit" {
            return yushang_status(Some(&yushang_data), "ok", yushang_region);
        }
        if yushang_guard.yushang_in_flight {
            return yushang_status(Some(&yushang_data), "offline", yushang_region);
        }
        let Some(yushang_payload) = yushang_payload(&yushang_data, summary, yushang_day) else {
            return yushang_status(Some(&yushang_data), "offline", yushang_region);
        };
        if yushang_data["recent"]
            .as_array()
            .is_some_and(|yushang_records| {
                yushang_records.iter().any(|yushang_record| {
                    yushang_record["summary"]["date"] == yushang_payload["date"]
                })
            })
        {
            return yushang_status(Some(&yushang_data), "ok", yushang_region);
        }
        yushang_guard.yushang_in_flight = true;
        (
            yushang_payload,
            yushang_data["consent_stamp"].clone(),
            yushang_guard.yushang_revision.subscribe(),
            YushangExperienceFlight,
        )
    };
    let yushang_ok = {
        use futures_util::future::{select, Either};
        if yushang_revision.has_changed().unwrap_or(true) {
            return yushang_status(None, "off", yushang_region);
        }
        let yushang_revoke = std::pin::pin!(yushang_revision.changed());
        let yushang_request = std::pin::pin!(yushang_post(&yushang_payload));
        match select(yushang_revoke, yushang_request).await {
            Either::Left(_) => return yushang_status(None, "off", yushang_region),
            Either::Right((yushang_ok, _)) => yushang_ok,
        }
    };
    let Ok(yushang_guard) = YUSHANG_EXPERIENCE_STATE.lock() else {
        return yushang_status(None, "offline", yushang_region);
    };
    if yushang_guard.yushang_blocked || yushang_revision.has_changed().unwrap_or(true) {
        return yushang_status(None, "off", yushang_region);
    }
    let Ok(mut yushang_data) = yushang_read(&yushang_path) else {
        return yushang_status(None, "offline", yushang_region);
    };
    if yushang_data["enabled"].as_bool() != Some(true)
        || yushang_data["consent_stamp"] != yushang_stamp
    {
        return yushang_status(None, "off", yushang_region);
    }
    if !yushang_ok {
        return yushang_status(Some(&yushang_data), "offline", yushang_region);
    }
    let Some(yushang_recent) = yushang_data["recent"].as_array_mut() else {
        return yushang_status(None, "offline", yushang_region);
    };
    yushang_recent.insert(
        0,
        json!({"sent_at": yushang_now, "summary": yushang_payload}),
    );
    yushang_recent.truncate(5);
    let yushang_saved = yushang_write(&yushang_path, &yushang_data).is_ok();
    yushang_status(
        Some(&yushang_data),
        if yushang_saved { "ok" } else { "offline" },
        yushang_region,
    )
}

#[cfg(test)]
mod yushang_tests {
    use super::*;

    #[test]
    fn yushang_calendar_and_rotation() {
        assert_eq!(yushang_date(0), "1970-01-01");
        assert_eq!(yushang_date(19782), "2024-02-29");
        assert_eq!(yushang_date(19783), "2024-03-01");
        let mut yushang_data = json!({"months":{}, "recent":[]});
        assert_eq!(yushang_refresh_months(&mut yushang_data, 19782), Some(true));
        let yushang_old = yushang_data["months"]["2024-02"].clone();
        assert_eq!(yushang_refresh_months(&mut yushang_data, 19783), Some(true));
        assert_ne!(yushang_data["months"]["2024-03"], yushang_old);
        assert_eq!(yushang_data["months"]["2024-02"], yushang_old);
    }

    #[test]
    fn yushang_summary_accepts_only_daily_aggregate() {
        let yushang_data = json!({"months":{"2024-02":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}});
        let yushang_draft =
            json!({"date":"2024-02-29","seq":1,"active":true,"counts":{"view_radar":1}});
        let yushang_result =
            yushang_payload(&yushang_data, Some(yushang_draft.clone()), 19783).unwrap();
        assert_eq!(
            yushang_result["month_id"],
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        );
        assert!(yushang_payload(&yushang_data, Some(yushang_draft.clone()), 19786).is_none());
        let mut yushang_sensitive = yushang_draft;
        yushang_sensitive["counts"]["holdings"] = json!(1);
        assert!(yushang_payload(&yushang_data, Some(yushang_sensitive), 19783).is_none());
    }
}

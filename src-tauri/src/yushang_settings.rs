use crate::yushang_providers::{yushang_market_address, yushang_provider, yushang_provider_id, yushang_provider_views, YushangProvider, YUSHANG_UNAVAILABLE_PROVIDER};
use crate::yushang_vault;
use reqwest::Url;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::Manager;

pub const YUSHANG_DEFAULT_COLLECTOR: &str = "http://127.0.0.1:8101";
pub const YUSHANG_SAVED_KEY: &str = "__pulse_selfhosted_saved_key__";
pub const YUSHANG_SAVED_WEBHOOK: &str = "__pulse_selfhosted_saved_webhook__";
const YUSHANG_PUSH_KINDS: &[&str] = &[
    "watch", "price", "research", "briefing", "flash", "pre", "midday", "post", "close", "major",
    "sector", "calendar", "holding", "watchlist", "industry", "chain", "intel", "pct", "tp", "sl",
    "move", "limit", "common", "weight", "dayloss", "drawdown", "taskfail", "offline",
];
const YUSHANG_PUSH_PLATFORMS: [YushangWebhookPlatform; 3] = [
    YushangWebhookPlatform::Wecom,
    YushangWebhookPlatform::Feishu,
    YushangWebhookPlatform::Dingtalk,
];
const YUSHANG_DEFAULT_PUSH_KINDS: &[&str] = &["watch", "briefing", "flash"];
const YUSHANG_DEFAULT_PUSH_CLOCK: &str = "00:00";
const YUSHANG_LIMIT: usize = 1024 * 1024;
const YUSHANG_VAULT_LIMIT: usize = 2560;
const YUSHANG_SERVICE_LIMIT: usize = 5;
static YUSHANG_SETTINGS_LOCK: Mutex<()> = Mutex::new(());
static YUSHANG_PRIMARY_REVISION: std::sync::LazyLock<tokio::sync::watch::Sender<u64>> =
    std::sync::LazyLock::new(|| tokio::sync::watch::channel(0).0);
pub(crate) type YushangPrimaryRevision = tokio::sync::watch::Receiver<u64>;
pub(crate) const YUSHANG_PRIMARY_CHANGED: &str = "主服务已切换，请重新请求";

pub(crate) async fn yushang_while_primary<F: std::future::Future>(
    yushang_revision: &mut YushangPrimaryRevision,
    yushang_work: F,
) -> Result<F::Output, &'static str> {
    use futures_util::future::{select, Either};
    if yushang_revision.has_changed().unwrap_or(true) { return Err(YUSHANG_PRIMARY_CHANGED); }
    let yushang_result = {
        let yushang_changed = std::pin::pin!(yushang_revision.changed());
        let yushang_work = std::pin::pin!(yushang_work);
        match select(yushang_changed, yushang_work).await {
            Either::Left(_) => return Err(YUSHANG_PRIMARY_CHANGED),
            Either::Right((yushang_result, _)) => yushang_result,
        }
    };
    if yushang_revision.has_changed().unwrap_or(true) { return Err(YUSHANG_PRIMARY_CHANGED); }
    Ok(yushang_result)
}

pub(crate) fn yushang_primary_commit<T>(yushang_revision: &YushangPrimaryRevision, yushang_work: impl FnOnce() -> T) -> Result<T, &'static str> {
    let _yushang_lock = YUSHANG_SETTINGS_LOCK.lock().map_err(|_| "配置暂不可用")?;
    if yushang_revision.has_changed().unwrap_or(true) { return Err(YUSHANG_PRIMARY_CHANGED); }
    Ok(yushang_work())
}

pub fn yushang_url(yushang_raw: &str) -> Result<Url, &'static str> {
    let yushang_url = Url::parse(yushang_raw.trim()).map_err(|_| "端点地址无效")?;
    if !matches!(yushang_url.scheme(), "http" | "https" | "ws" | "wss")
        || yushang_url.host().is_none()
        || !yushang_url.username().is_empty()
        || yushang_url.password().is_some()
        || yushang_url.fragment().is_some()
    {
        return Err("端点地址无效");
    }
    let yushang_host = yushang_url
        .host_str()
        .unwrap_or_default()
        .trim_end_matches('.');
    // Do not route self-hosted credentials to an official or legacy domain.
    if ["antione.cc", "antitone.cc", "desicterminal.com"]
        .iter()
        .any(|yushang_old| {
            yushang_host == *yushang_old
                || yushang_host
                    .strip_suffix(*yushang_old)
                    .is_some_and(|yushang_prefix| yushang_prefix.ends_with('.'))
        })
    {
        return Err("请配置独立实例或用户自己的模型端点");
    }
    Ok(yushang_url)
}

pub fn yushang_is_loopback(yushang_url: &Url) -> bool {
    match yushang_url.host() {
        Some(url::Host::Domain(yushang_host)) => yushang_host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(yushang_ip)) => yushang_ip.is_loopback(),
        Some(url::Host::Ipv6(yushang_ip)) => yushang_ip.is_loopback(),
        _ => false,
    }
}

pub fn yushang_secret_transport(yushang_url: &Url) -> bool {
    matches!(yushang_url.scheme(), "https" | "wss") || yushang_is_loopback(yushang_url)
}

pub fn yushang_data_key(yushang_key:&str) -> bool {
    yushang_key.len()==68 && yushang_key.starts_with("att_")
        && yushang_key.as_bytes()[4..].iter().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
}

pub fn yushang_private_collector(yushang_endpoint: &Url, yushang_key:&str) -> bool {
    yushang_endpoint.scheme()=="http" && yushang_data_key(yushang_key)
        && matches!(yushang_endpoint.host(),Some(url::Host::Ipv4(yushang_ip)) if yushang_ip.is_private())
}

// Only configured self-hosted REST connections may send a data Key over HTTP.
// Model, catalog, webhook, stream and signed update transports stay separate.
pub fn yushang_http_collector_data(yushang_endpoint: &Url, yushang_key: &str) -> bool {
    if yushang_endpoint.scheme() != "http" || !yushang_data_key(yushang_key)
        || yushang_market_address(yushang_endpoint) || YushangWebhookPlatform::yushang_for_host(yushang_endpoint)
    { return false; }
    match yushang_endpoint.host() {
        Some(url::Host::Domain(yushang_host)) => {
            let yushang_name = yushang_host.trim_end_matches('.');
            !yushang_name.is_empty() && yushang_name != "localhost" && !yushang_name.ends_with(".localhost")
                && yushang_name.split('.').all(|yushang_part| !yushang_part.is_empty() && yushang_part.len() <= 63
                    && !yushang_part.starts_with('-') && !yushang_part.ends_with('-')
                    && yushang_part.bytes().all(|yushang_char| yushang_char.is_ascii_alphanumeric() || yushang_char == b'-'))
        }
        Some(url::Host::Ipv4(yushang_ip)) => yushang_ip_allowed(yushang_ip.into())
            && (yushang_ip.is_private() || crate::yushang_network::yushang_public_ip(yushang_ip.into())),
        Some(url::Host::Ipv6(yushang_ip)) => yushang_ip_allowed(yushang_ip.into())
            && crate::yushang_network::yushang_public_ip(yushang_ip.into()),
        None => false,
    }
}

pub fn yushang_ip_allowed(yushang_ip: std::net::IpAddr) -> bool {
    match yushang_ip {
        std::net::IpAddr::V4(yushang_ip) => {
            let [yushang_a, yushang_b, _, _] = yushang_ip.octets();
            !yushang_ip.is_link_local()
                && !yushang_ip.is_unspecified()
                && !yushang_ip.is_multicast()
                && !yushang_ip.is_broadcast()
                && yushang_a != 0
                && !(yushang_a == 100 && (64..=127).contains(&yushang_b))
                && !matches!(
                    yushang_ip.octets(),
                    [168, 63, 129, 16]
                )
        }
        std::net::IpAddr::V6(yushang_ip) => {
            !yushang_ip.is_unspecified()
                && !yushang_ip.is_multicast()
                && (yushang_ip.segments()[0] & 0xffc0) != 0xfe80
                && yushang_ip.to_ipv4_mapped().is_none()
                && !matches!(yushang_ip.segments(), [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254])
        }
    }
}

fn yushang_base(yushang_raw: &str) -> Result<String, &'static str> {
    let yushang_url = yushang_url(yushang_raw)?;
    if yushang_raw.len() > 1024
        || !matches!(yushang_url.scheme(), "http" | "https")
        || yushang_url.query().is_some()
    {
        return Err("端点须为不含查询参数的 HTTP(S) Base URL");
    }
    let yushang_path = yushang_url.path().to_ascii_lowercase();
    if yushang_path.contains("//")
        || ["%2f", "%5c", "%2e", "%25", "%00"]
            .iter()
            .any(|yushang_bytes| yushang_path.contains(*yushang_bytes))
    {
        return Err("端点路径无效");
    }
    // Link-local, unspecified, multicast and mapped special addresses are not instance endpoints.
    if match yushang_url.host() {
        Some(url::Host::Ipv4(yushang_ip)) => !yushang_ip_allowed(yushang_ip.into()),
        Some(url::Host::Ipv6(yushang_ip)) => !yushang_ip_allowed(yushang_ip.into()),
        _ => false,
    } {
        return Err("不支持此实例地址");
    }
    Ok(yushang_url.as_str().trim_end_matches('/').into())
}

fn yushang_service_base(yushang_raw: &str) -> Result<String, &'static str> {
    let yushang_raw = yushang_raw.trim();
    let (_, yushang_rest) = yushang_raw.split_once("://").ok_or("新闻服务须使用 HTTP(S) 根地址")?;
    // 在 URL 解析前检查，避免点路径、重复斜线等被解析器折叠成根地址。
    let yushang_authority = yushang_rest.strip_suffix('/').unwrap_or(yushang_rest);
    if yushang_authority.is_empty() || yushang_authority.contains(['/', '\\', '?', '#', '@'])
        || yushang_raw.chars().any(|yushang_char| yushang_char.is_whitespace() || yushang_char.is_control())
    {
        return Err("新闻服务须使用不含路径、查询或片段的 HTTP(S) 根地址");
    }
    let yushang_base = yushang_base(yushang_raw)?;
    let yushang_endpoint = yushang_url(&yushang_base)?;
    if yushang_endpoint.scheme() == "http" {
        if matches!(yushang_endpoint.host(), Some(url::Host::Ipv4(_)))
            && yushang_raw.trim_end_matches('/') != yushang_base
        {
            return Err("HTTP 新闻服务请使用标准 IPv4 地址");
        }
        if yushang_endpoint.host_str().is_some_and(|yushang_host| yushang_host.trim_end_matches('.') == "localhost")
            && !yushang_is_loopback(&yushang_endpoint)
        {
            return Err("本机新闻服务须使用标准回环地址");
        }
    }
    Ok(yushang_base)
}

pub fn yushang_same_service_origin(yushang_left: &Url, yushang_right: &Url) -> bool {
    yushang_left.scheme() == yushang_right.scheme()
        && yushang_left.port_or_known_default() == yushang_right.port_or_known_default()
        && yushang_left.host_str().map(|yushang_host| yushang_host.trim_end_matches('.'))
            == yushang_right.host_str().map(|yushang_host| yushang_host.trim_end_matches('.'))
}

fn yushang_service_id(yushang_id: &str) -> bool {
    yushang_id.len() == 32 && yushang_id.bytes().all(|yushang_byte| {
        yushang_byte.is_ascii_digit() || (b'a'..=b'f').contains(&yushang_byte)
    })
}

fn yushang_service_key_format(yushang_key: &str) -> bool {
    !yushang_key.is_empty() && yushang_key.len() <= 1024
        && yushang_key.bytes().all(|yushang_byte| yushang_byte.is_ascii_graphic())
        && yushang_key != YUSHANG_SAVED_KEY
        && !yushang_webhook_placeholder(yushang_key)
}

pub(crate) fn yushang_webhook_placeholder(yushang_target: &str) -> bool {
    yushang_target == YUSHANG_SAVED_WEBHOOK
        || YushangWebhookPlatform::yushang_extra_placeholder(yushang_target).is_some()
}

fn yushang_webhook_tokens(yushang_url: &Url) -> impl Iterator<Item = String> + '_ {
    // 群机器人地址本身以及认证参数都只进凭据库，不应出现在数据响应里。
    yushang_url.query_pairs().filter_map(|(yushang_name, yushang_value)| {
        (matches!(yushang_name.as_ref(), "key" | "access_token" | "sign") && !yushang_value.is_empty())
            .then(|| yushang_value.into_owned())
    }).chain(yushang_url.path().strip_prefix("/open-apis/bot/v2/hook/")
        .filter(|yushang_token| !yushang_token.is_empty()).map(str::to_owned))
}

fn yushang_webhook_matches(yushang_hook: &str, yushang_key: &str) -> bool {
    yushang_hook == yushang_key
        || yushang_url(yushang_hook).is_ok_and(|yushang_endpoint| {
            yushang_webhook_tokens(&yushang_endpoint).any(|yushang_token| yushang_token == yushang_key)
        })
}

#[derive(Clone, Default)]
pub struct YushangSettings {
    pub yushang_public: Value,
    yushang_secrets: Value,
}

impl YushangSettings {
    pub fn yushang_get(&self, yushang_section: &str, yushang_name: &str) -> &str {
        self.yushang_public[yushang_section][yushang_name]
            .as_str()
            .unwrap_or_default()
    }
    pub fn yushang_key(&self, yushang_section: &str) -> Option<&str> {
        let yushang_record = &self.yushang_secrets[yushang_section];
        if yushang_record["base_url"].as_str()? != self.yushang_get(yushang_section, "base_url") {
            return None;
        }
        yushang_record["api_key"]
            .as_str()
            .filter(|yushang_value| !yushang_value.is_empty())
    }
    fn yushang_hook(&self, yushang_slot: Option<YushangWebhookPlatform>) -> Option<&str> {
        match yushang_slot {
            None => self.yushang_secrets["push_url"].as_str(),
            Some(yushang_platform) => self.yushang_secrets["yushang_push_urls"][yushang_platform.yushang_name()].as_str(),
        }.filter(|yushang_url| !yushang_url.is_empty())
    }
    pub fn yushang_saved_webhook(&self) -> Option<(YushangWebhookPlatform, Url)> {
        let yushang_platform = YushangWebhookPlatform::yushang_from_name(self.yushang_get("push", "platform"))?;
        let yushang_url = yushang_platform.yushang_endpoint(self.yushang_hook(None)?).ok()?;
        self.yushang_check_new_hook(None, &yushang_url, self).ok()?;
        Some((yushang_platform, yushang_url))
    }
    fn yushang_push_routes(&self) -> &[Value] {
        self.yushang_public["push"]["yushang_routes"].as_array().map(Vec::as_slice).unwrap_or_default()
    }
    pub(crate) fn yushang_saved_extra_webhook(&self, yushang_platform: YushangWebhookPlatform) -> Option<Url> {
        let yushang_name = yushang_platform.yushang_name();
        if self.yushang_get("push", "platform") == yushang_name
            || self.yushang_push_routes().iter().filter(|yushang_route| yushang_route["platform"].as_str() == Some(yushang_name)).count() != 1
        {
            return None;
        }
        let yushang_slot = Some(yushang_platform);
        let yushang_url = yushang_platform.yushang_endpoint(self.yushang_hook(yushang_slot)?).ok()?;
        self.yushang_check_new_hook(yushang_slot, &yushang_url, self).ok()?;
        Some(yushang_url)
    }
    fn yushang_hooks(&self) -> impl Iterator<Item = (Option<YushangWebhookPlatform>, &str)> {
        std::iter::once(None).chain(YUSHANG_PUSH_PLATFORMS.into_iter().map(Some))
            .filter_map(move |yushang_slot| self.yushang_hook(yushang_slot).map(|yushang_hook| (yushang_slot, yushang_hook)))
    }
    pub fn yushang_market_selected(&self) -> bool {
        // A stale, unavailable or malformed on-disk selection is not a self-hosted selection.
        self.yushang_public.get("yushang_provider").is_some()
    }
    pub fn yushang_primary_provider(&self) -> Option<(YushangProvider, u64)> {
        let (yushang_provider, yushang_epoch) = yushang_provider(self.yushang_get("yushang_provider", "id"))?;
        yushang_provider.yushang_can_connect().then_some((yushang_provider, yushang_epoch))
    }
    fn yushang_same_provider_binding(&self, yushang_provider: &YushangProvider, yushang_epoch: u64) -> bool {
        let yushang_record = &self.yushang_secrets["yushang_provider"];
        yushang_record["id"].as_str() == Some(yushang_provider.yushang_id.as_str())
            && yushang_record["provider_id"].as_str() == Some(yushang_provider.yushang_provider_id.as_str())
            && yushang_record["base_url"].as_str() == Some(yushang_provider.yushang_root.as_str())
            && yushang_record["binding_epoch"].as_u64() == Some(yushang_epoch)
    }
    fn yushang_non_market_key(&self, yushang_key: &str) -> bool {
        self.yushang_primary_or_other_key(yushang_key)
            || self.yushang_secrets["yushang_services"].as_object().is_some_and(|yushang_records| {
                yushang_records.values().any(|yushang_record| yushang_record["api_key"].as_str() == Some(yushang_key))
            })
    }
    pub fn yushang_provider_key(&self) -> Option<&str> {
        let (yushang_provider, yushang_epoch) = self.yushang_primary_provider()?;
        self.yushang_key_for_provider(&yushang_provider, yushang_epoch)
    }
    pub(crate) fn yushang_key_for_provider(&self, yushang_provider: &YushangProvider, yushang_epoch: u64) -> Option<&str> {
        if !self.yushang_same_provider_binding(yushang_provider, yushang_epoch) { return None; }
        self.yushang_secrets["yushang_provider"]["api_key"].as_str().filter(|yushang_key| {
            yushang_service_key_format(yushang_key) && !self.yushang_non_market_key(yushang_key)
        })
    }
    pub(crate) fn yushang_provider_scope(&self) -> Option<&str> {
        let yushang_binding = &self.yushang_secrets["yushang_provider"];
        (yushang_binding["id"].as_str() == Some(self.yushang_get("yushang_provider", "id")))
            .then(|| yushang_binding["scope"].as_str().filter(|yushang_scope| yushang_service_id(yushang_scope)))
            .flatten()
    }
    pub fn yushang_services(&self) -> &[Value] {
        self.yushang_public["yushang_services"].as_array().map(Vec::as_slice).unwrap_or_default()
    }
    fn yushang_bound_service_key(&self, yushang_id: &str, yushang_base: &str) -> Option<&str> {
        let yushang_record = &self.yushang_secrets["yushang_services"][yushang_id];
        if yushang_record["base_url"].as_str()? != yushang_base {
            return None;
        }
        yushang_record["api_key"].as_str().filter(|yushang_key| yushang_service_key_format(yushang_key))
    }
    fn yushang_primary_or_other_key(&self, yushang_key: &str) -> bool {
        ["newshub", "ai"].into_iter().any(|yushang_section| {
            self.yushang_secrets[yushang_section]["api_key"].as_str() == Some(yushang_key)
        }) || self.yushang_hooks().any(|(_, yushang_hook)| yushang_webhook_matches(yushang_hook, yushang_key))
    }
    fn yushang_service(&self, yushang_id: &str, yushang_base: &str) -> Option<&Value> {
        self.yushang_services().iter().find(|yushang_service| {
            yushang_service["id"].as_str() == Some(yushang_id)
                && yushang_service["base_url"].as_str() == Some(yushang_base)
        })
    }
    fn yushang_service_key(&self, yushang_id: &str, yushang_base: &str) -> Option<&str> {
        self.yushang_service(yushang_id, yushang_base)?;
        let yushang_key = self.yushang_bound_service_key(yushang_id, yushang_base)?;
        (!self.yushang_primary_or_other_key(yushang_key)).then_some(yushang_key)
    }
    pub fn yushang_enabled_service_key(&self, yushang_id: &str, yushang_base: &str) -> Option<&str> {
        if self.yushang_service(yushang_id, yushang_base)?["enabled"].as_bool() != Some(true) {
            return None;
        }
        let yushang_key = self.yushang_service_key(yushang_id, yushang_base)?;
        if self.yushang_secrets["yushang_services"].as_object()?.iter().any(|(yushang_other_id, yushang_other)| {
            yushang_other_id != yushang_id && yushang_other["api_key"].as_str() == Some(yushang_key)
        }) {
            return None;
        }
        Some(yushang_key)
    }
    pub fn yushang_secret_values(&self) -> Vec<String> {
        let mut yushang_values = Vec::new();
        for yushang_section in ["newshub", "ai", "yushang_provider"] {
            if let Some(yushang_key) = self.yushang_secrets[yushang_section]["api_key"].as_str() {
                yushang_values.push(yushang_key.to_owned());
            }
        }
        if let Some(yushang_scope) = self.yushang_secrets["yushang_provider"]["scope"].as_str().filter(|yushang_scope| yushang_service_id(yushang_scope)) {
            yushang_values.push(yushang_scope.to_owned());
        }
        if let Some(yushang_services) = self.yushang_secrets["yushang_services"].as_object() {
            yushang_values.extend(yushang_services.values().filter_map(|yushang_service| {
                yushang_service["api_key"].as_str().map(str::to_owned)
            }));
        }
        yushang_values.extend(self.yushang_webhook_secret_values());
        if let Some(yushang_scope) = self.yushang_notify_scope() {
            yushang_values.push(yushang_scope);
        }
        yushang_values.retain(|yushang_value| !yushang_value.is_empty());
        yushang_values.sort_unstable_by(|yushang_left, yushang_right| {
            yushang_right.len().cmp(&yushang_left.len()).then_with(|| yushang_left.cmp(yushang_right))
        });
        yushang_values.dedup();
        yushang_values
    }
    pub(crate) fn yushang_webhook_secret_values(&self) -> Vec<String> {
        let mut yushang_values = Vec::new();
        for (_, yushang_hook) in self.yushang_hooks() {
            yushang_values.push(yushang_hook.to_owned());
            if let Ok(yushang_url) = yushang_url(yushang_hook) {
                yushang_values.extend(yushang_webhook_tokens(&yushang_url));
                // Retain the exact encoded spelling too: an upstream may echo just the query value.
                if let Some(yushang_query) = yushang_url.query() {
                    yushang_values.extend(yushang_query.split('&').filter_map(|yushang_pair| {
                        let (_, yushang_raw) = yushang_pair.split_once('=')?;
                        url::form_urlencoded::parse(yushang_pair.as_bytes()).next()
                            .filter(|(yushang_name, _)| matches!(yushang_name.as_ref(), "key" | "access_token" | "sign"))
                            .filter(|_| !yushang_raw.is_empty()).map(|_| yushang_raw.to_owned())
                    }));
                }
            }
        }
        yushang_values
    }
    #[cfg(test)]
    pub fn yushang_fixture(yushang_input: Value) -> Self {
        yushang_normalize(&yushang_input, &Self::default()).expect("valid test settings")
    }
    fn yushang_check_new_hook(
        &self,
        yushang_slot: Option<YushangWebhookPlatform>,
        yushang_endpoint: &Url,
        yushang_previous: &Self,
    ) -> Result<(), &'static str> {
        if ["newshub", "ai"].into_iter().any(|yushang_section| {
            yushang_url(self.yushang_get(yushang_section, "base_url")).is_ok_and(|yushang_base| {
                yushang_same_service_origin(yushang_endpoint, &yushang_base)
            })
        }) {
            return Err("群机器人地址不能与采集端或模型同源");
        }
        let mut yushang_values = vec![yushang_endpoint.as_str().to_owned()];
        yushang_values.extend(yushang_webhook_tokens(yushang_endpoint));
        let yushang_conflict = [self, yushang_previous].into_iter().any(|yushang_config| {
            let yushang_notify_scope = yushang_config.yushang_notify_scope();
            let yushang_private = [
                yushang_config.yushang_secrets["yushang_provider"]["api_key"].as_str(),
                yushang_config.yushang_secrets["yushang_provider"]["scope"].as_str(),
                yushang_notify_scope.as_deref(),
            ].into_iter().flatten().any(|yushang_value| yushang_values.iter().any(|yushang_candidate| yushang_candidate == yushang_value));
            yushang_private || yushang_values.iter().any(|yushang_value| {
                ["newshub", "ai"].into_iter().any(|yushang_name| yushang_config.yushang_secrets[yushang_name]["api_key"].as_str() == Some(yushang_value.as_str()))
                    || yushang_config.yushang_secrets["yushang_services"].as_object().is_some_and(|yushang_services| {
                        yushang_services.values().any(|yushang_service| yushang_service["api_key"].as_str() == Some(yushang_value.as_str()))
                    })
                    || yushang_config.yushang_hooks().any(|(yushang_other, yushang_hook)| {
                        (yushang_other != yushang_slot
                            || (yushang_slot.is_none() && YushangWebhookPlatform::yushang_for_endpoint(yushang_endpoint)
                                != YushangWebhookPlatform::yushang_from_name(yushang_config.yushang_get("push", "platform"))))
                            && yushang_webhook_matches(yushang_hook, yushang_value)
                    })
            })
        });
        if yushang_conflict {
            return Err("群机器人须使用独立凭据，不可在机器人槽位或服务间复用");
        }
        Ok(())
    }
    fn yushang_validate_push_public(&self, yushang_previous: &Self) -> Result<(), &'static str> {
        let mut yushang_private = self.yushang_webhook_secret_values();
        yushang_private.extend(yushang_previous.yushang_webhook_secret_values());
        for yushang_scope in [self.yushang_notify_scope(), yushang_previous.yushang_notify_scope()].into_iter().flatten() {
            if self.yushang_non_market_key(&yushang_scope)
                || self.yushang_secrets["yushang_provider"]["api_key"].as_str() == Some(yushang_scope.as_str())
            {
                return Err("本地推送分区不能用作网络凭据");
            }
            yushang_private.push(yushang_scope);
        }
        if crate::yushang_network::yushang_json_has_secret(&self.yushang_public, &yushang_private) {
            return Err("公开设置不能包含机器人凭据或本地分区");
        }
        let mut yushang_secrets = self.yushang_secret_values();
        yushang_secrets.extend(yushang_previous.yushang_secret_values());
        if self.yushang_public["push"]["yushang_prefs"]["interests"].as_array().is_some_and(|yushang_interests| {
            yushang_interests.iter().filter_map(Value::as_str).any(|yushang_interest| {
                crate::yushang_network::yushang_has_secret(yushang_interest, &yushang_secrets)
            })
        }) {
            return Err("推送关注关键词不能包含凭据");
        }
        // A collector/model key changed in the same write must not reuse a saved robot token.
        for yushang_section in ["newshub", "ai"] {
            if let Some(yushang_key) = self.yushang_key(yushang_section) {
                if yushang_previous.yushang_key(yushang_section) != Some(yushang_key)
                    && [self, yushang_previous].into_iter().any(|yushang_config| {
                        yushang_config.yushang_hooks().any(|(_, yushang_hook)| yushang_webhook_matches(yushang_hook, yushang_key))
                    })
                {
                    return Err("采集端、模型与群机器人须使用独立凭据");
                }
            }
        }
        Ok(())
    }
    /// Frontend-only storage partition, never accepted as input or used as a credential.
    pub(crate) fn yushang_notify_scope(&self) -> Option<String> {
        if self.yushang_market_selected() {
            self.yushang_provider_key()?;
            return self.yushang_provider_scope().map(str::to_owned);
        }
        let yushang_key = self.yushang_key("newshub").filter(|yushang_key| yushang_data_key(yushang_key))?;
        let mut yushang_digest = ring::digest::Context::new(&ring::digest::SHA256);
        yushang_digest.update(b"antitone/notify-scope/v1\0");
        yushang_digest.update(self.yushang_get("newshub", "base_url").as_bytes());
        yushang_digest.update(b"\0");
        yushang_digest.update(yushang_key.as_bytes());
        let yushang_digest = yushang_digest.finish();
        let yushang_bytes: [u8; 16] = yushang_digest.as_ref()[..16].try_into().ok()?;
        Some(format!("{:032x}", u128::from_be_bytes(yushang_bytes)))
    }
    fn yushang_ui_value(&self) -> Value {
        let mut yushang_cfg = self.yushang_public.clone();
        if let Some(yushang_interests) = yushang_cfg.get_mut("push").and_then(|yushang_push| yushang_push.get_mut("yushang_prefs"))
            .and_then(|yushang_prefs| yushang_prefs.get_mut("interests")).and_then(Value::as_array_mut)
        {
            let yushang_secrets = self.yushang_secret_values();
            yushang_interests.retain(|yushang_interest| {
                !crate::yushang_network::yushang_json_has_secret(yushang_interest, &yushang_secrets)
            });
        }
        yushang_cfg["yushang_providers"] = yushang_provider_views();
        yushang_cfg["yushang_notify_scope"] = json!(self.yushang_notify_scope().unwrap_or_default());
        if self.yushang_market_selected() {
            if let Some(yushang_scope) = self.yushang_provider_scope() {
                yushang_cfg["yushang_provider"]["scope"] = json!(yushang_scope);
            }
            yushang_cfg["yushang_provider"]["api_key"] = json!(if self.yushang_provider_key().is_some() {
                YUSHANG_SAVED_KEY
            } else {
                ""
            });
        }
        yushang_cfg["yushang_services"] = json!(self.yushang_services().iter().map(|yushang_service| {
            let mut yushang_view = yushang_service.clone();
            let yushang_id = yushang_service["id"].as_str().unwrap_or_default();
            let yushang_base = yushang_service["base_url"].as_str().unwrap_or_default();
            yushang_view["api_key"] = json!(if self.yushang_service_key(yushang_id, yushang_base).is_some() {
                YUSHANG_SAVED_KEY
            } else {
                ""
            });
            yushang_view
        }).collect::<Vec<_>>());
        for yushang_section in ["newshub", "ai"] {
            yushang_cfg[yushang_section]["api_key"] =
                json!(if self.yushang_key(yushang_section).is_some() {
                    YUSHANG_SAVED_KEY
                } else {
                    ""
                });
        }
        yushang_cfg["push"]["url"] = json!(if self.yushang_saved_webhook().is_some() {
            YUSHANG_SAVED_WEBHOOK
        } else {
            ""
        });
        yushang_cfg["push"]["yushang_routes"] = json!(self.yushang_push_routes().iter().map(|yushang_route| {
            let mut yushang_view = yushang_route.clone();
            let yushang_placeholder = yushang_route["platform"].as_str()
                .and_then(YushangWebhookPlatform::yushang_from_name)
                .filter(|yushang_platform| self.yushang_saved_extra_webhook(*yushang_platform).is_some())
                .map(YushangWebhookPlatform::yushang_placeholder)
                .unwrap_or_default();
            yushang_view["url"] = json!(yushang_placeholder);
            yushang_view
        }).collect::<Vec<_>>());
        yushang_cfg
    }
    fn yushang_for_ui(&self) -> String { self.yushang_ui_value().to_string() }
}

fn yushang_normalize(
    yushang_input: &Value,
    yushang_previous: &YushangSettings,
) -> Result<YushangSettings, &'static str> {
    // A selection-only recovery must not rewrite other settings or be blocked by unrelated
    // credentials. For other partial edits, retain absent sections via native placeholders.
    let yushang_entries = yushang_input.as_object().ok_or("配置必须为 JSON 对象")?;
    if yushang_previous.yushang_public.is_object()
        && yushang_entries.keys().all(|yushang_key| matches!(yushang_key.as_str(), "yushang_provider" | "yushang_providers" | "yushang_notify_scope"))
    {
        let mut yushang_next = yushang_previous.clone();
        if let Some(yushang_choice) = yushang_entries.get("yushang_provider") {
            yushang_next.yushang_public.as_object_mut().expect("settings object").remove("yushang_provider");
            if let Some(yushang_secrets) = yushang_next.yushang_secrets.as_object_mut() { yushang_secrets.remove("yushang_provider"); }
            if !yushang_reset_provider(yushang_choice) {
                yushang_normalize_provider(Some(yushang_choice), yushang_previous, true, &mut yushang_next)?;
            }
        }
        return Ok(yushang_next);
    }
    let mut yushang_merged = if yushang_previous.yushang_public.is_object() {
        yushang_previous.yushang_ui_value()
    } else { json!({}) };
    // Absence is not a request to choose self-hosted: preserve the old selection verbatim.
    yushang_merged.as_object_mut().expect("settings object").remove("yushang_provider");
    for (yushang_field, yushang_value) in yushang_entries {
        if yushang_field == "push" {
            let yushang_fields = yushang_value.as_object().ok_or("推送配置必须为 JSON 对象")?;
            if !yushang_fields.contains_key("yushang_routes") {
                if let Some(yushang_new_primary) = yushang_fields.get("platform").and_then(Value::as_str) {
                    // Reading a missing slot via IndexMut inserts null and breaks pre-v2 settings.
                    if let Some(yushang_routes) = yushang_merged.get_mut("push")
                        .and_then(|yushang_push| yushang_push.get_mut("yushang_routes"))
                        .and_then(Value::as_array_mut)
                    {
                        yushang_routes.retain(|yushang_route| yushang_route["platform"].as_str() != Some(yushang_new_primary));
                    }
                }
            }
            for (yushang_name, yushang_field_value) in yushang_fields {
                yushang_merged["push"][yushang_name] = yushang_field_value.clone();
            }
        } else {
            yushang_merged[yushang_field] = yushang_value.clone();
        }
    }
    yushang_normalize_input(&yushang_merged, yushang_previous, true, !yushang_entries.contains_key("push"))
}

fn yushang_normalize_input(
    yushang_input: &Value,
    yushang_previous: &YushangSettings,
    yushang_from_ui: bool,
    yushang_keep_push: bool,
) -> Result<YushangSettings, &'static str> {
    let yushang_obj = yushang_input.as_object().ok_or("配置必须为 JSON 对象")?;
    let mut yushang_public = json!({});
    let mut yushang_secrets = json!({});
    for yushang_field in [
        "alerts",
        "filmAuto",
        "lowMotion",
        "positions",
        "radarHl",
        "sndEvent",
        "sndUi",
        "sndType",
        "sndRadar",
        "sound",
        "topCount",
        "watchGroups",
        "watchlist",
    ] {
        if let Some(yushang_value) = yushang_obj.get(yushang_field) {
            yushang_public[yushang_field] = yushang_value.clone();
        }
    }
    for (yushang_section, yushang_default) in [("newshub", YUSHANG_DEFAULT_COLLECTOR), ("ai", "")] {
        let yushang_entry = &yushang_input[yushang_section];
        if yushang_section == "ai" && yushang_entry["mode"].as_str() == Some("cloud") {
            return Err("仅支持用户自己的模型端点");
        }
        let yushang_base_raw = yushang_entry["base_url"]
            .as_str()
            .unwrap_or_default()
            .trim();
        let yushang_base_url = if yushang_base_raw.is_empty() {
            yushang_default.into()
        } else {
            yushang_base(yushang_base_raw)?
        };
        if yushang_from_ui && yushang_url(&yushang_base_url).is_ok_and(|yushang_endpoint| yushang_market_address(&yushang_endpoint)) {
            return Err("市场服务只能通过市场选择");
        }
        let yushang_key_input = if yushang_from_ui {
            yushang_entry["api_key"].as_str().unwrap_or_default().trim()
        } else {
            ""
        };
        let yushang_key = if yushang_key_input == YUSHANG_SAVED_KEY {
            if yushang_previous.yushang_get(yushang_section, "base_url") != yushang_base_url {
                return Err("端点变更后请重新输入对应 API Key");
            }
            yushang_previous
                .yushang_key(yushang_section)
                .unwrap_or_default()
        } else {
            yushang_key_input
        };
        if !yushang_key.is_empty() {
            if yushang_key.len() > 1024
                || yushang_webhook_placeholder(yushang_key)
                || !yushang_key
                    .bytes()
                    .all(|yushang_byte| yushang_byte.is_ascii_graphic())
            {
                return Err("API Key 格式无效");
            }
            let yushang_endpoint=yushang_url(&yushang_base_url)?;
            if !yushang_secret_transport(&yushang_endpoint) && !(yushang_section=="newshub"
                && yushang_http_collector_data(&yushang_endpoint,yushang_key)
                && yushang_base_raw.trim_end_matches('/')==yushang_base_url) {
                return Err("远程模型请用 HTTPS；自建 HTTP 采集端请使用规范地址及该实例签发的访问密钥");
            }
            yushang_secrets[yushang_section] =
                json!({"base_url":yushang_base_url,"api_key":yushang_key});
        }
        yushang_public[yushang_section] = json!({"base_url":yushang_base_url});
        if yushang_section == "ai" {
            let yushang_model = yushang_entry["model"].as_str().unwrap_or_default().trim();
            if yushang_model.len() > 256 || yushang_model.chars().any(char::is_control) {
                return Err("模型名无效");
            }
            let yushang_depth = yushang_entry["depth"].as_str().unwrap_or("off");
            yushang_public["ai"]["model"] = json!(yushang_model);
            yushang_public["ai"]["depth"] = json!(if matches!(
                yushang_depth,
                "off" | "low" | "medium" | "high"
            ) {
                yushang_depth
            } else {
                "off"
            });
        }
    }
    let yushang_push = &yushang_input["push"];
    let yushang_old_push = &yushang_previous.yushang_public["push"];
    let yushang_platform = match yushang_push.get("platform") {
        None => Some(YushangWebhookPlatform::Wecom),
        Some(yushang_value) => yushang_value.as_str().and_then(YushangWebhookPlatform::yushang_from_name),
    };
    let yushang_platform_name = yushang_platform.map(YushangWebhookPlatform::yushang_name).unwrap_or_default();
    let yushang_enabled = yushang_platform.is_some() && yushang_push["enabled"].as_bool() == Some(true);
    let yushang_kinds = match yushang_push.get("kinds").or_else(|| yushang_old_push.get("kinds")) {
        Some(yushang_values) => yushang_push_kinds(yushang_values),
        None if yushang_enabled => YUSHANG_DEFAULT_PUSH_KINDS.to_vec(),
        None => Vec::new(),
    };
    let yushang_old_start = yushang_push_clock(&yushang_old_push["start"]).unwrap_or(YUSHANG_DEFAULT_PUSH_CLOCK);
    let yushang_old_end = yushang_push_clock(&yushang_old_push["end"]).unwrap_or(YUSHANG_DEFAULT_PUSH_CLOCK);
    let (yushang_start, yushang_end) = (|| {
        let yushang_start = yushang_push.get("start").map(yushang_push_clock).unwrap_or(Some(yushang_old_start))?;
        let yushang_end = yushang_push.get("end").map(yushang_push_clock).unwrap_or(Some(yushang_old_end))?;
        Some((yushang_start, yushang_end))
    })().unwrap_or((yushang_old_start, yushang_old_end));
    // 相同的时间表示全天；保留跨午夜的时段，不交换起止时间。
    yushang_public["push"] = json!({
        "enabled": yushang_enabled,
        "platform": yushang_platform_name,
        "kinds": yushang_kinds,
        "start": yushang_start,
        "end": yushang_end,
    });
    if let Some(yushang_prefs) = yushang_push.get("yushang_prefs").and_then(yushang_push_prefs) {
        yushang_public["push"]["yushang_prefs"] = yushang_prefs;
    }
    let mut yushang_settings = YushangSettings { yushang_public, yushang_secrets };
    if yushang_keep_push && yushang_old_push.is_object() {
        // Edits elsewhere must not silently erase an unusable legacy endpoint.
        yushang_settings.yushang_public["push"] = yushang_old_push.clone();
        for yushang_name in ["push_url", "yushang_push_urls"] {
            if let Some(yushang_hooks) = yushang_previous.yushang_secrets.get(yushang_name) {
                yushang_settings.yushang_secrets[yushang_name] = yushang_hooks.clone();
            }
        }
    } else {
        yushang_normalize_hooks(yushang_push, yushang_platform, yushang_previous, yushang_from_ui, &mut yushang_settings)?;
    }
    yushang_normalize_services(yushang_obj.get("yushang_services"), yushang_previous, yushang_from_ui, &mut yushang_settings)?;
    yushang_normalize_provider(yushang_obj.get("yushang_provider"), yushang_previous, yushang_from_ui, &mut yushang_settings)?;
    if yushang_from_ui {
        yushang_settings.yushang_validate_push_public(yushang_previous)?;
    }
    Ok(yushang_settings)
}

fn yushang_push_kinds(yushang_value: &Value) -> Vec<&'static str> {
    YUSHANG_PUSH_KINDS.iter().copied().filter(|&yushang_kind| {
        yushang_value.as_array().is_some_and(|yushang_items| {
            yushang_items.iter().any(|yushang_item| yushang_item.as_str() == Some(yushang_kind))
        })
    }).collect()
}

fn yushang_push_prefs(yushang_input: &Value) -> Option<Value> {
    let yushang_input = yushang_input.as_object()?;
    let mut yushang_prefs = json!({});
    for (yushang_name, yushang_choices) in [
        ("level", ["minimal", "standard", "detail"]),
        ("report", ["notice", "summary", "full"]),
    ] {
        if let Some(yushang_value) = yushang_input.get(yushang_name).and_then(Value::as_str)
            .filter(|yushang_value| yushang_choices.contains(yushang_value))
        {
            yushang_prefs[yushang_name] = json!(yushang_value);
        }
    }
    for yushang_name in ["offline", "catchup"] {
        if let Some(yushang_value) = yushang_input.get(yushang_name).and_then(Value::as_bool) {
            yushang_prefs[yushang_name] = json!(yushang_value);
        }
    }
    for (yushang_name, yushang_min, yushang_max) in [("importance", 4.0, 5.0), ("mergeMinutes", 0.0, 240.0), ("calendarMinutes", 1.0, 1440.0)] {
        if let Some(yushang_value) = yushang_input.get(yushang_name).filter(|yushang_value| {
            yushang_value.as_f64().is_some_and(|yushang_n| (yushang_min..=yushang_max).contains(&yushang_n) && yushang_n.fract() == 0.0)
        }) {
            yushang_prefs[yushang_name] = yushang_value.clone();
        }
    }
    if let Some(yushang_items) = yushang_input.get("interests").and_then(Value::as_array) {
        let yushang_interests: Vec<_> = yushang_items.iter().filter_map(Value::as_str).filter(|yushang_item| {
            !yushang_item.trim().is_empty() && yushang_item.chars().count() <= 32
                && yushang_item.chars().all(|yushang_c| yushang_c.is_alphanumeric()
                    || matches!(yushang_c, ' ' | '.' | '-' | '_' | '+' | '&'))
        }).take(20).collect();
        yushang_prefs["interests"] = json!(yushang_interests);
    }
    if let Some(yushang_input) = yushang_input.get("privacy").and_then(Value::as_object) {
        let mut yushang_privacy = json!({});
        for yushang_name in ["cost", "shares", "pnl", "account"] {
            if let Some(yushang_value) = yushang_input.get(yushang_name).and_then(Value::as_bool) {
                yushang_privacy[yushang_name] = json!(yushang_value);
            }
        }
        yushang_prefs["privacy"] = yushang_privacy;
    }
    if let Some(yushang_input) = yushang_input.get("risk").and_then(Value::as_object) {
        let mut yushang_risk = json!({});
        if let Some(yushang_mode) = yushang_input.get("mode").and_then(Value::as_str)
            .filter(|yushang_mode| matches!(*yushang_mode, "none" | "cash" | "total"))
        {
            yushang_risk["mode"] = json!(yushang_mode);
        }
        for yushang_name in ["amount", "single", "sector", "daily", "drawdown", "move"] {
            let yushang_range = if yushang_name == "amount" { 0.0..=1e12 } else { 0.1..=100.0 };
            if let Some(yushang_value) = yushang_input.get(yushang_name).filter(|yushang_value| {
                yushang_value.as_f64().is_some_and(|yushang_n| yushang_range.contains(&yushang_n))
            }) {
                yushang_risk[yushang_name] = yushang_value.clone();
            }
        }
        yushang_prefs["risk"] = yushang_risk;
    }
    Some(yushang_prefs)
}

fn yushang_normalize_hooks(
    yushang_push: &Value,
    yushang_primary: Option<YushangWebhookPlatform>,
    yushang_previous: &YushangSettings,
    yushang_from_ui: bool,
    yushang_settings: &mut YushangSettings,
) -> Result<(), &'static str> {
    if yushang_from_ui {
        let yushang_input = yushang_webhook_input(yushang_push)?;
        if yushang_input == YUSHANG_SAVED_WEBHOOK {
            if let Some((yushang_old_platform, yushang_old_url)) = yushang_previous.yushang_saved_webhook() {
                if yushang_primary == Some(yushang_old_platform) {
                    yushang_settings.yushang_secrets["push_url"] = json!(yushang_old_url.as_str());
                }
            }
        } else if !yushang_input.is_empty() {
            let yushang_url = yushang_primary.ok_or("群机器人平台无效")?.yushang_endpoint(yushang_input)?;
            yushang_settings.yushang_check_new_hook(None, &yushang_url, yushang_previous)?;
            yushang_settings.yushang_secrets["push_url"] = json!(yushang_url.as_str());
        }
    }
    let mut yushang_routes = Vec::new();
    if let Some(yushang_value) = yushang_push.get("yushang_routes") {
        let yushang_parse = || -> Result<_, &'static str> {
            let yushang_routes = yushang_value.as_array().filter(|yushang_routes| yushang_routes.len() <= 2)
                .ok_or("最多可保存 2 个附加群机器人")?;
            let mut yushang_seen = Vec::new();
            for yushang_route in yushang_routes {
                let yushang_platform = yushang_route["platform"].as_str().and_then(YushangWebhookPlatform::yushang_from_name)
                    .filter(|yushang_platform| yushang_primary.is_some() && Some(*yushang_platform) != yushang_primary && !yushang_seen.contains(yushang_platform))
                    .ok_or("附加群机器人平台无效、重复或与主机器人相同")?;
                yushang_seen.push(yushang_platform);
            }
            Ok(yushang_seen.into_iter().zip(yushang_routes))
        };
        let yushang_parsed = match yushang_parse() {
            Ok(yushang_parsed) => Some(yushang_parsed),
            Err(yushang_error) if yushang_from_ui => return Err(yushang_error),
            Err(_) => None, // 坏的附加配置不影响回读其它设置，也不发出请求。
        };
        for (yushang_platform, yushang_route) in yushang_parsed.into_iter().flatten() {
            if yushang_from_ui {
                let yushang_input = if yushang_route.get("url").is_none() && yushang_previous.yushang_saved_extra_webhook(yushang_platform).is_some() {
                    yushang_platform.yushang_placeholder()
                } else {
                    yushang_webhook_input(yushang_route)?
                };
                if !yushang_input.is_empty() {
                    let yushang_url = if yushang_input == yushang_platform.yushang_placeholder() {
                        yushang_previous.yushang_saved_extra_webhook(yushang_platform)
                            .ok_or("附加机器人凭据不可用，请重新输入对应地址")?
                    } else {
                        yushang_platform.yushang_endpoint(yushang_input)?
                    };
                    yushang_settings.yushang_check_new_hook(Some(yushang_platform), &yushang_url, yushang_previous)?;
                    yushang_settings.yushang_secrets["yushang_push_urls"][yushang_platform.yushang_name()] = json!(yushang_url.as_str());
                }
            }
            yushang_routes.push((yushang_platform, json!({"platform": yushang_platform.yushang_name(), "kinds": yushang_push_kinds(&yushang_route["kinds"])})));
        }
    }
    yushang_routes.sort_by_key(|(yushang_platform, _)| YUSHANG_PUSH_PLATFORMS.iter().position(|yushang_order| yushang_order == yushang_platform));
    yushang_settings.yushang_public["push"]["yushang_routes"] = json!(yushang_routes.into_iter().map(|(_, yushang_row)| yushang_row).collect::<Vec<_>>());
    Ok(())
}

fn yushang_webhook_input(yushang_row: &Value) -> Result<&str, &'static str> {
    yushang_row.get("url").map(|yushang_url| yushang_url.as_str().map(str::trim)
        .ok_or("群机器人地址须为字符串")).transpose().map(Option::unwrap_or_default)
}

fn yushang_reset_provider(yushang_choice: &Value) -> bool {
    yushang_choice.as_object().is_some_and(|yushang_fields| yushang_fields.is_empty())
        || yushang_choice["id"].as_str() == Some("")
}

fn yushang_normalize_provider(
    yushang_input: Option<&Value>,
    yushang_previous: &YushangSettings,
    yushang_from_ui: bool,
    yushang_settings: &mut YushangSettings,
) -> Result<(), &'static str> {
    let yushang_old_key = yushang_previous.yushang_secrets["yushang_provider"]["api_key"].as_str();
    if yushang_from_ui && (yushang_old_key.is_some_and(|yushang_key| yushang_settings.yushang_non_market_key(yushang_key))
        || yushang_previous.yushang_provider_scope().is_some_and(|yushang_scope| yushang_settings.yushang_non_market_key(yushang_scope))) {
        return Err("不可将市场服务凭据或本地分区用于自建、附加服务、模型或群机器人");
    }
    let Some(yushang_input) = yushang_input else {
        if yushang_from_ui && yushang_previous.yushang_market_selected() {
            yushang_settings.yushang_public["yushang_provider"] = yushang_previous.yushang_public["yushang_provider"].clone();
            if let Some(yushang_old) = yushang_previous.yushang_secrets.get("yushang_provider") {
                yushang_settings.yushang_secrets["yushang_provider"] = yushang_old.clone();
            }
        }
        return Ok(());
    };
    if yushang_reset_provider(yushang_input) {
        return Ok(()); // Explicit self-hosted selection drops the old market credential.
    }
    let yushang_entry = yushang_input.as_object();
    let yushang_id = yushang_input["id"].as_str();
    if !yushang_from_ui {
        // Preserve only a syntactically safe ID, even if the native catalog no longer knows it.
        // The sentinel cannot be routed; it makes malformed rows fail closed and remain editable.
        yushang_settings.yushang_public["yushang_provider"] = json!({
            "id": yushang_id.filter(|yushang_id| yushang_provider_id(yushang_id)).unwrap_or(YUSHANG_UNAVAILABLE_PROVIDER),
        });
        return Ok(());
    }
    let yushang_entry = yushang_entry.ok_or("市场主服务设置无效")?;
    // Scope is native output, never a caller-selected partition. Ignore echoed metadata.
    if yushang_entry.keys().any(|yushang_field| !matches!(yushang_field.as_str(), "id" | "api_key" | "scope")) {
        return Err("市场主服务只接受供应商 ID 与 API Key");
    }
    let yushang_id = yushang_id.ok_or("市场供应商 ID 无效")?;
    let yushang_key_input = yushang_entry.get("api_key").map(|yushang_value| {
        yushang_value.as_str().map(str::trim).ok_or("市场服务 API Key 须为字符串")
    }).transpose()?.unwrap_or_default();
    let Some((yushang_provider, yushang_epoch)) = yushang_provider(yushang_id).filter(|(yushang_entry, _)| yushang_entry.yushang_can_connect()) else {
        if yushang_previous.yushang_market_selected() && yushang_id == yushang_previous.yushang_get("yushang_provider", "id") && matches!(yushang_key_input, "" | YUSHANG_SAVED_KEY) {
            // Reading and saving other settings must not auto-select the old self-hosted service.
            yushang_settings.yushang_public["yushang_provider"] = yushang_previous.yushang_public["yushang_provider"].clone();
            if let Some(yushang_old) = yushang_previous.yushang_secrets.get("yushang_provider") {
                yushang_settings.yushang_secrets["yushang_provider"] = yushang_old.clone();
            }
            return Ok(());
        }
        return Err("此市场供应商未获主服务授权");
    };
    let yushang_key = match yushang_key_input {
        YUSHANG_SAVED_KEY => yushang_previous.yushang_key_for_provider(&yushang_provider, yushang_epoch)
            .filter(|_| yushang_previous.yushang_get("yushang_provider", "id") == yushang_id)
            .ok_or("供应商或地址已变更，或凭据已丢失，请重新输入 API Key")?,
        "" if yushang_previous.yushang_market_selected() && yushang_previous.yushang_get("yushang_provider", "id") == yushang_id
            && yushang_previous.yushang_key_for_provider(&yushang_provider, yushang_epoch).is_none() => {
            // Keep the unavailable selection visible without reusing a stale binding.
            yushang_settings.yushang_public["yushang_provider"] = json!({"id":yushang_id});
            if let Some(yushang_old) = yushang_previous.yushang_secrets.get("yushang_provider") {
                yushang_settings.yushang_secrets["yushang_provider"] = yushang_old.clone();
            }
            return Ok(());
        }
        "" => return Err("设置市场主服务须提供对应的 API Key"),
        yushang_key => yushang_key,
    };
    if !yushang_service_key_format(yushang_key) {
        return Err("市场服务 API Key 格式无效");
    }
    if yushang_previous.yushang_provider_scope() == Some(yushang_key)
        || yushang_previous.yushang_notify_scope().as_deref() == Some(yushang_key)
        || yushang_settings.yushang_non_market_key(yushang_key) || yushang_previous.yushang_non_market_key(yushang_key)
        || (yushang_old_key == Some(yushang_key) && !yushang_previous.yushang_same_provider_binding(&yushang_provider, yushang_epoch))
    {
        return Err("市场服务必须使用独立且绑定此供应商地址的 API Key");
    }
    let yushang_scope = if yushang_key_input == YUSHANG_SAVED_KEY {
        yushang_previous.yushang_secrets["yushang_provider"]["scope"].as_str()
            .filter(|yushang_scope| yushang_service_id(yushang_scope)).map(str::to_owned)
    } else { None };
    let yushang_scope = match yushang_scope {
        Some(yushang_scope) => yushang_scope,
        None => {
            use ring::rand::{SecureRandom, SystemRandom};
            let mut yushang_random = [0u8; 16];
            SystemRandom::new().fill(&mut yushang_random).map_err(|_| "无法生成市场本地分区")?;
            format!("{:032x}", u128::from_be_bytes(yushang_random))
        }
    };
    yushang_settings.yushang_public["yushang_provider"] = json!({"id":yushang_id});
    yushang_settings.yushang_secrets["yushang_provider"] = json!({"id":yushang_id,"provider_id":yushang_provider.yushang_provider_id,"base_url":yushang_provider.yushang_root.as_str(),"binding_epoch":yushang_epoch,"api_key":yushang_key,"scope":yushang_scope});
    Ok(())
}

fn yushang_normalize_services(
    yushang_input: Option<&Value>,
    yushang_previous: &YushangSettings,
    yushang_from_ui: bool,
    yushang_settings: &mut YushangSettings,
) -> Result<(), &'static str> {
    let Some(yushang_input) = yushang_input else { return Ok(()) };
    let yushang_entries = yushang_input.as_array().ok_or("附加新闻服务须为数组")?;
    if yushang_entries.len() > YUSHANG_SERVICE_LIMIT {
        return Err("最多可保存 5 个附加新闻服务");
    }
    let mut yushang_ids = std::collections::HashSet::new();
    let mut yushang_origins: Vec<Url> = ["newshub", "ai"].into_iter()
        .filter_map(|yushang_section| yushang_url(yushang_settings.yushang_get(yushang_section, "base_url")).ok())
        .collect();
    for (_, yushang_hook) in yushang_settings.yushang_hooks() {
        if let Ok(yushang_endpoint) = yushang_url(yushang_hook) {
            yushang_origins.push(yushang_endpoint);
        }
    }
    let mut yushang_public = Vec::with_capacity(yushang_entries.len());
    let mut yushang_secrets = serde_json::Map::<String, Value>::new();
    for yushang_entry in yushang_entries {
        let yushang_id = yushang_entry["id"].as_str().filter(|yushang_id| yushang_service_id(yushang_id))
            .ok_or("新闻服务 ID 须为 32 位小写十六进制")?;
        if !yushang_ids.insert(yushang_id) {
            return Err("附加新闻服务 ID 重复");
        }
        let yushang_name = yushang_entry["name"].as_str().map(str::trim).filter(|yushang_name| {
            !yushang_name.is_empty() && yushang_name.chars().count() <= 32 && !yushang_name.chars().any(char::is_control)
        }).ok_or("新闻服务名称须为 1 至 32 个字符")?;
        let yushang_base = yushang_service_base(yushang_entry["base_url"].as_str().ok_or("新闻服务缺少地址")?)?;
        let yushang_endpoint = yushang_url(&yushang_base)?;
        if yushang_market_address(&yushang_endpoint) {
            if yushang_from_ui { return Err("市场服务不能加入附加新闻服务"); }
            continue;
        }
        if yushang_origins.iter().any(|yushang_origin| yushang_same_service_origin(yushang_origin, &yushang_endpoint)) {
            return Err("新闻服务地址不能重复，也不能与主实例、模型或群机器人同源");
        }
        yushang_origins.push(yushang_endpoint.clone());
        let yushang_enabled = yushang_entry["enabled"].as_bool().ok_or("新闻服务启用状态须为布尔值")?;
        if yushang_from_ui {
            let yushang_previous_key = yushang_previous.yushang_service_key(yushang_id, &yushang_base);
            let yushang_key_input = yushang_entry.get("api_key").map(|yushang_key| {
                yushang_key.as_str().map(str::trim).ok_or("新闻服务 API Key 须为字符串")
            }).transpose()?.unwrap_or_default();
            let yushang_key = match yushang_key_input {
                YUSHANG_SAVED_KEY => yushang_previous_key.ok_or("新闻服务地址或 ID 已变更，或凭据已丢失，请重新输入 API Key")?,
                "" if !yushang_enabled => yushang_previous_key.unwrap_or_default(),
                "" => return Err("启用附加新闻服务须先保存对应的 API Key"),
                yushang_key => yushang_key,
            };
            if !yushang_key.is_empty() {
                if yushang_key.len() > 1024 {
                    return Err("新闻服务 API Key 超过 1024 字节");
                }
                if !yushang_service_key_format(yushang_key) {
                    return Err("新闻服务 API Key 格式无效");
                }
                if yushang_settings.yushang_primary_or_other_key(yushang_key)
                    || yushang_previous.yushang_primary_or_other_key(yushang_key)
                {
                    return Err("新闻服务须使用独立的 API Key，不可复用主实例、模型或群机器人凭据");
                }
                if yushang_secrets.values().any(|yushang_record| yushang_record["api_key"].as_str() == Some(yushang_key))
                    || yushang_previous.yushang_secrets["yushang_services"].as_object().is_some_and(|yushang_records| {
                        yushang_records.iter().any(|(yushang_old_id, yushang_record)| {
                            yushang_record["api_key"].as_str() == Some(yushang_key)
                                && (yushang_old_id != yushang_id || yushang_record["base_url"].as_str() != Some(&yushang_base))
                        })
                    })
                {
                    return Err("新闻服务 API Key 已绑定其他 ID 或地址，请输入该服务自己的密钥");
                }
                if !yushang_secret_transport(&yushang_endpoint) && !yushang_http_collector_data(&yushang_endpoint, yushang_key) {
                    return Err("远程模型请用 HTTPS；自建 HTTP 采集端请使用规范地址及该实例签发的访问密钥");
                }
                yushang_secrets.insert(yushang_id.to_owned(), json!({"base_url": yushang_base, "api_key": yushang_key}));
            }
        }
        yushang_public.push(json!({"id": yushang_id, "name": yushang_name, "base_url": yushang_base, "enabled": yushang_enabled}));
    }
    if !yushang_public.is_empty() {
        yushang_settings.yushang_public["yushang_services"] = json!(yushang_public);
    }
    if !yushang_secrets.is_empty() {
        yushang_settings.yushang_secrets["yushang_services"] = Value::Object(yushang_secrets);
    }
    Ok(())
}

fn yushang_push_clock(yushang_value: &Value) -> Option<&str> {
    let yushang_clock = yushang_value.as_str()?;
    let [yushang_h1, yushang_h2, b':', yushang_m1, yushang_m2] = *yushang_clock.as_bytes() else {
        return None;
    };
    (yushang_h1.is_ascii_digit() && yushang_h2.is_ascii_digit()
        && (yushang_h1 - b'0') * 10 + (yushang_h2 - b'0') < 24
        && matches!(yushang_m1, b'0'..=b'5') && yushang_m2.is_ascii_digit())
        .then_some(yushang_clock)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum YushangWebhookPlatform {
    Wecom,
    Dingtalk,
    Feishu,
}

impl YushangWebhookPlatform {
    fn yushang_from_name(yushang_platform: &str) -> Option<Self> {
        match yushang_platform {
            "wecom" => Some(Self::Wecom),
            "dingtalk" => Some(Self::Dingtalk),
            "feishu" => Some(Self::Feishu),
            _ => None,
        }
    }

    pub fn yushang_for_endpoint(yushang_url: &Url) -> Option<Self> {
        match (yushang_url.host_str()?, yushang_url.path()) {
            ("qyapi.weixin.qq.com", "/cgi-bin/webhook/send") => Some(Self::Wecom),
            ("oapi.dingtalk.com", "/robot/send") => Some(Self::Dingtalk),
            ("open.feishu.cn", yushang_path) if yushang_path.starts_with("/open-apis/bot/v2/hook/") => Some(Self::Feishu),
            _ => None,
        }
    }

    fn yushang_name(self) -> &'static str {
        match self {
            Self::Wecom => "wecom",
            Self::Feishu => "feishu",
            Self::Dingtalk => "dingtalk",
        }
    }

    pub(crate) fn yushang_placeholder(self) -> &'static str {
        match self {
            Self::Wecom => "__pulse_selfhosted_saved_webhook_wecom__",
            Self::Feishu => "__pulse_selfhosted_saved_webhook_feishu__",
            Self::Dingtalk => "__pulse_selfhosted_saved_webhook_dingtalk__",
        }
    }

    pub(crate) fn yushang_extra_placeholder(yushang_target: &str) -> Option<Self> {
        YUSHANG_PUSH_PLATFORMS.into_iter().find(|yushang_platform| yushang_platform.yushang_placeholder() == yushang_target)
    }

    pub(crate) fn yushang_for_host(yushang_url: &Url) -> bool {
        matches!(yushang_url.host_str().map(|yushang_host| yushang_host.trim_end_matches('.')),
            Some("qyapi.weixin.qq.com" | "open.feishu.cn" | "oapi.dingtalk.com"))
    }

    fn yushang_endpoint(self, yushang_raw: &str) -> Result<Url, &'static str> {
        let yushang_error = "请使用与所选平台一致的 HTTPS 群机器人地址";
        let yushang_endpoint = yushang_url(yushang_raw).map_err(|_| yushang_error)?;
        if yushang_raw.len() > YUSHANG_VAULT_LIMIT
            || yushang_endpoint.scheme() != "https"
            || yushang_endpoint.port().is_some()
            || Self::yushang_for_endpoint(&yushang_endpoint) != Some(self)
            || yushang_raw.chars().any(|yushang_char| yushang_char.is_whitespace() || yushang_char.is_control())
        {
            return Err(yushang_error);
        }
        // Do not accept normalization of dot paths, userinfo, backslashes or host aliases.
        let (_, yushang_rest) = yushang_raw.split_once("://").ok_or(yushang_error)?;
        let yushang_before_query = yushang_rest.split('?').next().ok_or(yushang_error)?;
        let (yushang_authority, yushang_path) = yushang_before_query.split_once('/').ok_or(yushang_error)?;
        let yushang_host = yushang_endpoint.host_str().ok_or(yushang_error)?;
        if (!yushang_authority.eq_ignore_ascii_case(yushang_host)
            && !yushang_authority.strip_suffix(":443").is_some_and(|yushang_host_part| yushang_host_part.eq_ignore_ascii_case(yushang_host)))
            || yushang_endpoint.path().strip_prefix('/') != Some(yushang_path)
        {
            return Err(yushang_error);
        }
        let yushang_token = |yushang_token: &str| !yushang_token.is_empty() && !yushang_webhook_placeholder(yushang_token)
            && yushang_token != YUSHANG_SAVED_KEY && yushang_token.bytes().all(|yushang_byte| {
                yushang_byte.is_ascii_alphanumeric() || matches!(yushang_byte, b'-' | b'_' | b'.' | b'~' | b'+' | b'/' | b'=')
            });
        let yushang_valid = match self {
            Self::Feishu => yushang_endpoint.query().is_none() && yushang_endpoint.path().strip_prefix("/open-apis/bot/v2/hook/")
                .is_some_and(|yushang_path| !yushang_path.contains('/') && yushang_token(yushang_path)),
            Self::Wecom => {
                let mut yushang_query = yushang_endpoint.query_pairs();
                matches!(yushang_query.next(), Some((yushang_name, yushang_value)) if yushang_name == "key" && yushang_token(&yushang_value))
                    && yushang_query.next().is_none()
            }
            Self::Dingtalk => {
                let mut yushang_access = false;
                let mut yushang_timestamp = false;
                let mut yushang_sign = false;
                for (yushang_name, yushang_value) in yushang_endpoint.query_pairs() {
                    match yushang_name.as_ref() {
                        "access_token" if !yushang_access && yushang_token(&yushang_value) => yushang_access = true,
                        "timestamp" if !yushang_timestamp && !yushang_value.is_empty() && yushang_value.bytes().all(|yushang_byte| yushang_byte.is_ascii_digit()) => yushang_timestamp = true,
                        "sign" if !yushang_sign && yushang_token(&yushang_value) => yushang_sign = true,
                        _ => return Err(yushang_error),
                    }
                }
                yushang_access && yushang_timestamp == yushang_sign
            }
        };
        yushang_valid.then_some(yushang_endpoint).ok_or(yushang_error)
    }
}

fn yushang_path(yushang_app: &tauri::AppHandle) -> Result<PathBuf, &'static str> {
    Ok(yushang_app
        .path()
        .app_config_dir()
        .map_err(|_| "配置目录不可用")?
        .join("selfhosted-settings-v1.json"))
}

fn yushang_public_from_disk(yushang_text: &str) -> Result<Value, &'static str> {
    let yushang_raw: Value = serde_json::from_str(yushang_text).map_err(|_| "配置无效")?;
    // 普通配置只提供公开字段。缺少、伪造或过期的凭据不影响条目回读；网络授权另行检查。
    Ok(yushang_normalize_input(&yushang_raw, &YushangSettings::default(), false, false)?.yushang_public)
}

fn yushang_load(yushang_path: &std::path::Path) -> Result<YushangSettings, &'static str> {
    let yushang_public = match std::fs::File::open(yushang_path) {
        Ok(yushang_file) => {
            let mut yushang_text = String::new();
            yushang_file
                .take(YUSHANG_LIMIT as u64 + 1)
                .read_to_string(&mut yushang_text)
                .map_err(|_| "读取配置失败")?;
            if yushang_text.len() > YUSHANG_LIMIT {
                return Err("配置过大");
            }
            yushang_public_from_disk(&yushang_text)?
        }
        Err(yushang_error) if yushang_error.kind() == std::io::ErrorKind::NotFound => {
            return yushang_normalize(&json!({}), &YushangSettings::default());
        }
        Err(_) => return Err("读取配置失败"),
    };
    let yushang_secrets = match yushang_vault::yushang_read()? {
        Some(yushang_data) => {
            serde_json::from_slice(&yushang_data).map_err(|_| yushang_vault::YUSHANG_VAULT_ERROR)?
        }
        None => Value::Null,
    };
    Ok(YushangSettings {
        yushang_public,
        yushang_secrets,
    })
}

// Native-only local provisioning. Never expose credentials to a webview, argv, or a settings file.
#[cfg(unix)]
pub fn yushang_pair_stdin(yushang_app: &tauri::AppHandle, yushang_check:bool) -> Result<(), &'static str> {
    use std::io::IsTerminal;
    if std::io::stdin().is_terminal(){return Err("需要本机专用管道");}
    let mut yushang_input=String::new();
    std::io::stdin().lock().take(300).read_to_string(&mut yushang_input).map_err(|_|"无法读取配对信息")?;
    let mut yushang_lines=yushang_input.lines();
    let yushang_expected=yushang_lines.next().ok_or("需要地址")?;
    let yushang_endpoint=yushang_url(yushang_expected)?;
    if !yushang_is_loopback(&yushang_endpoint) || yushang_endpoint.scheme()!="http" || yushang_endpoint.path()!="/" || yushang_endpoint.query().is_some() {return Err("只允许本机采集端");}
    let _yushang_lock=YUSHANG_SETTINGS_LOCK.lock().map_err(|_|"配置忙")?;
    let yushang_config=yushang_path(yushang_app)?;
    let mut yushang_settings=yushang_load(&yushang_config)?;
    if yushang_settings.yushang_market_selected(){return Err("请先切回自建主服务再进行本机配对");}
    if yushang_settings.yushang_get("newshub","base_url")!=yushang_expected{return Err("已保存的采集端地址不一致");}
    if !yushang_settings.yushang_secrets["newshub"].is_null(){return Err("已有凭据，不自动替换");}
    if yushang_check{return Ok(());}
    let yushang_key=yushang_lines.next().ok_or("缺少密钥")?;
    if !yushang_data_key(yushang_key)||yushang_lines.next().is_some(){return Err("配对数据格式错误");}
    if yushang_settings.yushang_hooks().any(|(_, yushang_hook)| yushang_webhook_matches(yushang_hook, yushang_key)) {
        return Err("采集端与群机器人须使用独立凭据");
    }
    if !yushang_settings.yushang_secrets.is_null()&&!yushang_settings.yushang_secrets.is_object(){return Err("原凭据格式异常");}
    yushang_settings.yushang_secrets["newshub"]=json!({"base_url":yushang_expected,"api_key":yushang_key});
    let yushang_bytes=yushang_secret_bytes(&yushang_settings.yushang_secrets)?;
    yushang_vault::yushang_write(&yushang_bytes)?;
    if yushang_load(&yushang_config)?.yushang_secrets!=yushang_settings.yushang_secrets{return Err("凭据回读不一致");}
    Ok(())
}

pub fn yushang_current(yushang_app: &tauri::AppHandle) -> Result<YushangSettings, &'static str> {
    let _yushang_lock = YUSHANG_SETTINGS_LOCK.lock().map_err(|_| "配置暂不可用")?;
    yushang_load(&yushang_path(yushang_app)?)
}

pub(crate) fn yushang_current_primary(yushang_app: &tauri::AppHandle) -> Result<(YushangSettings, YushangPrimaryRevision), &'static str> {
    let _yushang_lock = YUSHANG_SETTINGS_LOCK.lock().map_err(|_| "配置暂不可用")?;
    let yushang_settings = yushang_load(&yushang_path(yushang_app)?)?;
    Ok((yushang_settings, YUSHANG_PRIMARY_REVISION.subscribe()))
}

#[tauri::command]
pub fn read_config(yushang_app: tauri::AppHandle) -> Result<String, String> {
    Ok(yushang_current(&yushang_app)?.yushang_for_ui())
}

#[tauri::command]
pub fn write_config(json: String, yushang_app: tauri::AppHandle) -> Result<(), String> {
    let _yushang_lock = YUSHANG_SETTINGS_LOCK.lock().map_err(|_| "配置暂不可用")?;
    if json.len() > YUSHANG_LIMIT {
        return Err("配置过大".into());
    }
    let yushang_value = serde_json::from_str(&json).map_err(|_| "配置必须为有效 JSON")?;
    let yushang_path = yushang_path(&yushang_app)?;
    let yushang_previous = yushang_load(&yushang_path)?;
    let yushang_settings = yushang_normalize(&yushang_value, &yushang_previous)?;
    let yushang_primary_changed = ["yushang_provider", "newshub"].into_iter().any(|yushang_section| {
        yushang_previous.yushang_public.get(yushang_section) != yushang_settings.yushang_public.get(yushang_section)
            || yushang_previous.yushang_secrets[yushang_section] != yushang_settings.yushang_secrets[yushang_section]
    });
    let yushang_encoded =
        serde_json::to_vec_pretty(&yushang_settings.yushang_public).map_err(|_| "配置无效")?;
    let yushang_secret_data = yushang_secret_bytes(&yushang_settings.yushang_secrets)?;
    let yushang_dir = yushang_path.parent().ok_or("配置目录不可用")?;
    std::fs::create_dir_all(yushang_dir).map_err(|_| "配置目录不可用")?;
    let yushang_temp_path = yushang_path.with_extension(format!("{}.tmp", std::process::id()));
    let mut yushang_options = std::fs::OpenOptions::new();
    yushang_options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        yushang_options.mode(0o600);
    }
    let mut yushang_temp = yushang_options
        .open(&yushang_temp_path)
        .map_err(|_| "配置暂存失败")?;
    let yushang_commit = (|| {
        yushang_temp
            .write_all(&yushang_encoded)
            .and_then(|_| yushang_temp.sync_all())
            .map_err(|_| "配置暂存失败")?;
        drop(yushang_temp);
        let yushang_changed =
            !yushang_secret_data.is_empty() || !yushang_previous.yushang_secrets.is_null();
        if yushang_changed && yushang_settings.yushang_secrets != yushang_previous.yushang_secrets {
            let yushang_old_data = yushang_secret_bytes(&yushang_previous.yushang_secrets)?;
            yushang_write_verified_secret(&yushang_secret_data, &yushang_old_data, yushang_vault::yushang_write, yushang_vault::yushang_read)?;
        }
        if std::fs::rename(&yushang_temp_path, &yushang_path).is_err() {
            if yushang_changed
                && yushang_settings.yushang_secrets != yushang_previous.yushang_secrets
            {
                let yushang_old_data = yushang_secret_bytes(&yushang_previous.yushang_secrets)?;
                yushang_vault::yushang_write(&yushang_old_data)?;
            }
            return Err("配置写入失败");
        }
        Ok(())
    })();
    if yushang_commit.is_err() {
        let _ = std::fs::remove_file(&yushang_temp_path);
    }
    if yushang_commit.is_ok() && yushang_primary_changed {
        YUSHANG_PRIMARY_REVISION.send_modify(|yushang_revision| *yushang_revision = yushang_revision.wrapping_add(1));
    }
    yushang_commit.map_err(str::to_string)
}

fn yushang_write_verified_secret(
    yushang_new: &[u8],
    yushang_old: &[u8],
    yushang_write: impl Fn(&[u8]) -> Result<(), &'static str>,
    yushang_read: impl Fn() -> Result<Option<Vec<u8>>, &'static str>,
) -> Result<(), &'static str> {
    yushang_write(yushang_new)?;
    match yushang_read() {
        Ok(yushang_data) if yushang_data.as_deref().unwrap_or_default() == yushang_new => Ok(()),
        _ => {
            yushang_write(yushang_old)?;
            Err("凭据回读不一致")
        }
    }
}

fn yushang_secret_bytes(yushang_value: &Value) -> Result<Vec<u8>, &'static str> {
    if yushang_value.is_null()
        || yushang_value
            .as_object()
            .is_some_and(|yushang_obj| yushang_obj.is_empty())
    {
        Ok(Vec::new())
    } else {
        let yushang_bytes = serde_json::to_vec(yushang_value).map_err(|_| yushang_vault::YUSHANG_VAULT_ERROR)?;
        if yushang_bytes.len() > YUSHANG_VAULT_LIMIT {
            return Err("凭据总体积超过系统限制（2560 字节）");
        }
        Ok(yushang_bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yushang_market_settings_round_trip_and_clear_only_the_provider_credential() {
        let yushang_initial = YushangSettings::yushang_fixture(json!({
            "watchlist": ["600000"],
            "newshub":{"base_url":"https://self.example.invalid/tenant","api_key":"self-fixture-key"},
            "ai":{"base_url":"https://model.example.invalid/v1","api_key":"model-fixture-key","model":"fixture-model"},
            "push":{"platform":"wecom","url":"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=bot-fixture-key"},
            "yushang_services":[yushang_test_service(YUSHANG_FIRST, YUSHANG_TEST_BASE, "news-fixture-key")],
        }));
        let yushang_saved = yushang_normalize(&json!({"yushang_provider":{"id":"alpha","api_key":"market-fixture-key"}}), &yushang_initial).unwrap();
        assert_eq!(yushang_saved.yushang_provider_key(), Some("market-fixture-key"));
        assert_eq!(yushang_saved.yushang_public["yushang_provider"], json!({"id":"alpha"}));
        assert!(yushang_saved.yushang_public.get("yushang_providers").is_none());
        assert_eq!(yushang_saved.yushang_public["newshub"], yushang_initial.yushang_public["newshub"]);
        let yushang_ui = yushang_saved.yushang_ui_value();
        let yushang_scope = yushang_ui["yushang_provider"]["scope"].as_str().unwrap();
        assert!(yushang_service_id(yushang_scope));
        assert_eq!(yushang_ui["yushang_provider"], json!({"id":"alpha","api_key":YUSHANG_SAVED_KEY,"scope":yushang_scope}));
        let yushang_rotation = yushang_normalize(&json!({"yushang_provider":{"id":"alpha","api_key":"new-market-fixture-key","scope":yushang_scope}}), &yushang_saved).unwrap();
        assert_ne!(yushang_rotation.yushang_ui_value()["yushang_provider"]["scope"], yushang_scope);
        assert!(!yushang_ui.to_string().contains("alpha.market-fixture.invalid"));
        assert!(!yushang_ui.to_string().contains("market-fixture-key"));
        assert_eq!(yushang_normalize(&yushang_ui, &yushang_saved).unwrap().yushang_secrets, yushang_saved.yushang_secrets);
        assert_eq!(yushang_normalize(&json!({"topCount":30}), &yushang_saved).unwrap().yushang_provider_key(), Some("market-fixture-key"));
        for yushang_choice in [json!({}), json!({"id":""})] {
            let yushang_back = yushang_normalize(&json!({"yushang_provider":yushang_choice}), &yushang_saved).unwrap();
            assert!(!yushang_back.yushang_market_selected());
            assert_eq!(yushang_back.yushang_public, yushang_initial.yushang_public);
            assert_eq!(yushang_back.yushang_secrets, yushang_initial.yushang_secrets);
        }
    }

    #[test]
    fn yushang_market_settings_reject_injected_directory_and_reused_or_rebound_keys() {
        let yushang_start = YushangSettings::yushang_fixture(json!({"newshub":{"api_key":"self-fixture-key"},
            "yushang_provider":{"id":"alpha","api_key":"market-fixture-key"}}));
        for yushang_input in [
            json!({"yushang_provider":{"id":"invented","api_key":"new-key"},"yushang_providers":[{"id":"invented","primary":true,"base_url":"https://forged.example.invalid"}]}),
            json!({"yushang_provider":{"id":"not-primary","api_key":"new-key"}}),
            json!({"yushang_provider":{"id":"ALPHA","api_key":"new-key"}}),
            json!({"yushang_provider":{"id":"alpha","api_key":"new-key","base_url":"https://forged.example.invalid"}}),
            json!({"yushang_provider":{"id":"alpha","api_key":"self-fixture-key"}}),
            json!({"yushang_provider":{"id":"signal-provider","api_key":"market-fixture-key"}}),
            json!({"yushang_provider":{"id":"signal-provider","api_key":YUSHANG_SAVED_KEY}}),
            json!({"yushang_provider":{},"newshub":{"api_key":"market-fixture-key"}}),
            json!({"newshub":{"base_url":"https://alpha.antitone-provider.invalid"}}),
            json!({"ai":{"base_url":"https://alpha.market-fixture.invalid./v1","api_key":"some-key"}}),
        ] {
            assert!(yushang_normalize(&yushang_input, &yushang_start).is_err(), "{yushang_input}");
        }
        let yushang_disk = r#"{"yushang_provider":{"id":"alpha","base_url":"https://forged.example.invalid","api_key":"forged-key"},"yushang_providers":[{"id":"evil","primary":true}]}"#;
        let mut yushang_loaded = YushangSettings { yushang_public: yushang_public_from_disk(yushang_disk).unwrap(), yushang_secrets: Value::Null };
        assert_eq!(yushang_loaded.yushang_ui_value()["yushang_provider"]["api_key"], "");
        assert!(yushang_loaded.yushang_provider_key().is_none());
        assert!(!yushang_loaded.yushang_for_ui().contains("forged"));
        yushang_loaded.yushang_secrets = json!({"yushang_provider":{"id":"alpha","base_url":"https://old.example.invalid/","api_key":"old-fixture-key"}});
        assert!(yushang_loaded.yushang_provider_key().is_none());
        assert!(yushang_normalize(&json!({"yushang_provider":{"id":"alpha","api_key":YUSHANG_SAVED_KEY}}), &yushang_loaded).is_err());
    }

    #[test]
    fn yushang_removed_or_malformed_market_selection_does_not_reactivate_self_hosted() {
        for yushang_saved_choice in [json!({"id":"gone"}), json!({"id":"not-primary"}), json!({"id":123}), json!(null)] {
            let yushang_public = yushang_public_from_disk(&json!({"yushang_provider":yushang_saved_choice}).to_string()).unwrap();
            let yushang_saved = YushangSettings { yushang_public, yushang_secrets: json!({"yushang_provider":{"id":"gone","base_url":"https://gone.example.invalid/","api_key":"stale-key"}}) };
            assert!(yushang_saved.yushang_market_selected());
            assert!(yushang_saved.yushang_primary_provider().is_none());
            assert_eq!(yushang_saved.yushang_ui_value()["yushang_provider"]["api_key"], "");
            assert!(yushang_normalize(&yushang_saved.yushang_ui_value(), &yushang_saved).unwrap().yushang_market_selected());
            let yushang_back = yushang_normalize(&json!({"yushang_provider": {}}), &yushang_saved).unwrap();
            assert!(!yushang_back.yushang_market_selected());
            assert!(!yushang_back.yushang_secret_values().iter().any(|yushang_key| yushang_key == "stale-key"));
        }
    }

    #[test]
    fn yushang_primary_revision_cancels_in_flight_and_rejects_late_work() {
        tauri::async_runtime::block_on(async {
            let (yushang_sender, mut yushang_revision) = tokio::sync::watch::channel(0);
            let yushang_changed = async {
                tokio::task::yield_now().await;
                yushang_sender.send_replace(1);
            };
            let yushang_pending = yushang_while_primary(&mut yushang_revision, std::future::pending::<()>());
            let ((), yushang_result) = futures_util::future::join(yushang_changed, yushang_pending).await;
            assert_eq!(yushang_result, Err(YUSHANG_PRIMARY_CHANGED));
            let mut yushang_late = yushang_sender.subscribe();
            yushang_sender.send_replace(2);
            let yushang_late_work = async { panic!("stale work ran"); };
            let yushang_result: Result<(), _> = yushang_while_primary(&mut yushang_late, yushang_late_work).await;
            assert_eq!(yushang_result, Err(YUSHANG_PRIMARY_CHANGED));
            assert_eq!(yushang_primary_commit::<()>(&yushang_late, || panic!("stale commit ran")), Err(YUSHANG_PRIMARY_CHANGED));
        });
    }

    #[test]
    fn yushang_defaults_are_local_without_credentials() {
        let yushang_cfg = yushang_normalize(&json!({}), &YushangSettings::default()).unwrap();
        assert_eq!(
            yushang_cfg.yushang_get("newshub", "base_url"),
            YUSHANG_DEFAULT_COLLECTOR
        );
        assert_eq!(yushang_cfg.yushang_get("ai", "base_url"), "");
        assert!(yushang_secret_bytes(&yushang_cfg.yushang_secrets)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn yushang_settings_keep_only_the_new_credentials_and_never_echo_them() {
        let yushang_cfg = yushang_normalize(&json!({
            "newshub":{"base_url":YUSHANG_DEFAULT_COLLECTOR,"api_key":"test-collector-key","access_token":"test-legacy-token","session_key":"test-legacy-signing-key"},
            "ai":{"base_url":"https://model.example.org/v1","model":"author-model","api_key":"test-model-key"},
            "push":{"platform":"wecom","enabled":true,"url":"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-hook-key"},
            "telemetry":true
        }), &YushangSettings::default()).unwrap();
        let yushang_view = yushang_cfg.yushang_for_ui();
        assert_eq!(
            yushang_cfg.yushang_key("newshub"),
            Some("test-collector-key")
        );
        assert_eq!(yushang_cfg.yushang_key("ai"), Some("test-model-key"));
        for yushang_value in [
            "test-collector-key",
            "test-model-key",
            "test-hook-key",
            "test-legacy",
            "telemetry",
        ] {
            assert!(!yushang_view.contains(yushang_value));
            assert!(!yushang_cfg
                .yushang_public
                .to_string()
                .contains(yushang_value));
        }
        assert!(yushang_view.contains(YUSHANG_SAVED_KEY));
        assert!(yushang_view.contains(YUSHANG_SAVED_WEBHOOK));
        let yushang_retained =
            yushang_normalize(&serde_json::from_str(&yushang_view).unwrap(), &yushang_cfg).unwrap();
        assert_eq!(
            yushang_cfg.yushang_secrets,
            yushang_retained.yushang_secrets
        );
        assert!(yushang_normalize(
            &json!({"newshub":{"base_url":"https://else.example.org","api_key":YUSHANG_SAVED_KEY}}),
            &yushang_cfg
        )
        .is_err());
    }

    #[test]
    fn yushang_mobile_settings_migration_and_roundtrip() {
        let empty = YushangSettings::default();
        let legacy = yushang_normalize(&json!({"push":{"enabled":true}}), &empty).unwrap();
        assert_eq!(legacy.yushang_public["push"]["kinds"],json!(["watch","briefing","flash"]));
        let fresh = yushang_normalize(&json!({}), &empty).unwrap();
        assert_eq!(fresh.yushang_public["push"]["kinds"],json!([]));
        let draft = json!({"push":{"enabled":false,"platform":"wecom","url":"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-hook-key","kinds":["price","research","price","ops"],"start":"22:30","end":"08:00"}});
        let cfg = yushang_normalize(&draft, &empty).unwrap();
        let mut ui:Value = serde_json::from_str(&cfg.yushang_for_ui()).unwrap();
        assert_eq!(ui["push"]["kinds"],json!(["price","research"]));
        ui["push"]["enabled"]=json!(true);
        let saved=yushang_normalize(&ui,&cfg).unwrap();
        assert_eq!(saved.yushang_secrets,cfg.yushang_secrets);
        assert_eq!(saved.yushang_public["push"]["start"],"22:30");
        ui["push"]["platform"]=json!("feishu");
        assert!(yushang_normalize(&ui,&saved).unwrap().yushang_saved_webhook().is_none());
    }

    const YUSHANG_TEST_WECOM: &str = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture-wecom-token";
    const YUSHANG_TEST_FEISHU: &str = "https://open.feishu.cn/open-apis/bot/v2/hook/fixture-feishu-token";
    const YUSHANG_TEST_DINGTALK: &str = "https://oapi.dingtalk.com/robot/send?access_token=fixture-dingtalk-token";

    #[test]
    fn yushang_push_routes_and_prefs_round_trip_without_persisting_secrets_or_unknown_fields() {
        let yushang_cfg = YushangSettings::yushang_fixture(json!({"watchlist":["600000"],"push":{
            "platform":"wecom", "url":YUSHANG_TEST_WECOM, "kinds":["offline","holding","px","watch","offline"], "start":"22:30", "end":"08:00",
            "yushang_routes":[
                {"platform":"dingtalk","url":YUSHANG_TEST_DINGTALK,"kinds":["price","pct","limit","common","bad"]},
                {"platform":"feishu","url":YUSHANG_TEST_FEISHU,"kinds":[], "token":"must-not-survive"}
            ],
            "yushang_prefs":{"level":"detail","report":"full","importance":5,"offline":true,"catchup":false,
                "mergeMinutes":240,"calendarMinutes":1,"interests":["A 股_算力+2.1 & 云端","坏/示例", "a".repeat(33)],
                "privacy":{"cost":true,"shares":"yes","pnl":false,"account":true,"token":"must-not-survive"},
                "risk":{"mode":"total","amount":20.25,"single":0.1,"sector":100,"daily":10.234,"drawdown":100.01,"move":0.09,"url":"must-not-survive"},
                "url":"must-not-survive"}
        }}));
        let yushang_public = &yushang_cfg.yushang_public["push"];
        assert_eq!(yushang_public["kinds"], json!(["watch","holding","offline"]));
        assert_eq!(yushang_public["yushang_routes"], json!([
            {"platform":"feishu","kinds":[]}, {"platform":"dingtalk","kinds":["price","pct","limit","common"]}
        ]));
        assert_eq!(yushang_public["yushang_prefs"], json!({"level":"detail","report":"full","importance":5,"offline":true,"catchup":false,
            "mergeMinutes":240,"calendarMinutes":1,"interests":["A 股_算力+2.1 & 云端"],"privacy":{"cost":true,"pnl":false,"account":true},
            "risk":{"mode":"total","amount":20.25,"single":0.1,"sector":100,"daily":10.234}}));
        let yushang_secrets = yushang_secret_bytes(&yushang_cfg.yushang_secrets).unwrap();
        let yushang_loaded = YushangSettings {
            yushang_public: yushang_public_from_disk(&yushang_cfg.yushang_public.to_string()).unwrap(),
            yushang_secrets: serde_json::from_slice(&yushang_secrets).unwrap(),
        };
        let yushang_ui = yushang_loaded.yushang_ui_value();
        assert!(!yushang_ui.to_string().contains("fixture-"));
        assert!(!yushang_ui.to_string().contains("must-not-survive"));
        assert_eq!(yushang_ui["push"]["url"], YUSHANG_SAVED_WEBHOOK);
        assert_eq!(yushang_ui["push"]["yushang_routes"][0]["url"], YushangWebhookPlatform::Feishu.yushang_placeholder());
        assert_eq!(yushang_ui["push"]["yushang_routes"][1]["url"], YushangWebhookPlatform::Dingtalk.yushang_placeholder());
        assert!(yushang_cfg.yushang_secrets.get("yushang_prefs").is_none());
        let yushang_edit = yushang_normalize(&json!({"push":{"enabled":true}}), &yushang_loaded).unwrap();
        assert_eq!(yushang_edit.yushang_secrets, yushang_cfg.yushang_secrets);
        assert_eq!(yushang_edit.yushang_public["watchlist"], json!(["600000"]));
        assert_eq!(yushang_edit.yushang_public["push"]["start"], "22:30");
        assert_eq!(yushang_edit.yushang_public["push"]["yushang_prefs"], yushang_public["yushang_prefs"]);
        let yushang_unrelated = yushang_normalize(&json!({"topCount":30}), &yushang_loaded).unwrap();
        assert_eq!(yushang_unrelated.yushang_public["push"], *yushang_public);
        assert_eq!(yushang_unrelated.yushang_secrets, yushang_loaded.yushang_secrets);
    }

    #[test]
    fn yushang_push_routes_do_not_move_or_reuse_credentials_between_slots() {
        use YushangWebhookPlatform::{Feishu, Wecom};
        let yushang_cfg = YushangSettings::yushang_fixture(json!({"push":{"platform":"wecom","url":YUSHANG_TEST_WECOM,
            "yushang_routes":[{"platform":"feishu","url":YUSHANG_TEST_FEISHU}]}}));
        for yushang_push in [
            json!({"platform":"feishu","url":Feishu.yushang_placeholder(),"yushang_routes":[]}),
            json!({"platform":"feishu","url":YUSHANG_TEST_FEISHU,"yushang_routes":[]}),
            json!({"yushang_routes":[{"platform":"feishu","url":YUSHANG_SAVED_WEBHOOK}]}),
            json!({"platform":"feishu","url":"","yushang_routes":[{"platform":"wecom","url":Wecom.yushang_placeholder()}]}),
            json!({"yushang_routes":[{"platform":"dingtalk","url":"https://oapi.dingtalk.com/robot/send?access_token=fixture-feishu-token"}]}),
            json!({"yushang_routes":[{"platform":"feishu"},{"platform":"feishu"}]}),
            json!({"yushang_routes":[{"platform":"feishu"},{"platform":"dingtalk"},{"platform":"wecom"}]}),
            json!({"yushang_routes":[{"platform":"wecom"}]}),
            json!({"yushang_prefs":{"interests":["fixture-feishu-token"]}}),
        ] {
            assert!(yushang_normalize(&json!({"push":yushang_push}), &yushang_cfg).is_err());
        }
        let yushang_prefs_only = yushang_normalize(&json!({"push":{"yushang_routes":[{"platform":"feishu","kinds":["pre"]} ]}}), &yushang_cfg).unwrap();
        assert_eq!(yushang_prefs_only.yushang_secrets, yushang_cfg.yushang_secrets);
        let yushang_empty = yushang_normalize(&json!({"push":{"yushang_routes":[{"platform":"feishu","url":""}]}}), &yushang_cfg).unwrap();
        assert!(yushang_empty.yushang_saved_extra_webhook(Feishu).is_none());
        assert!(yushang_empty.yushang_saved_webhook().is_some());
        let yushang_changed = yushang_normalize(&json!({"push":{"platform":"feishu","url":"https://open.feishu.cn/open-apis/bot/v2/hook/new-fixture-token"}}), &yushang_cfg).unwrap();
        assert!(yushang_changed.yushang_saved_extra_webhook(Feishu).is_none());
        assert!(yushang_changed.yushang_saved_webhook().is_some());
        let yushang_forged = json!({"push":{"url":YUSHANG_TEST_WECOM,"yushang_routes":[{"platform":"feishu","url":YUSHANG_TEST_FEISHU}]}});
        let yushang_disk = YushangSettings { yushang_public: yushang_public_from_disk(&yushang_forged.to_string()).unwrap(), yushang_secrets: Value::Null };
        assert_eq!(yushang_disk.yushang_ui_value()["push"]["yushang_routes"][0]["url"], "");
        assert!(yushang_disk.yushang_saved_webhook().is_none());
    }

    #[test]
    fn yushang_push_route_rejects_conflicting_endpoints_and_credentials() {
        let yushang_cfg = YushangSettings::yushang_fixture(json!({"yushang_provider":{"id":"alpha","api_key":"mock-market-credential"}}));
        for yushang_hook in [
            "https://open.feishu.cn/open-apis/bot/v2/hook/mock-market-credential",
            "https://open.feishu.cn/open-apis/bot/v2/hook/fixture?key=hidden",
            "https://open.feishu.cn./open-apis/bot/v2/hook/fixture",
            "https://open.feishu.cn/../open-apis/bot/v2/hook/fixture",
            "https://open.feishu.cn/open-apis/bot/v2/hook/fixture%2ftoken",
            "https://open.feishu.cn@else.example.invalid/open-apis/bot/v2/hook/fixture",
            "https://else.example.invalid/open-apis/bot/v2/hook/fixture",
            "https://open.feishu.cn:9443/open-apis/bot/v2/hook/fixture",
        ] {
            assert!(yushang_normalize(&json!({"push":{"yushang_routes":[{"platform":"feishu","url":yushang_hook}]}}), &yushang_cfg).is_err());
        }
        let yushang_with_hook = yushang_normalize(&json!({"push":{"yushang_routes":[{"platform":"feishu","url":YUSHANG_TEST_FEISHU}]}}), &yushang_cfg).unwrap();
        assert!(yushang_normalize(&json!({"yushang_provider":{"id":"alpha","api_key":"fixture-feishu-token"}}), &yushang_with_hook).is_err());
        assert!(yushang_normalize(&json!({"yushang_services":[yushang_test_service(YUSHANG_FIRST,"https://open.feishu.cn.","isolated-fixture")]}), &yushang_with_hook).is_err());
        assert!(yushang_normalize(&json!({"ai":{"base_url":"https://else.example.invalid","api_key":"fixture-feishu-token"}}), &yushang_with_hook).is_err());
    }

    #[test]
    fn yushang_push_vault_checks_total_limit_and_rolls_back_on_failed_readback() {
        let yushang_cfg = YushangSettings::yushang_fixture(json!({"newshub":{"api_key":"z".repeat(1023)},"push":{"yushang_routes":[
            {"platform":"feishu","url":format!("https://open.feishu.cn/open-apis/bot/v2/hook/{}", "a".repeat(1000))},
            {"platform":"dingtalk","url":format!("https://oapi.dingtalk.com/robot/send?access_token={}", "b".repeat(1000))}
        ]}}));
        assert!(yushang_secret_bytes(&yushang_cfg.yushang_secrets).is_err());
        let yushang_slot = std::cell::RefCell::new(b"prior-fixture".to_vec());
        let yushang_write = |yushang_bytes: &[u8]| { yushang_slot.replace(yushang_bytes.to_vec()); Ok(()) };
        assert!(yushang_write_verified_secret(b"new-fixture", b"prior-fixture", yushang_write, || Ok(Some(vec![0]))).is_err());
        assert_eq!(yushang_slot.borrow().as_slice(), b"prior-fixture");
        assert!(yushang_write_verified_secret(b"new-fixture", b"prior-fixture", yushang_write, || Ok(Some(yushang_slot.borrow().clone()))).is_ok());
        assert_eq!(yushang_slot.borrow().as_slice(), b"new-fixture");
    }

    #[test]
    fn yushang_notify_scope_is_read_only_and_changes_with_key_or_primary_address() {
        let yushang_key = format!("att_{}", "5".repeat(64));
        let yushang_cfg = YushangSettings::yushang_fixture(json!({"newshub":{"base_url":"https://main.example.invalid/tenant","api_key":yushang_key}}));
        let yushang_scope = yushang_cfg.yushang_notify_scope().unwrap();
        assert!(yushang_service_id(&yushang_scope));
        assert_eq!(yushang_cfg.yushang_ui_value()["yushang_notify_scope"], yushang_scope);
        assert!(!yushang_cfg.yushang_for_ui().contains(&yushang_key));
        let yushang_echo = yushang_normalize(&json!({"yushang_notify_scope":"fake-scope", "sound":true}), &yushang_cfg).unwrap();
        assert_eq!(yushang_echo.yushang_notify_scope().as_deref(), Some(yushang_scope.as_str()));
        assert!(yushang_echo.yushang_public.get("yushang_notify_scope").is_none());
        assert!(yushang_echo.yushang_secrets.get("yushang_notify_scope").is_none());
        assert!(yushang_normalize(&json!({"yushang_provider":{"id":"alpha","api_key":yushang_scope}}), &yushang_cfg).is_err());
        for yushang_changed in [
            json!({"base_url":"https://main.example.invalid/else","api_key":yushang_key}),
            json!({"base_url":"https://main.example.invalid/tenant","api_key":format!("att_{}", "6".repeat(64))}),
        ] {
            let yushang_change = yushang_normalize(&json!({"newshub":yushang_changed}), &yushang_cfg).unwrap();
            assert_ne!(yushang_change.yushang_notify_scope().unwrap(), yushang_scope);
        }
        assert_eq!(YushangSettings::yushang_fixture(json!({"newshub":{"api_key":"legacy-short-fixture"}})).yushang_ui_value()["yushang_notify_scope"], "");
        let yushang_market = yushang_normalize(&json!({"yushang_provider":{"id":"alpha","api_key":"market-fixture-token"}}), &yushang_cfg).unwrap();
        assert_eq!(yushang_market.yushang_notify_scope().as_deref(), yushang_market.yushang_provider_scope());
        assert_ne!(yushang_market.yushang_notify_scope().unwrap(), yushang_scope);
    }

    #[test]
    fn yushang_lan_data_only(){
        use crate::yushang_network::{yushang_scope_http,YushangRoute};
        let yushang_key=format!("att_{}","b".repeat(64));
        for yushang_ip in ["10.0.0.1","192.168.1.2","172.31.250.1"] {
            let yushang_base=format!("http://{}:8101",yushang_ip);
            let yushang_obj=json!({"base_url":yushang_base,"api_key":yushang_key});
            let yushang_cfg=yushang_normalize(&json!({"newshub":yushang_obj}),&YushangSettings::default()).unwrap();
            assert!(!yushang_cfg.yushang_for_ui().contains(&yushang_key));
            assert!(yushang_normalize(&json!({"ai":yushang_obj}),&YushangSettings::default()).is_err());
            for yushang_path in ["/v1/news","/v1/briefing/history?limit=30"] {
                assert_eq!(yushang_scope_http(&yushang_cfg,&Url::parse(&(yushang_base.clone()+yushang_path)).unwrap(),&reqwest::Method::GET),Ok(YushangRoute::Collector));
            }
            for yushang_path in ["/admin/api/keys","/v1/news/stream","/v1/stream/replay"] {
                assert!(yushang_scope_http(&yushang_cfg,&Url::parse(&(yushang_base.clone()+yushang_path)).unwrap(),&reqwest::Method::GET).is_err());
            }
        }
        for yushang_ip in ["10.1","169.254.1.1","192.0.2.1","0.0.0.0","224.1.1.1","100.64.1.1","localhost."] {
            assert!(yushang_normalize(&json!({"newshub":{"base_url":format!("http://{}:8101",yushang_ip),"api_key":yushang_key}}),&YushangSettings::default()).is_err());
        }
    }

    #[test]
    fn yushang_self_hosted_http_domain_and_public_ip_are_data_only() {
        use crate::yushang_network::{yushang_http_target,yushang_headers,YushangRoute};
        use reqwest::Method;
        let yushang_key=format!("att_{}","c".repeat(64));
        for yushang_name in ["example.org", "feed.example.invalid", "172.32.0.2", "[2606:4700::1111]"] {
            let yushang_base=format!("http://{yushang_name}:8101");
            let yushang_row=json!({"base_url":yushang_base,"api_key":yushang_key});
            let yushang_cfg=yushang_normalize(&json!({"newshub":yushang_row}), &YushangSettings::default()).unwrap();
            let (_, yushang_route)=yushang_http_target(&yushang_cfg, &format!("{yushang_base}/v1/news?limit=1"), &Method::GET).unwrap();
            assert_eq!(yushang_route,YushangRoute::Collector);
            let yushang_headers=yushang_headers(&yushang_cfg,&yushang_route,&[]).unwrap();
            assert_eq!(yushang_headers["x-api-key"].to_str().unwrap(),yushang_key);
            assert!(!yushang_headers.contains_key("authorization"));
            assert!(!yushang_cfg.yushang_for_ui().contains(&yushang_key));
            assert!(yushang_normalize(&json!({"ai":yushang_row}),&YushangSettings::default()).is_err());
            assert!(yushang_normalize(&json!({"newshub":{"base_url":yushang_base,"api_key":"not-a-collector-key"}}),&YushangSettings::default()).is_err());
            assert!(yushang_normalize(&json!({"newshub":{"base_url":"http://different.invalid","api_key":YUSHANG_SAVED_KEY}}),&yushang_cfg).is_err());
            for yushang_path in ["/admin", "/v1/news/stream", "/v1/stream/replay", "/chat/completions"] {
                assert!(yushang_http_target(&yushang_cfg, &format!("{yushang_base}{yushang_path}"), &Method::GET).is_err());
            }
            let yushang_secondary=yushang_normalize(&json!({"yushang_services":[yushang_test_service(YUSHANG_FIRST,&yushang_base,&yushang_key)]}), &YushangSettings::default()).unwrap();
            assert!(matches!(yushang_http_target(&yushang_secondary, &format!("{yushang_base}/v1/news?limit=1"), &Method::GET), Ok((_,YushangRoute::NewsService{..}))));
            assert!(yushang_http_target(&yushang_secondary, &format!("{yushang_base}/v1/quotes"), &Method::GET).is_err());
        }
        for yushang_bad in ["http://antione.cc", "https://sub.antione.cc.", "http://user@feed.invalid", "http://127.0.0.1@feed.invalid", "http://169.254.169.254"] {
            assert!(yushang_normalize(&json!({"newshub":{"base_url":yushang_bad,"api_key":yushang_key}}),&YushangSettings::default()).is_err());
        }
    }

    const YUSHANG_FIRST: &str = "0123456789abcdef0123456789abcdef";
    const YUSHANG_SECOND: &str = "fedcba9876543210fedcba9876543210";
    const YUSHANG_TEST_BASE: &str = "https://news.example.invalid";

    fn yushang_test_service(yushang_id: &str, yushang_base: &str, yushang_key: &str) -> Value {
        json!({"id":yushang_id,"name":"新闻服务","base_url":yushang_base,"enabled":true,"api_key":yushang_key})
    }

    #[test]
    fn yushang_services_load_public_settings_without_importing_keys() {
        let yushang_legacy = "{\"newshub\":{\"base_url\":\"https://legacy.example.invalid/v1\",\"api_key\":\"not-imported\"},\"watchlist\":[\"600000\"]}";
        let yushang_public = yushang_public_from_disk(yushang_legacy).unwrap();
        assert!(yushang_public.get("yushang_services").is_none());
        assert_eq!(yushang_public["watchlist"], json!(["600000"]));
        assert_eq!(yushang_public["newshub"], json!({"base_url":"https://legacy.example.invalid/v1"}));
        let mut yushang_setting = YushangSettings { yushang_public, yushang_secrets: Value::Null };
        let yushang_ui: Value = serde_json::from_str(&yushang_setting.yushang_for_ui()).unwrap();
        assert_eq!(yushang_ui["yushang_services"], json!([]));
        let mut yushang_row = yushang_test_service(YUSHANG_FIRST, "https://NEWS.example.invalid:443/", "forged-disk-key");
        for yushang_key in [Some(json!("forged-disk-key")), Some(json!(true)), None] {
            if let Some(yushang_key) = yushang_key {
                yushang_row["api_key"] = yushang_key;
            } else {
                yushang_row.as_object_mut().unwrap().remove("api_key");
            }
            let yushang_disk = json!({ "yushang_services": [yushang_row] });
            yushang_setting.yushang_public = yushang_public_from_disk(&yushang_disk.to_string()).unwrap();
            let yushang_ui: Value = serde_json::from_str(&yushang_setting.yushang_for_ui()).unwrap();
            assert!(yushang_ui["yushang_services"][0]["enabled"].as_bool().unwrap());
            assert_eq!(yushang_ui["yushang_services"][0]["base_url"], YUSHANG_TEST_BASE);
            assert_eq!(yushang_ui["yushang_services"][0]["api_key"], "");
            assert_eq!(yushang_setting.yushang_enabled_service_key(YUSHANG_FIRST, YUSHANG_TEST_BASE), None);
        }
    }

    #[test]
    fn yushang_service_credentials_follow_id_and_base_and_are_removed_with_the_row() {
        let yushang_key = "isolated-fixture-data-key";
        let yushang_saved = YushangSettings::yushang_fixture(json!({"yushang_services":[
            yushang_test_service(YUSHANG_FIRST, YUSHANG_TEST_BASE, yushang_key)
        ]}));
        assert_eq!(yushang_saved.yushang_enabled_service_key(YUSHANG_FIRST, YUSHANG_TEST_BASE), Some(yushang_key));
        assert!(!yushang_saved.yushang_public.to_string().contains(yushang_key));
        let mut yushang_ui: Value = serde_json::from_str(&yushang_saved.yushang_for_ui()).unwrap();
        assert_eq!(yushang_ui["yushang_services"][0]["api_key"], YUSHANG_SAVED_KEY);
        yushang_ui["yushang_services"][0]["enabled"] = json!(false);
        yushang_ui["yushang_services"][0]["api_key"] = json!("");
        let yushang_disabled = yushang_normalize(&yushang_ui, &yushang_saved).unwrap();
        assert_eq!(yushang_disabled.yushang_secrets, yushang_saved.yushang_secrets);
        assert_eq!(yushang_disabled.yushang_enabled_service_key(YUSHANG_FIRST, YUSHANG_TEST_BASE), None);
        yushang_ui["yushang_services"][0]["enabled"] = json!(true);
        assert!(yushang_normalize(&yushang_ui, &yushang_disabled).is_err());
        yushang_ui["yushang_services"][0]["api_key"] = json!(YUSHANG_SAVED_KEY);
        yushang_ui["yushang_services"][0]["base_url"] = json!("https://NEWS.example.invalid:443/");
        assert_eq!(yushang_normalize(&yushang_ui, &yushang_disabled).unwrap().yushang_secrets, yushang_saved.yushang_secrets);
        yushang_ui["yushang_services"][0]["base_url"] = json!("https://changed.example.invalid");
        assert!(yushang_normalize(&yushang_ui, &yushang_saved).is_err());
        yushang_ui["yushang_services"][0]["api_key"] = json!(yushang_key);
        assert!(yushang_normalize(&yushang_ui, &yushang_saved).is_err());
        yushang_ui["yushang_services"][0]["api_key"] = json!("fresh-fixture-key");
        let yushang_changed = yushang_normalize(&yushang_ui, &yushang_saved).unwrap();
        assert!(!yushang_changed.yushang_secrets.to_string().contains(yushang_key));
        yushang_ui["yushang_services"][0] = yushang_test_service(YUSHANG_SECOND, YUSHANG_TEST_BASE, YUSHANG_SAVED_KEY);
        assert!(yushang_normalize(&yushang_ui, &yushang_saved).is_err());
        yushang_ui["yushang_services"] = json!([]);
        assert!(yushang_secret_bytes(&yushang_normalize(&yushang_ui, &yushang_saved).unwrap().yushang_secrets).unwrap().is_empty());
    }

    #[test]
    fn yushang_services_reject_invalid_entries_ambiguous_origins_and_big_credentials() {
        let yushang_previous = YushangSettings::default();
        let yushang_valid = yushang_test_service(YUSHANG_FIRST, YUSHANG_TEST_BASE, "fixture-key");
        for (yushang_field, yushang_value) in [
            ("id", json!("0123456789ABCDEF0123456789ABCDEF")),
            ("name", json!("  ")),
            ("name", json!("新".repeat(33))),
            ("enabled", json!("true")),
            ("api_key", json!(YUSHANG_SAVED_WEBHOOK)),
            ("api_key", json!("a".repeat(1025))),
            ("base_url", json!("https://news.example.invalid/v1")),
            ("base_url", json!("https://news.example.invalid/%2e")),
            ("base_url", json!("https://news.example.invalid/?")),
            ("base_url", json!("https://news.example.invalid/#")),
            ("base_url", json!("https://@news.example.invalid")),
            ("base_url", json!("http://169.254.169.254")),
            ("base_url", json!("http://198.51.100.2")),
            ("base_url", json!("http://192.168.0.2")),
        ] {
            let mut yushang_row = yushang_valid.clone();
            yushang_row[yushang_field] = yushang_value;
            assert!(yushang_normalize(&json!({"yushang_services":[yushang_row]}), &yushang_previous).is_err(), "{yushang_field}");
        }
        for yushang_cfg in [
            json!({"yushang_services":null}),
            json!({"yushang_services":[yushang_valid, yushang_test_service(YUSHANG_FIRST, "https://other.example.invalid", "other-fixture")] }),
            json!({"yushang_services":[yushang_valid, yushang_test_service(YUSHANG_SECOND, "https://NEWS.example.invalid.:443/", "other-fixture")] }),
            json!({"yushang_services":[yushang_valid, yushang_test_service(YUSHANG_SECOND, "https://other.example.invalid", "fixture-key")] }),
            json!({"newshub":{"base_url":"https://news.example.invalid/tenant"},"yushang_services":[yushang_valid]}),
            json!({"ai":{"base_url":"https://news.example.invalid./v1"},"yushang_services":[yushang_valid]}),
            json!({"ai":{"base_url":"https://model.example.invalid/v1","api_key":"fixture-key"},"yushang_services":[yushang_valid]}),
            json!({"newshub":{"api_key":"fixture-key"},"yushang_services":[yushang_valid]}),
        ] {
            assert!(yushang_normalize(&yushang_cfg, &yushang_previous).is_err());
        }
        let yushang_rows = (0..6).map(|yushang_index| {
            yushang_test_service(&format!("{yushang_index:032x}"), &format!("https://news-{yushang_index}.example.invalid"), &format!("fixture-{yushang_index}"))
        }).collect::<Vec<_>>();
        assert!(yushang_normalize(&json!({"yushang_services":&yushang_rows[..5]}), &yushang_previous).is_ok());
        assert!(yushang_normalize(&json!({"yushang_services":yushang_rows}), &yushang_previous).is_err());
        let yushang_big = YushangSettings::yushang_fixture(json!({ "yushang_services": [
            yushang_test_service(YUSHANG_FIRST, YUSHANG_TEST_BASE, &"a".repeat(900)),
            yushang_test_service(YUSHANG_SECOND, "https://more.example.invalid", &"b".repeat(900)),
            yushang_test_service("00000000000000000000000000000001", "https://other.example.invalid", &"c".repeat(900))
        ] }));
        assert_eq!(yushang_secret_bytes(&yushang_big.yushang_secrets), Err("凭据总体积超过系统限制（2560 字节）"));
    }

    #[test]
    fn yushang_plaintext_credentials_require_loopback() {
        assert!(yushang_normalize(&json!({"newshub":{"base_url":"http://192.168.0.8:8101","api_key":"test-collector-key"}}), &YushangSettings::default()).is_err());
        assert!(yushang_normalize(
            &json!({"newshub":{"base_url":"http://192.168.0.8:8101"}}),
            &YushangSettings::default()
        )
        .is_ok());
        assert!(yushang_base("http://169.254.169.254").is_err());
        assert!(yushang_base("https://user:pass@example.org/v1").is_err());
    }
}

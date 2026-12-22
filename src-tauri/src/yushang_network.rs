use crate::yushang_providers::{yushang_market_address, yushang_virtual_host, yushang_virtual_id, YushangProvider};
use crate::yushang_settings::{
    yushang_ip_allowed, yushang_is_loopback, yushang_http_collector_data, yushang_same_service_origin,
    yushang_secret_transport, yushang_url, yushang_webhook_placeholder, YushangSettings,
    YushangWebhookPlatform, YUSHANG_SAVED_WEBHOOK,
};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue},
    Method, StatusCode, Url,
};
use serde_json::{json, Value};
use std::{
    io,
    net::{IpAddr, SocketAddr},
};

pub(crate) fn yushang_public_ip(yushang_ip: IpAddr) -> bool {
    match yushang_ip {
        IpAddr::V4(yushang_ip) => {
            let [yushang_a, yushang_b, yushang_c, _] = yushang_ip.octets();
            !yushang_ip.is_private() && !yushang_ip.is_loopback() && !yushang_ip.is_documentation()
                && yushang_a < 240 && !matches!((yushang_a,yushang_b,yushang_c), (192,0,0) | (192,88,99) | (198,18|19,_))
        },
        IpAddr::V6(yushang_ip) => {
            let [yushang_a, yushang_b, ..] = yushang_ip.segments();
            (yushang_a & 0xe000) == 0x2000 && yushang_a != 0x2002
                && !(yushang_a == 0x2001 && (yushang_b < 0x0200 || yushang_b == 0x0db8))
                && (yushang_a & 0xfff0) != 0x3ff0
        },
    }
}

pub async fn yushang_resolve(
    yushang_host: &str,
    yushang_port: u16,
    yushang_local: bool,
) -> io::Result<Vec<SocketAddr>> {
    let yushang_localhost = yushang_host.eq_ignore_ascii_case("localhost");
    let yushang_lookup = if yushang_localhost {
        vec![
            SocketAddr::from(([127, 0, 0, 1], yushang_port)),
            SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, yushang_port)),
        ]
    } else if let Ok(yushang_ip) = yushang_host.parse::<IpAddr>() {
        vec![SocketAddr::new(yushang_ip, yushang_port)]
    } else {
        tokio::net::lookup_host((yushang_host, yushang_port))
            .await?
            .collect()
    };
    let yushang_addresses: Vec<_> = yushang_lookup
        .into_iter()
        .filter(|yushang_address| {
            let yushang_ip = yushang_address.ip();
            yushang_ip_allowed(yushang_ip)
                && (yushang_public_ip(yushang_ip)
                    || (yushang_local
                        && (!yushang_ip.is_loopback()
                            || yushang_localhost
                            || yushang_host.parse::<IpAddr>().is_ok())))
        })
        .collect();
    if yushang_addresses.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "DNS result not allowed",
        ));
    }
    Ok(yushang_addresses)
}

pub struct YushangResolver(pub bool);
impl reqwest::dns::Resolve for YushangResolver {
    fn resolve(&self, yushang_name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let yushang_local = self.0;
        Box::pin(async move {
            let yushang_addrs = yushang_resolve(yushang_name.as_str(), 0, yushang_local).await?;
            Ok(Box::new(yushang_addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

const YUSHANG_COLLECTOR_READ: &[&str] = &[
    "/v1/news",
    "/v1/briefing",
    "/v1/calendar",
    "/v1/market",
    "/v1/astock",
    "/v1/company-profile",
    "/v1/entities",
    "/v1/sectors",
    "/v1/stocks",
    "/v1/themes",
    "/v1/quotes",
    "/v1/stories",
    "/v1/research/reports",
    "/v1/signals/rules",
    "/v1/stream/replay",
];
const YUSHANG_PUBLIC_MARKET: &[&str] = &[
    "smartbox.gtimg.cn",
    "qt.gtimg.cn",
    "ifzq.gtimg.cn",
    "web.ifzq.gtimg.cn",
    "hq.sinajs.cn",
    "push2test.eastmoney.com",
    "push2delay.eastmoney.com",
    "push2.eastmoney.com",
    "88.push2.eastmoney.com",
    "datacenter.eastmoney.com",
    "datacenter-web.eastmoney.com",
    "emweb.securities.eastmoney.com",
    "np-anotice-stock.eastmoney.com",
];

fn yushang_relative<'a>(
    yushang_url: &'a Url,
    yushang_base: &str,
    yushang_ws: bool,
) -> Option<&'a str> {
    let yushang_base = yushang_url_parse(yushang_base)?;
    let yushang_expected_scheme = match (yushang_base.scheme(), yushang_ws) {
        ("http", true) => "ws",
        ("https", true) => "wss",
        (yushang_scheme, false) => yushang_scheme,
        _ => return None,
    };
    if yushang_url.scheme() != yushang_expected_scheme
        || yushang_url.host() != yushang_base.host()
        || yushang_url.port_or_known_default() != yushang_base.port_or_known_default()
    {
        return None;
    }
    let yushang_path = yushang_url
        .path()
        .strip_prefix(yushang_base.path().trim_end_matches('/'))?;
    let yushang_lower = yushang_path.to_ascii_lowercase();
    if !yushang_path.starts_with('/')
        || yushang_path.contains("//")
        || ["%2f", "%5c", "%2e", "%25", "%00"]
            .iter()
            .any(|yushang_bytes| yushang_lower.contains(*yushang_bytes))
    {
        return None;
    }
    Some(yushang_path)
}

fn yushang_url_parse(yushang_base: &str) -> Option<Url> {
    yushang_url(yushang_base).ok()
}

fn yushang_in_tree(yushang_path: &str, yushang_root: &str) -> bool {
    yushang_path == yushang_root
        || yushang_path
            .strip_prefix(yushang_root)
            .is_some_and(|yushang_tail| yushang_tail.starts_with('/'))
}

fn yushang_collector_rest(yushang_method: &Method, yushang_path: &str) -> bool {
    if *yushang_method == Method::GET {
        if yushang_path == "/v1/system/version" { return true; }
        return YUSHANG_COLLECTOR_READ
            .iter()
            .any(|yushang_root| yushang_in_tree(yushang_path, yushang_root));
    }
    if *yushang_method == Method::POST {
        return matches!(
            yushang_path,
            "/v1/news/stream/sse-tickets" | "/v1/backtest/signal" | "/v1/signals/rules"
        );
    }
    if *yushang_method == Method::PATCH || *yushang_method == Method::DELETE {
        return yushang_path
            .strip_prefix("/v1/signals/rules/")
            .is_some_and(|yushang_id| {
                !yushang_id.is_empty()
                    && yushang_id.bytes().all(|yushang_byte| {
                        yushang_byte.is_ascii_alphanumeric()
                            || yushang_byte == b'-'
                            || yushang_byte == b'_'
                    })
            });
    }
    false
}

fn yushang_news_read(yushang_path: &str) -> bool {
    if yushang_path == "/v1/news" {
        return true;
    }
    // `stream` 是主实例保留路由，不是新闻 ID。
    ["/v1/news/", "/v1/stories/"].into_iter().any(|yushang_prefix| {
        yushang_path.strip_prefix(yushang_prefix).is_some_and(|yushang_id| {
            !yushang_id.is_empty() && !(yushang_prefix == "/v1/news/" && yushang_id.eq_ignore_ascii_case("stream"))
                && yushang_id.bytes().all(|yushang_byte| yushang_byte.is_ascii_alphanumeric() || matches!(yushang_byte, b'-' | b'_'))
        })
    })
}

fn yushang_news_arguments(yushang_settings: &YushangSettings, yushang_endpoint: &Url) -> bool {
    let yushang_secrets = yushang_settings.yushang_secret_values();
    let yushang_contains_secret = |yushang_value: &str| yushang_has_secret(yushang_value, &yushang_secrets);
    if yushang_endpoint.path() != "/v1/news" && yushang_endpoint.path().rsplit('/').next().is_some_and(yushang_contains_secret) {
        return false;
    }
    let mut yushang_names = std::collections::HashSet::new();
    for (yushang_name, yushang_value) in yushang_endpoint.query_pairs() {
        let yushang_allowed = if yushang_endpoint.path() == "/v1/news" {
            matches!(yushang_name.as_ref(), "limit" | "published_from" | "published_to" | "cursor" | "ticker"
                | "sector" | "theme" | "topic" | "event_type" | "market" | "impact_relation" | "entity"
                | "min_importance" | "story_id" | "classification_status" | "origin_market" | "q")
        } else {
            yushang_endpoint.path().starts_with("/v1/news/") && yushang_name == "include_full_text"
                && matches!(yushang_value.as_ref(), "0" | "1")
        };
        if !yushang_allowed || !yushang_names.insert(yushang_name) || yushang_value.len() > 4096
            || yushang_value.chars().any(char::is_control) || yushang_contains_secret(&yushang_value)
        {
            return false;
        }
    }
    true
}

fn yushang_service_scope(
    yushang_settings: &YushangSettings,
    yushang_endpoint: &Url,
    yushang_method: &Method,
) -> Option<Result<YushangRoute, &'static str>> {
    for yushang_entry in yushang_settings.yushang_services() {
        let (Some(yushang_id), Some(yushang_base)) = (yushang_entry["id"].as_str(), yushang_entry["base_url"].as_str()) else { continue };
        let Ok(yushang_origin) = yushang_url(yushang_base) else { continue };
        if !yushang_same_service_origin(yushang_endpoint, &yushang_origin) {
            continue;
        }
        // 占住整个同源范围，不因禁用、缺 key 或路径不合法退回模型、主实例和公开路由。
        if *yushang_method != Method::GET || !yushang_news_read(yushang_endpoint.path())
            || yushang_endpoint.host() != yushang_origin.host()
        {
            return Some(Err("附加新闻服务仅支持在已保存地址读取新闻和事件详情"));
        }
        let Some(yushang_key) = yushang_settings.yushang_enabled_service_key(yushang_id, yushang_base) else {
            return Some(Err("请先启用附加新闻服务并保存对应的 API Key"));
        };
        if !yushang_news_arguments(yushang_settings, yushang_endpoint) {
            return Some(Err("附加新闻服务仅支持不含凭据的新闻查询参数与 ID"));
        }
        if !yushang_secret_transport(yushang_endpoint) && !yushang_http_collector_data(yushang_endpoint, yushang_key) {
            return Some(Err("请核对自建采集端地址和访问密钥"));
        }
        return Some(Ok(YushangRoute::NewsService { yushang_id: yushang_id.into(), yushang_base: yushang_base.into() }));
    }
    None
}

// Scope market suppliers to known data contracts, not to arbitrary children of a
// service prefix (where future admin, login or live endpoints could be added).
fn yushang_provider_read(yushang_path: &str) -> bool {
    if matches!(yushang_path,
        "/v1/news" | "/v1/briefing" | "/v1/briefing/history" | "/v1/calendar"
        | "/v1/market/breadth" | "/v1/market/close" | "/v1/market/phase" | "/v1/market/stocks"
        | "/v1/astock/zt" | "/v1/astock/zb" | "/v1/astock/ladder" | "/v1/astock/lhb" | "/v1/astock/auction"
        | "/v1/company-profile" | "/v1/sectors/overview" | "/v1/stocks/kline" | "/v1/stocks/deviation"
        | "/v1/themes/overview" | "/v1/quotes" | "/v1/research/reports" | "/v1/signals/rules" | "/v1/signals/rules/hits"
    ) { return true; }
    match yushang_path.split('/').collect::<Vec<_>>().as_slice() {
        ["", "v1", "news" | "stories", yushang_id] => (1..=128).contains(&yushang_id.len())
            && !["stream", "login", "logout", "admin", "update", "updates", "ws", "sse", "auth", "session"].contains(&yushang_id.to_ascii_lowercase().as_str())
            && yushang_id.bytes().all(|yushang_byte| yushang_byte.is_ascii_alphanumeric() || matches!(yushang_byte, b'-' | b'_')),
        ["", "v1", "entities", yushang_id] | ["", "v1", "entities", yushang_id, "fundamentals" | "financials"] =>
            (1..=32).contains(&yushang_id.len()) && yushang_id.bytes().all(|yushang_byte| yushang_byte.is_ascii_alphanumeric() || yushang_byte == b'.')
                && !["stream", "login", "logout", "admin", "update", "updates", "ws", "sse", "auth", "session"].contains(&yushang_id.to_ascii_lowercase().as_str()),
        ["", "v1", "sectors", yushang_sector, "quote"] => yushang_sector.strip_prefix("sector.").is_some_and(|yushang_id| {
            (1..=64).contains(&yushang_id.len()) && yushang_id.bytes().all(|yushang_byte| yushang_byte.is_ascii_lowercase() || yushang_byte == b'_')
        }),
        _ => false,
    }
}

fn yushang_provider_query_names(yushang_path: &str) -> &'static [&'static str] {
    match yushang_path {
        "/v1/news" => &["limit", "published_from", "published_to", "cursor", "ticker", "sector", "theme", "topic",
            "event_type", "market", "impact_relation", "entity", "min_importance", "story_id", "classification_status", "origin_market", "q"],
        yushang_path if yushang_path.starts_with("/v1/news/") => &["include_full_text"],
        "/v1/briefing" => &["type", "date", "latest"],
        "/v1/briefing/history" => &["type", "limit"],
        "/v1/calendar" => &["from_at", "to_at", "limit", "market", "event_type", "calendar_category", "asset_class",
            "status", "country", "importance", "symbol", "sector", "sort"],
        "/v1/market/close" | "/v1/astock/zt" | "/v1/astock/zb" | "/v1/astock/ladder" | "/v1/astock/lhb" => &["date"],
        "/v1/astock/auction" => &["codes"],
        "/v1/company-profile" => &["ticker", "name"],
        "/v1/sectors/overview" | "/v1/themes/overview" => &["window"],
        "/v1/stocks/kline" => &["codes", "period", "days"],
        "/v1/stocks/deviation" => &["codes"],
        "/v1/quotes" => &["symbols"],
        "/v1/research/reports" => &["ticker", "limit"],
        "/v1/signals/rules/hits" => &["since_minutes"],
        _ => &[],
    }
}

fn yushang_provider_write(yushang_method: &Method, yushang_path: &str) -> bool {
    if *yushang_method == Method::POST { return yushang_path == "/v1/signals/rules"; }
    matches!(*yushang_method, Method::PATCH | Method::DELETE) && yushang_path.strip_prefix("/v1/signals/rules/")
        .is_some_and(|yushang_id| (1..=80).contains(&yushang_id.len()) && yushang_id != "hits"
            && yushang_id.bytes().all(|yushang_byte| yushang_byte.is_ascii_alphanumeric() || matches!(yushang_byte, b'-' | b'_')))
}

fn yushang_matches_decoded(yushang_text: &str, yushang_matches: impl Fn(&str) -> bool) -> bool {
    if yushang_matches(yushang_text) { return true; }
    if !yushang_text.contains('%') { return false; }
    let mut yushang_text = yushang_text.to_owned();
    for _ in 0..4 {
        // Decode a string as a single value without interpreting raw '&' or '+'.
        let yushang_form = format!("x={}", yushang_text.replace('&', "%26").replace('+', "%2B"));
        let yushang_decoded = url::form_urlencoded::parse(yushang_form.as_bytes())
            .next().map(|(_, yushang_value)| yushang_value.into_owned()).unwrap_or_default();
        if yushang_decoded == yushang_text { return false; }
        if yushang_matches(&yushang_decoded) { return true; }
        if !yushang_decoded.contains('%') { return false; }
        yushang_text = yushang_decoded;
    }
    true // Refuse unreadably nested encoding rather than forwarding it.
}

pub(crate) fn yushang_has_secret(yushang_text: &str, yushang_secrets: &[String]) -> bool {
    !yushang_secrets.is_empty() && yushang_matches_decoded(yushang_text, |yushang_text| yushang_secrets.iter().any(|yushang_secret| {
        yushang_text == yushang_secret || (yushang_secret.len() >= 8 && yushang_text.contains(yushang_secret))
    }))
}

pub(crate) fn yushang_json_has_secret(yushang_value: &Value, yushang_secrets: &[String]) -> bool {
    if yushang_secrets.is_empty() {
        return false;
    }
    match yushang_value {
        Value::String(yushang_text) => yushang_has_secret(yushang_text, yushang_secrets),
        Value::Object(yushang_fields) => yushang_fields.iter().any(|(yushang_key, yushang_item)| {
            yushang_has_secret(yushang_key, yushang_secrets) || yushang_json_has_secret(yushang_item, yushang_secrets)
        }),
        Value::Array(yushang_items) => yushang_items.iter().any(|yushang_item| yushang_json_has_secret(yushang_item, yushang_secrets)),
        _ => false,
    }
}

pub(crate) fn yushang_has_local_scope(yushang_body: &str, yushang_scope: &[String]) -> bool {
    yushang_has_secret(yushang_body, yushang_scope) || (yushang_body.contains('\\')
        && serde_json::from_str::<Value>(yushang_body).is_ok_and(|yushang_value| yushang_json_has_secret(&yushang_value, yushang_scope)))
}

pub(crate) fn yushang_decoded_contains_host(yushang_text: &str, yushang_host: &str) -> bool {
    yushang_matches_decoded(yushang_text, |yushang_text| yushang_text.to_ascii_lowercase().contains(yushang_host))
}

pub fn yushang_provider_body(yushang_settings: &YushangSettings, yushang_method: &Method, yushang_body: Option<&str>) -> Result<Option<String>, &'static str> {
    if matches!(*yushang_method, Method::GET | Method::DELETE) {
        return if yushang_body.is_none_or(str::is_empty) { Ok(None) } else { Err("此市场服务请求不接受请求体") };
    }
    let yushang_body = yushang_body.filter(|yushang_body| yushang_body.len() <= 16384).ok_or("市场预警规则请求体无效")?;
    let yushang_value: Value = serde_json::from_str(yushang_body).map_err(|_| "市场预警规则请求体无效")?;
    let yushang_fields = yushang_value.as_object().ok_or("市场预警规则须为 JSON 对象")?;
    if (*yushang_method == Method::PATCH && yushang_fields.is_empty()) || yushang_fields.keys().any(|yushang_key| {
        !matches!(yushang_key.as_str(), "name" | "window" | "min_imp" | "direction" | "min_conf" | "sessions"
            | "cooldown_min" | "daily_max" | "enabled" | "source_report" | "keywords")
    }) { return Err("市场预警规则请求含未支持的字段"); }
    let yushang_secrets = yushang_settings.yushang_secret_values();
    fn yushang_check_value(yushang_value: &Value, yushang_secrets: &[String]) -> bool {
        match yushang_value {
            Value::String(yushang_text) => !yushang_has_secret(yushang_text, yushang_secrets),
            Value::Object(yushang_values) => yushang_values.iter().all(|(yushang_key, yushang_value)| {
                !yushang_has_secret(yushang_key, yushang_secrets) && yushang_check_value(yushang_value, yushang_secrets)
            }),
            Value::Array(yushang_values) => yushang_values.iter().all(|yushang_value| yushang_check_value(yushang_value, yushang_secrets)),
            _ => !yushang_has_secret(&yushang_value.to_string(), yushang_secrets),
        }
    }
    if yushang_has_secret(yushang_body, &yushang_secrets) || !yushang_check_value(&yushang_value, &yushang_secrets) {
        return Err("市场预警规则须为不含凭据的 JSON 对象");
    }
    // Send the very JSON object we checked, never discarded duplicate raw fields.
    Ok(Some(yushang_value.to_string()))
}

fn yushang_provider_target(
    yushang_settings: &YushangSettings,
    yushang_target: &str,
    yushang_virtual: &Url,
    yushang_method: &Method,
) -> Result<(Url, YushangRoute), &'static str> {
    let yushang_id = yushang_virtual_id(yushang_virtual).ok_or("市场服务地址无效")?;
    // A literal, normalized HTTPS origin and path are required before URL normalization.
    // E.g. explicit ports, hostname aliases, backslashes and dot-paths are not virtual IDs.
    let yushang_raw_path = yushang_target.split('?').next().unwrap_or_default();
    if yushang_virtual.scheme() != "https" || yushang_virtual.port().is_some()
        || yushang_target.len() > 32_768
        || yushang_target.chars().any(|yushang_char| yushang_char.is_whitespace() || yushang_char.is_control())
        || yushang_raw_path != &yushang_virtual[..url::Position::AfterPath]
    { return Err("市场服务地址无效"); }
    let (yushang_provider, yushang_epoch) = yushang_settings.yushang_primary_provider().filter(|(yushang_provider, _)| yushang_provider.yushang_id == yushang_id)
        .ok_or("市场供应商未获授权或不是当前主服务")?;
    if yushang_settings.yushang_key_for_provider(&yushang_provider, yushang_epoch).is_none() { return Err("市场主服务凭据不可用"); }
    let yushang_path = yushang_virtual.path();
    let yushang_allowed = if *yushang_method == Method::GET {
        yushang_provider_read(yushang_path)
    } else {
        yushang_provider.yushang_signals_write && yushang_virtual.query().is_none()
            && yushang_provider_write(yushang_method, yushang_path)
    };
    if !yushang_allowed { return Err("此市场服务请求未获授权"); }
    let yushang_secrets = yushang_settings.yushang_secret_values();
    if yushang_has_secret(yushang_path, &yushang_secrets) || yushang_path.rsplit('/').any(|yushang_part| yushang_has_secret(yushang_part, &yushang_secrets)) {
        return Err("市场服务路径不能包含凭据");
    }
    let yushang_allowed_names = yushang_provider_query_names(yushang_path);
    let mut yushang_names = std::collections::HashSet::new();
    let mut yushang_query = url::form_urlencoded::Serializer::new(String::new());
    for (yushang_name, yushang_value) in yushang_virtual.query_pairs() {
        if !yushang_allowed_names.contains(&yushang_name.as_ref()) || !yushang_names.insert(yushang_name.clone())
            || yushang_value.len() > 8192 || yushang_value.chars().any(char::is_control)
            || yushang_has_secret(&yushang_name, &yushang_secrets) || yushang_has_secret(&yushang_value, &yushang_secrets)
        { return Err("市场服务仅支持不含凭据的业务查询参数"); }
        yushang_query.append_pair(&yushang_name, &yushang_value);
    }
    let mut yushang_endpoint = yushang_provider.yushang_root.clone();
    yushang_endpoint.set_path(yushang_path);
    let yushang_query = yushang_query.finish();
    yushang_endpoint.set_query((!yushang_query.is_empty()).then_some(&yushang_query));
    Ok((yushang_endpoint, YushangRoute::Provider { yushang_provider, yushang_epoch }))
}

#[derive(Debug, PartialEq, Eq)]
pub enum YushangRoute {
    LocalHealth,
    Collector,
    Provider { yushang_provider: YushangProvider, yushang_epoch: u64 },
    NewsService { yushang_id: String, yushang_base: String },
    Ai,
    Public,
    Webhook(YushangWebhookPlatform),
}

pub fn yushang_http_target(
    yushang_settings: &YushangSettings,
    yushang_target: &str,
    yushang_method: &Method,
) -> Result<(Url, YushangRoute), &'static str> {
    if yushang_webhook_placeholder(yushang_target) {
        if *yushang_method != Method::POST {
            return Err("群机器人仅支持 POST");
        }
        let (yushang_platform, yushang_endpoint) = if yushang_target == YUSHANG_SAVED_WEBHOOK {
            yushang_settings.yushang_saved_webhook()
        } else {
            YushangWebhookPlatform::yushang_extra_placeholder(yushang_target).and_then(|yushang_platform| {
                yushang_settings.yushang_saved_extra_webhook(yushang_platform).map(|yushang_endpoint| (yushang_platform, yushang_endpoint))
            })
        }.ok_or("请先保存与所选平台一致的群机器人地址")?;
        if yushang_market_address(&yushang_endpoint)
            || yushang_service_scope(yushang_settings, &yushang_endpoint, yushang_method).is_some()
            || ["newshub", "ai"].into_iter().any(|yushang_section| {
                yushang_url(yushang_settings.yushang_get(yushang_section, "base_url")).is_ok_and(|yushang_base| {
                    yushang_same_service_origin(&yushang_endpoint, &yushang_base)
                })
            })
        {
            return Err("群机器人地址不能与采集端、模型或附加新闻服务同源");
        }
        return Ok((yushang_endpoint, YushangRoute::Webhook(yushang_platform)));
    }
    let yushang_endpoint = yushang_url(yushang_target)?;
    if yushang_endpoint.host_str().is_some_and(yushang_virtual_host) {
        return yushang_provider_target(yushang_settings, yushang_target, &yushang_endpoint, yushang_method);
    }
    let yushang_route = yushang_scope_http(yushang_settings, &yushang_endpoint, yushang_method)?;
    if matches!(yushang_route, YushangRoute::NewsService { .. }) {
        // reqwest/URL 会折叠点路径、反斜线和主机别名；只向实际保存的根地址发精确路径。
        let (yushang_raw, _) = yushang_target.trim().split_once('?').unwrap_or((yushang_target.trim(), ""));
        let (_, yushang_rest) = yushang_raw.split_once("://").ok_or("新闻服务请求地址无效")?;
        let yushang_at = yushang_rest.find('/').ok_or("新闻服务请求路径无效")?;
        if &yushang_rest[yushang_at..] != yushang_endpoint.path() || yushang_rest[..yushang_at].contains(['\\', '@'])
            || yushang_raw.chars().any(|yushang_char| yushang_char.is_whitespace() || yushang_char.is_control())
            || (yushang_endpoint.scheme() == "http"
                && matches!(yushang_endpoint.host(), Some(url::Host::Ipv4(_)))
                && yushang_raw != &yushang_endpoint[..url::Position::AfterPath])
        {
            return Err("新闻服务请求地址或路径无效");
        }
    }
    Ok((yushang_endpoint, yushang_route))
}

pub fn yushang_scope_http(
    yushang_settings: &YushangSettings,
    yushang_url: &Url,
    yushang_method: &Method,
) -> Result<YushangRoute, &'static str> {
    if !matches!(yushang_url.scheme(), "http" | "https") {
        return Err("仅支持 HTTP(S) 请求");
    }
    if yushang_market_address(yushang_url) { return Err("市场服务地址仅供原生市场路由使用"); }
    if YushangWebhookPlatform::yushang_for_host(yushang_url) {
        return Err("群机器人请求仅支持已保存地址的占位符");
    }
    let yushang_secrets = yushang_settings.yushang_secret_values();
    if yushang_has_secret(yushang_url.as_str(), &yushang_secrets)
        || yushang_url.query_pairs().any(|(yushang_name, yushang_value)| {
            yushang_has_secret(&yushang_name, &yushang_secrets) || yushang_has_secret(&yushang_value, &yushang_secrets)
        })
    {
        return Err("请求地址不能包含凭据或本地分区");
    }
    let yushang_local_health = *yushang_method == Method::GET && yushang_url.as_str() == "http://127.0.0.1:8101/healthz";
    if yushang_settings.yushang_market_selected() && (yushang_local_health
        || yushang_url_parse(yushang_settings.yushang_get("newshub", "base_url"))
            .is_some_and(|yushang_base| yushang_same_service_origin(yushang_url, &yushang_base)))
    { return Err("当前主服务不是自建采集端"); }
    if let Some(yushang_route) = yushang_service_scope(yushang_settings, yushang_url, yushang_method) {
        return yushang_route;
    }
    // An identity check must never inherit a configured instance or model credential.
    if yushang_local_health { return Ok(YushangRoute::LocalHealth); }
    if let Some(yushang_path) = yushang_relative(
        yushang_url,
        yushang_settings.yushang_get("ai", "base_url"),
        false,
    ) {
        if (*yushang_method == Method::POST && yushang_path == "/chat/completions")
            || (*yushang_method == Method::GET && yushang_path == "/models")
        {
            if yushang_url.query().is_some()
                || yushang_settings.yushang_key("ai").is_none()
                || (*yushang_method == Method::POST
                    && yushang_settings.yushang_get("ai", "model").is_empty())
                || !yushang_secret_transport(yushang_url)
            {
                return Err("请先保存模型地址、模型名和 API Key");
            }
            return Ok(YushangRoute::Ai);
        }
    }
    if let Some(yushang_path) = yushang_relative(
        yushang_url,
        yushang_settings.yushang_get("newshub", "base_url"),
        false,
    ) {
        if yushang_collector_rest(yushang_method, yushang_path) {
            if (yushang_settings.yushang_key("newshub").is_some()
                || yushang_path == "/v1/news/stream/sse-tickets")
                && !yushang_secret_transport(yushang_url)
                && !(crate::yushang_settings::yushang_http_collector_data(yushang_url, yushang_settings.yushang_key("newshub").unwrap_or_default())
                    && !yushang_path.to_ascii_lowercase().contains("/stream") && !yushang_path.contains('%'))
            {
                return Err("请核对自建采集端地址和访问密钥");
            }
            return Ok(YushangRoute::Collector);
        }
    }
    if *yushang_method == Method::GET
        && ((yushang_url.scheme() == "https"
            && yushang_url.port().is_none()
            && yushang_url
                .host_str()
                .is_some_and(|yushang_host| YUSHANG_PUBLIC_MARKET.contains(&yushang_host)))
            || (cfg!(debug_assertions) && yushang_is_loopback(yushang_url)))
    {
        return Ok(YushangRoute::Public);
    }
    Err("请求不在已配置的实例、模型或公开数据范围内")
}

/// 从已验证的 JSON 对象中拒绝重复的回执字段；Value 默认只保留最后一个值。
fn yushang_unique_webhook_fields(yushang_body: &[u8], yushang_fields: &[&str]) -> bool {
    let (mut yushang_cursor, mut yushang_depth, mut yushang_seen) = (0, 0usize, 0u8);
    while let Some(&yushang_byte) = yushang_body.get(yushang_cursor) {
        match yushang_byte {
            b'{' | b'[' => yushang_depth += 1,
            b'}' | b']' => yushang_depth -= 1,
            b'"' => {
                let yushang_start = yushang_cursor;
                yushang_cursor += 1;
                while let Some(&yushang_string_byte) = yushang_body.get(yushang_cursor) {
                    match yushang_string_byte {
                        b'"' => break,
                        b'\\' => yushang_cursor += 2,
                        _ => yushang_cursor += 1,
                    }
                }
                if yushang_depth == 1 && yushang_body[yushang_cursor + 1..].iter()
                    .find(|yushang_byte| !yushang_byte.is_ascii_whitespace()) == Some(&b':')
                {
                    if let Ok(yushang_key) = serde_json::from_slice::<String>(&yushang_body[yushang_start..=yushang_cursor]) {
                        if let Some(yushang_index) = yushang_fields.iter().position(|&yushang_field| yushang_field == yushang_key.as_str()) {
                            let yushang_bit = 1u8 << yushang_index;
                            if yushang_seen & yushang_bit != 0 { return false; }
                            yushang_seen |= yushang_bit;
                        }
                    }
                }
            }
            _ => (),
        }
        yushang_cursor += 1;
    }
    true
}

fn yushang_webhook_code(yushang_platform: YushangWebhookPlatform, yushang_body: &[u8]) -> Option<i64> {
    let yushang_json: Value = serde_json::from_slice(yushang_body).ok()?;
    let yushang_object = yushang_json.as_object()?;
    let yushang_fields: &[&str] = match yushang_platform {
        YushangWebhookPlatform::Wecom | YushangWebhookPlatform::Dingtalk => &["errcode"],
        YushangWebhookPlatform::Feishu => &["code", "StatusCode"],
    };
    if !yushang_unique_webhook_fields(yushang_body, yushang_fields) { return None; }
    let mut yushang_code = None;
    for yushang_field in yushang_fields {
        if let Some(yushang_value) = yushang_object.get(*yushang_field) {
            let yushang_value = yushang_value.as_i64()?;
            if yushang_code.is_some_and(|yushang_old| yushang_old != yushang_value) {
                return None;
            }
            yushang_code = Some(yushang_value);
        }
    }
    yushang_code
}

/// Apply before request construction; provider bodies still go through their own contract.
pub(crate) fn yushang_http_body(
    yushang_settings: &YushangSettings,
    yushang_route: &YushangRoute,
    yushang_body: Option<String>,
) -> Result<Option<String>, &'static str> {
    match yushang_route {
        YushangRoute::Webhook(yushang_platform) => {
            return yushang_webhook_body(yushang_settings, *yushang_platform, yushang_body.as_deref()).map(Some);
        }
        YushangRoute::Provider { .. } => return Ok(yushang_body), // the provider validator checks all saved credentials
        _ => (),
    }
    if let Some(yushang_body) = yushang_body.as_deref() {
        let mut yushang_private = yushang_settings.yushang_webhook_secret_values();
        yushang_private.extend(yushang_settings.yushang_notify_scope());
        if yushang_has_secret(yushang_body, &yushang_private)
            || (!yushang_private.is_empty() && serde_json::from_str::<Value>(yushang_body).is_ok_and(|yushang_value| yushang_json_has_secret(&yushang_value, &yushang_private)))
        {
            return Err("请求体不能包含机器人凭据或本地分区");
        }
    }
    Ok(yushang_body)
}

fn yushang_webhook_body(
    yushang_settings: &YushangSettings,
    yushang_platform: YushangWebhookPlatform,
    yushang_body: Option<&str>,
) -> Result<String, &'static str> {
    let yushang_error = "群机器人只接受对应平台的纯文本消息";
    let yushang_body = yushang_body.filter(|yushang_body| yushang_body.len() <= 32 * 1024).ok_or(yushang_error)?;
    let yushang_value: Value = serde_json::from_str(yushang_body).map_err(|_| yushang_error)?;
    let (yushang_type, yushang_text, yushang_content) = match yushang_platform {
        YushangWebhookPlatform::Feishu => ("msg_type", "content", "text"),
        _ => ("msgtype", "text", "content"),
    };
    if !yushang_value.as_object().is_some_and(|yushang_fields| yushang_fields.len() == 2)
        || yushang_value[yushang_type].as_str() != Some("text")
        || !yushang_value[yushang_text].as_object().is_some_and(|yushang_fields| yushang_fields.len() == 1)
    {
        return Err(yushang_error);
    }
    let yushang_message = yushang_value[yushang_text][yushang_content].as_str()
        .filter(|yushang_message| !yushang_message.trim().is_empty()).ok_or(yushang_error)?;
    let yushang_secrets = yushang_settings.yushang_secret_values();
    if yushang_has_secret(yushang_message, &yushang_secrets)
        || ["qyapi.weixin.qq.com", "open.feishu.cn", "oapi.dingtalk.com"].into_iter().any(|yushang_host| {
            yushang_decoded_contains_host(yushang_message, yushang_host)
        })
    {
        return Err("群机器人消息不能包含凭据、机器人地址或本地分区");
    }
    // Re-encode the validated fields; never forward duplicate discarded JSON fields.
    Ok(yushang_value.to_string())
}

pub fn yushang_webhook_response(
    yushang_status: StatusCode,
    yushang_platform: YushangWebhookPlatform,
    yushang_body: Option<&[u8]>,
) -> Value {
    let (yushang_accepted, yushang_retryable, yushang_code) = if yushang_status == StatusCode::TOO_MANY_REQUESTS {
        (false, true, "rate_limited")
    } else if yushang_status.is_server_error() {
        (false, false, "delivery_unknown")
    } else if !yushang_status.is_success() {
        (false, false, "http_error")
    } else if let Some(yushang_body) = yushang_body {
        match (yushang_platform, yushang_webhook_code(yushang_platform, yushang_body)) {
            (_, Some(0)) => (true, false, "ok"),
            (YushangWebhookPlatform::Wecom, Some(45009))
            | (YushangWebhookPlatform::Dingtalk, Some(130101))
            | (YushangWebhookPlatform::Feishu, Some(11232)) => (false, true, "rate_limited"),
            (_, Some(_)) => (false, false, "platform_rejected"),
            (_, None) => (false, false, "invalid_receipt"),
        }
    } else {
        (false, false, "delivery_unknown")
    };
    json!({ "status": yushang_status.as_u16(), "body": json!({
        "accepted": yushang_accepted, "retryable": yushang_retryable, "code": yushang_code,
    }).to_string() })
}

pub fn yushang_scope_ws(
    yushang_settings: &YushangSettings,
    yushang_url: &Url,
    yushang_protocol: &str,
) -> bool {
    if yushang_settings.yushang_market_selected() || yushang_market_address(yushang_url)
        || YushangWebhookPlatform::yushang_for_host(yushang_url)
        || yushang_has_secret(yushang_url.as_str(), &yushang_settings.yushang_secret_values())
    { return false; }
    let yushang_path = yushang_relative(
        yushang_url,
        yushang_settings.yushang_get("newshub", "base_url"),
        true,
    );
    matches!(
        (yushang_path, yushang_protocol),
        (Some("/v1/news/stream"), "newshub.news.v1")
            | (Some("/v1/quotes/stream"), "newshub.quotes.v1")
    ) && yushang_url.query().is_none()
        && (yushang_settings.yushang_key("newshub").is_none()
            || yushang_secret_transport(yushang_url))
}

pub fn yushang_scope_sse(yushang_settings: &YushangSettings, yushang_url: &Url) -> bool {
    if yushang_settings.yushang_market_selected() || yushang_market_address(yushang_url)
        || YushangWebhookPlatform::yushang_for_host(yushang_url)
        || yushang_has_secret(yushang_url.as_str(), &yushang_settings.yushang_secret_values())
    { return false; }
    yushang_relative(
        yushang_url,
        yushang_settings.yushang_get("newshub", "base_url"),
        false,
    )
    .is_some_and(|yushang_path| yushang_in_tree(yushang_path, "/v1/news/stream"))
}

pub fn yushang_headers(
    yushang_settings: &YushangSettings,
    yushang_route: &YushangRoute,
    yushang_headers: &[(String, String)],
) -> Result<HeaderMap, &'static str> {
    let mut yushang_output = HeaderMap::new();
    if matches!(yushang_route, YushangRoute::Webhook(_)) {
        yushang_output.insert(reqwest::header::ACCEPT, HeaderValue::from_static("application/json"));
        yushang_output.insert(reqwest::header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        return Ok(yushang_output);
    }
    let yushang_secrets = yushang_settings.yushang_secret_values();
    // 附加和市场服务不转发调用方头部；固定只请求 JSON。
    let yushang_fixed_headers = matches!(yushang_route, YushangRoute::NewsService { .. } | YushangRoute::Provider { .. });
    if yushang_fixed_headers {
        yushang_output.insert(reqwest::header::ACCEPT, HeaderValue::from_static("application/json"));
        if matches!(yushang_route, YushangRoute::Provider { .. }) {
            yushang_output.insert(reqwest::header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        }
    }
    for (yushang_name, yushang_value) in yushang_headers.iter().filter(|_| !yushang_fixed_headers) {
        let yushang_name =
            HeaderName::from_bytes(yushang_name.as_bytes()).map_err(|_| "请求头无效")?;
        match yushang_name.as_str() {
            "accept" | "content-type" => (),
            "referer" if *yushang_route == YushangRoute::Public => (),
            _ => continue, // 不转发任意认证、Cookie、Host 或旧账户签名/设备头
        }
        if yushang_has_secret(yushang_value, &yushang_secrets) {
            return Err("请求头不能包含凭据或本地分区");
        }
        yushang_output.insert(
            yushang_name,
            HeaderValue::from_str(yushang_value).map_err(|_| "请求头无效")?,
        );
    }
    let (yushang_header, yushang_value) = match yushang_route {
        YushangRoute::Collector => {
            if yushang_settings.yushang_market_selected() { return Err("当前主服务不是自建采集端"); }
            ("x-api-key", yushang_settings.yushang_key("newshub").map(str::to_string))
        }
        YushangRoute::Provider { .. } => return Ok(yushang_output), // Business Bearer is added from the native lease only.
        YushangRoute::NewsService { yushang_id, yushang_base } => (
            "x-api-key",
            Some(yushang_settings.yushang_enabled_service_key(yushang_id, yushang_base)
                .ok_or("附加新闻服务凭据不可用")?.to_owned()),
        ),
        YushangRoute::Ai => (
            "authorization",
            yushang_settings
                .yushang_key("ai")
                .map(|yushang_key| format!("Bearer {yushang_key}")),
        ),
        _ => return Ok(yushang_output),
    };
    if let Some(yushang_value) = yushang_value {
        let mut yushang_sensitive =
            HeaderValue::from_str(&yushang_value).map_err(|_| "凭据格式无效")?;
        yushang_sensitive.set_sensitive(true);
        yushang_output.insert(HeaderName::from_static(yushang_header), yushang_sensitive);
    }
    Ok(yushang_output)
}

#[cfg(test)]
mod tests {
    use super::*;

    const YUSHANG_NEWS_ID: &str = "11111111111111111111111111111111";
    const YUSHANG_MORE_ID: &str = "22222222222222222222222222222222";
    const YUSHANG_NEWS_BASE: &str = "https://news.example.invalid";
    const YUSHANG_MORE_BASE: &str = "https://qt.gtimg.cn";

    fn yushang_network_fixture(yushang_enabled: bool) -> YushangSettings {
        YushangSettings::yushang_fixture(json!({
            "newshub":{"base_url":"https://main.example.invalid/tenant","api_key":"main-fixture-key"},
            "ai":{"base_url":"https://model.example.invalid/v1","model":"fixture-model","api_key":"model-fixture-key"},
            "yushang_services":[
                {"id":YUSHANG_NEWS_ID,"name":"新闻 A","base_url":YUSHANG_NEWS_BASE,"enabled":true,"api_key":"news-fixture-key"},
                {"id":YUSHANG_MORE_ID,"name":"新闻 B","base_url":YUSHANG_MORE_BASE,"enabled":yushang_enabled,"api_key":"other-fixture-key"}
            ]
        }))
    }

    fn yushang_market_fixture(yushang_id: &str) -> YushangSettings {
        YushangSettings::yushang_fixture(json!({
            "newshub":{"base_url":"https://self.example.invalid/tenant","api_key":"self-fixture-key"},
            "ai":{"base_url":"https://model.example.invalid/v1","api_key":"model-fixture-key","model":"model"},
            "yushang_services":[{"id":YUSHANG_NEWS_ID,"name":"附加","base_url":YUSHANG_NEWS_BASE,"enabled":true,"api_key":"news-fixture-key"}],
            "yushang_provider":{"id":yushang_id,"api_key":"market-fixture-key"},
        }))
    }

    #[test]
    fn yushang_market_resolves_only_selected_virtual_origin_and_uses_only_its_key() {
        let yushang_settings = yushang_market_fixture("alpha");
        let (yushang_endpoint, yushang_route) = yushang_http_target(&yushang_settings, "https://alpha.antitone-provider.invalid/v1/astock/zt?date=2026-12-14", &Method::GET).unwrap();
        assert_eq!(yushang_endpoint.as_str(), "https://alpha.market-fixture.invalid/v1/astock/zt?date=2026-12-14");
        assert!(matches!(yushang_route, YushangRoute::Provider { .. }));
        let yushang_headers_in = ["Authorization", "X-API-Key", "Cookie", "Host", "Origin", "Referer", "Accept", "Content-Type", "X-HTTP-Method-Override"]
            .map(|yushang_header| (yushang_header.into(), "not-forwarded-fixture-key".into()));
        let yushang_headers_out = yushang_headers(&yushang_settings, &yushang_route, &yushang_headers_in).unwrap();
        assert_eq!(yushang_headers_out.len(), 2);
        assert!(!yushang_headers_out.contains_key("x-api-key"));
        assert!(!yushang_headers_out.contains_key("authorization"));
        assert_eq!(yushang_headers_out["accept"], "application/json");
        assert_eq!(yushang_headers_out["content-type"], "application/json");
        for (yushang_url, yushang_route) in [
            ("https://model.example.invalid/v1/models", YushangRoute::Ai),
            ("https://news.example.invalid/v1/news?limit=10", YushangRoute::NewsService { yushang_id: YUSHANG_NEWS_ID.into(), yushang_base: YUSHANG_NEWS_BASE.into() }),
        ] {
            assert_eq!(yushang_http_target(&yushang_settings, yushang_url, &Method::GET).unwrap().1, yushang_route);
        }
        assert!(yushang_headers(&yushang_settings, &YushangRoute::Collector, &[]).is_err());
        assert!(!yushang_scope_sse(&yushang_settings, &Url::parse("https://self.example.invalid/tenant/v1/news/stream").unwrap()));
        assert!(!yushang_scope_ws(&yushang_settings, &Url::parse("wss://self.example.invalid/tenant/v1/news/stream").unwrap(), "newshub.news.v1"));
        let yushang_old_ui = YushangSettings::yushang_fixture(json!({"newshub":{"base_url":"https://self.example.invalid/tenant"}}));
        assert!(yushang_http_target(&yushang_old_ui, "https://alpha.antitone-provider.invalid/v1/news", &Method::GET).is_err());
    }

    #[test]
    fn yushang_market_close_is_primary_only_and_read_only() {
        let yushang_cfg = yushang_market_fixture("alpha");
        let yushang_root = "https://alpha.antitone-provider.invalid/v1/market/close";
        let yushang_request = format!("{yushang_root}?date=2026-12-15");
        let (yushang_url, yushang_route) = yushang_http_target(&yushang_cfg, &yushang_request, &Method::GET).unwrap();
        assert!(matches!(yushang_route, YushangRoute::Provider { .. }));
        assert_eq!(yushang_url.path(), "/v1/market/close");
        assert!(yushang_http_target(&yushang_cfg, &yushang_request, &Method::POST).is_err());
        for yushang_suffix in ["?refresh=1", "?date=x&date=y", "/raw"] {
            assert!(yushang_http_target(&yushang_cfg, &format!("{yushang_root}{yushang_suffix}"), &Method::GET).is_err());
        }
        assert!(yushang_http_target(&yushang_cfg, "https://news.example.invalid/v1/market/close", &Method::GET).is_err());
    }

    #[test]
    fn yushang_market_rejects_forged_origins_paths_and_forwarded_credentials() {
        let mut yushang_settings = yushang_market_fixture("alpha");
        for yushang_address in [
            "https://signal-provider.antitone-provider.invalid/v1/news", "https://not-primary.antitone-provider.invalid/v1/news",
            "https://alpha.market-fixture.invalid/v1/news", "https://alpha.market-fixture.invalid.:443/v1/news",
            "http://alpha.antitone-provider.invalid/v1/news", "https://alpha.antitone-provider.invalid:443/v1/news",
            "https://alpha.antitone-provider.invalid./v1/news", "https://ALPHA.antitone-provider.invalid/v1/news",
            "https://@alpha.antitone-provider.invalid/v1/news", "https://alpha.antitone-provider.invalid/v1/../v1/news",
            "https://alpha.antitone-provider.invalid/v1/%2e%2e/v1/news", "https://alpha.antitone-provider.invalid/v1/news//article",
            "https://alpha.antitone-provider.invalid/v1/news/stream", "https://alpha.antitone-provider.invalid/v1/news/stream/sse-tickets",
            "https://alpha.antitone-provider.invalid/v1/quotes/stream", "https://alpha.antitone-provider.invalid/v1/stream/replay",
            "https://alpha.antitone-provider.invalid/v1/system/version", "https://alpha.antitone-provider.invalid/admin",
            "https://alpha.antitone-provider.invalid/v1/news/login", "https://alpha.antitone-provider.invalid/v1/astock/admin",
            "https://alpha.antitone-provider.invalid/v1/news?q=self%252Dfixture%252Dkey",
            "https://alpha.antitone-provider.invalid/v1/news?q=x&q=y",
            "https://alpha.antitone-provider.invalid/v1/astock/zt?codes=600000",
            "https://alpha.antitone-provider.invalid/v1/news?api_key=extra-key",
            "https://alpha.antitone-provider.invalid/v1/news?redirect=https://self.example.invalid",
            "https://alpha.antitone-provider.invalid/v1/stories/model-fixture-key",
            "https://self.example.invalid/tenant/v1/news", "https://self.example.invalid./tenant/v1/system/version",
            "http://127.0.0.1:8101/healthz",
        ] {
            assert!(yushang_http_target(&yushang_settings, yushang_address, &Method::GET).is_err(), "{yushang_address}");
        }
        yushang_settings.yushang_public["yushang_provider"] = json!({"id":"gone"});
        assert!(yushang_http_target(&yushang_settings, "https://self.example.invalid/tenant/v1/news", &Method::GET).is_err());
        assert!(yushang_http_target(&yushang_settings, "https://alpha.antitone-provider.invalid/v1/news", &Method::GET).is_err());
    }

    #[test]
    fn yushang_market_can_write_only_signals_when_the_directory_explicitly_allows_it() {
        let yushang_read = yushang_market_fixture("alpha");
        let yushang_write = yushang_market_fixture("signal-provider");
        for (yushang_method, yushang_path) in [(Method::POST, "/v1/signals/rules"), (Method::PATCH, "/v1/signals/rules/rule-1"), (Method::DELETE, "/v1/signals/rules/rule-1")] {
            assert!(yushang_http_target(&yushang_read, &format!("https://alpha.antitone-provider.invalid{yushang_path}"), &yushang_method).is_err());
            assert!(yushang_http_target(&yushang_write, &format!("https://signal-provider.antitone-provider.invalid{yushang_path}"), &yushang_method).is_ok());
        }
        for (yushang_method, yushang_path) in [(Method::POST, "/v1/backtest/signal"), (Method::POST, "/v1/signals/rules?a=1"), (Method::DELETE, "/v1/signals/rules/hits"), (Method::PATCH, "/v1/signals/rules/id/extra")] {
            assert!(yushang_http_target(&yushang_write, &format!("https://signal-provider.antitone-provider.invalid{yushang_path}"), &yushang_method).is_err());
        }
        for yushang_body in [r#"{"name":"\u0073elf-fixture-key"}"#, r#"{"name":"model%2Dfixture-key"}"#, r#"{"source_report":{"news-fixture-key":"abc"}}"#, r#"{"callback":"unexpected"}"#, r#"[]"#] {
            assert!(yushang_provider_body(&yushang_write, &Method::POST, Some(yushang_body)).is_err(), "{yushang_body}");
        }
        assert_eq!(yushang_provider_body(&yushang_write, &Method::PATCH, Some("{ \"enabled\": true }")), Ok(Some(r#"{"enabled":true}"#.into())));
        assert!(yushang_provider_body(&yushang_write, &Method::DELETE, Some("{}" )).is_err());
    }

    #[test]
    fn yushang_services_split_credentials_and_preserve_existing_primary_and_model_routes() {
        let yushang_settings = yushang_network_fixture(true);
        let yushang_custom = ["Authorization", "X-API-Key", "Cookie", "Host", "Referer", "Accept", "Content-Type", "X-Forwarded-Host"]
            .map(|yushang_header| (yushang_header.into(), "foreign-fixture-key".into()));
        for (yushang_address, yushang_header, yushang_value) in [
            ("https://main.example.invalid/tenant/v1/system/version", "x-api-key", "main-fixture-key"),
            ("https://model.example.invalid/v1/models", "authorization", "Bearer model-fixture-key"),
            ("https://news.example.invalid/v1/news?limit=50&cursor=cursor-fixture", "x-api-key", "news-fixture-key"),
            ("https://qt.gtimg.cn/v1/news/RSS-Abc_12", "x-api-key", "other-fixture-key"),
            ("https://news.example.invalid/v1/stories/story_12-Abc", "x-api-key", "news-fixture-key"),
        ] {
            let (_, yushang_route) = yushang_http_target(&yushang_settings, yushang_address, &Method::GET).unwrap();
            let yushang_headers = yushang_headers(&yushang_settings, &yushang_route, &yushang_custom).unwrap();
            assert_eq!(yushang_headers[yushang_header], yushang_value);
            assert!(yushang_headers[yushang_header].is_sensitive());
            if matches!(yushang_route, YushangRoute::NewsService { .. }) {
                assert_eq!(yushang_headers.len(), 2);
                assert_eq!(yushang_headers["accept"], "application/json");
            }
        }
        let yushang_primary = Url::parse("wss://main.example.invalid/tenant/v1/news/stream").unwrap();
        assert!(yushang_scope_ws(&yushang_settings, &yushang_primary, "newshub.news.v1"));
        assert!(yushang_scope_sse(&yushang_settings, &Url::parse("https://main.example.invalid/tenant/v1/news/stream").unwrap()));
    }

    #[test]
    fn yushang_services_fail_closed_without_falling_back_to_other_routes() {
        let yushang_settings = yushang_network_fixture(false);
        for yushang_path in [
            "/v1/news/", "/v1/news//abc", "/v1/news/%41", "/v1/news/abc.def", "/v1/news/abc;params",
            "/v1/news/stream", "/v1/news/stream/sse-tickets", "/v1/stories", "/v1/stories/abc/more",
            "/v1/news/../news", "/v1/news/%2e%2e/news", "/v1/news#fragment", "/v1/news\\abc",
            "/v1/system/version", "/admin", "/v1/signals/rules", "/v1/models", "/v1/stream/replay", "/healthz",
            "/v1/news?api_key=pretend-key", "/v1/news?url=https%3A%2F%2Felse.example.invalid",
            "/v1/news?q=prefix%20main%2Dfixture%2Dkey", "/v1/news?limit=1&limit=99", "/v1/stories/main-fixture-key",
        ] {
            assert!(yushang_http_target(&yushang_settings, &format!("{YUSHANG_NEWS_BASE}{yushang_path}"), &Method::GET).is_err(), "{yushang_path}");
        }
        for yushang_method in [Method::HEAD, Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
            assert!(yushang_http_target(&yushang_settings, "https://news.example.invalid/v1/news", &yushang_method).is_err());
        }
        for yushang_target in [
            "https://qt.gtimg.cn/v1/news", "https://qt.gtimg.cn/q=test", "https://news.example.invalid./v1/news",
            "http://news.example.invalid/v1/news", "https://news.example.invalid:444/v1/news", "https://@news.example.invalid/v1/news",
        ] {
            assert!(yushang_http_target(&yushang_settings, yushang_target, &Method::GET).is_err(), "{yushang_target}");
        }
        assert!(!yushang_scope_ws(&yushang_settings, &Url::parse("wss://news.example.invalid/v1/news/stream").unwrap(), "newshub.news.v1"));
        assert!(!yushang_scope_sse(&yushang_settings, &Url::parse("https://news.example.invalid/v1/news/stream").unwrap()));
        for (yushang_id, yushang_base) in [(YUSHANG_NEWS_ID, YUSHANG_MORE_BASE), (YUSHANG_MORE_ID, YUSHANG_MORE_BASE)] {
            let yushang_route = YushangRoute::NewsService { yushang_id: yushang_id.into(), yushang_base: yushang_base.into() };
            assert!(yushang_headers(&yushang_settings, &yushang_route, &[]).is_err());
        }
        let mut yushang_missing = yushang_network_fixture(true);
        yushang_missing.yushang_public["yushang_services"][0]["base_url"] = json!("https://moved.example.invalid");
        assert!(yushang_http_target(&yushang_missing, "https://moved.example.invalid/v1/news", &Method::GET).is_err());
        let mut yushang_collision = yushang_network_fixture(true);
        yushang_collision.yushang_public["ai"]["base_url"] = json!(YUSHANG_NEWS_BASE);
        assert!(yushang_http_target(&yushang_collision, "https://news.example.invalid/chat/completions", &Method::POST).is_err());
    }

    #[test]
    fn yushang_services_private_plaintext_requires_standard_literal_and_data_key() {
        let yushang_key = format!("att_{}", "a".repeat(64));
        let yushang_settings = YushangSettings::yushang_fixture(json!({"yushang_services":[
            {"id":YUSHANG_NEWS_ID,"name":"内网新闻","base_url":"http://10.0.0.8:8101","enabled":true,"api_key":yushang_key}
        ]}));
        assert!(yushang_http_target(&yushang_settings, "http://10.0.0.8:8101/v1/news?limit=1", &Method::GET).is_ok());
        assert!(yushang_http_target(&yushang_settings, "http://10.8:8101/v1/news", &Method::GET).is_err());
        assert!(yushang_http_target(&yushang_settings, "http://10.0.0.8:8101/admin", &Method::GET).is_err());
    }

    #[test]
    fn yushang_webhook_target_requires_exact_placeholder_and_post() {
        let yushang_settings = YushangSettings::default();
        for yushang_literal in [
            "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fake-key",
            "https://oapi.dingtalk.com/robot/send?access_token=fake-token",
            "https://open.feishu.cn/open-apis/bot/v2/hook/fake-token",
            "https://example.invalid/robot/send",
        ] {
            assert!(yushang_http_target(&yushang_settings, yushang_literal, &Method::POST).is_err());
        }
        assert!(yushang_http_target(&yushang_settings, YUSHANG_SAVED_WEBHOOK, &Method::GET).is_err());
        assert!(yushang_http_target(&yushang_settings, YUSHANG_SAVED_WEBHOOK, &Method::POST).is_err());
    }

    #[test]
    fn yushang_webhook_routes_resolve_exact_slots_without_using_other_credentials() {
        use YushangWebhookPlatform::{Dingtalk, Feishu, Wecom};
        let yushang_settings = YushangSettings::yushang_fixture(json!({
            "newshub":{"api_key":"fixture-collector-key"},
            "push":{"platform":"wecom","url":"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture-wecom-token","yushang_routes":[
                {"platform":"feishu","url":"https://open.feishu.cn/open-apis/bot/v2/hook/fixture-feishu-token"},
                {"platform":"dingtalk","url":"https://oapi.dingtalk.com/robot/send?access_token=fixture-dingtalk-token"}
            ]}
        }));
        for (yushang_slot, yushang_platform, yushang_token) in [
            (YUSHANG_SAVED_WEBHOOK, Wecom, "fixture-wecom-token"),
            (Feishu.yushang_placeholder(), Feishu, "fixture-feishu-token"),
            (Dingtalk.yushang_placeholder(), Dingtalk, "fixture-dingtalk-token"),
        ] {
            let (yushang_url, yushang_route) = yushang_http_target(&yushang_settings, yushang_slot, &Method::POST).unwrap();
            assert_eq!(yushang_route, YushangRoute::Webhook(yushang_platform));
            assert!(yushang_url.as_str().ends_with(yushang_token));
            assert!(yushang_http_target(&yushang_settings, yushang_url.as_str(), &Method::POST).is_err());
            assert!(yushang_http_target(&yushang_settings, yushang_slot, &Method::GET).is_err());
            let yushang_headers = yushang_headers(&yushang_settings, &yushang_route, &[
                ("Authorization".into(), "fixture-collector-key".into()),
                ("Accept".into(), "fixture-feishu-token".into()),
            ]).unwrap();
            assert_eq!(yushang_headers.len(), 2);
            assert_eq!(yushang_headers["content-type"], "application/json");
            assert_eq!(yushang_headers["accept"], "application/json");
        }
        for yushang_target in [Wecom.yushang_placeholder(), "__pulse_selfhosted_saved_webhook_feishu__?x=1", "https://open.feishu.cn./v1/news"] {
            assert!(yushang_http_target(&yushang_settings, yushang_target, &Method::POST).is_err());
        }
        let mut yushang_collision = yushang_settings.clone();
        yushang_collision.yushang_public["ai"]["base_url"] = json!("https://open.feishu.cn./v1");
        assert!(yushang_http_target(&yushang_collision, Feishu.yushang_placeholder(), &Method::POST).is_err());
        yushang_collision.yushang_public["push"]["yushang_routes"] = json!([]);
        assert!(yushang_http_target(&yushang_collision, Dingtalk.yushang_placeholder(), &Method::POST).is_err());
        assert!(yushang_http_target(&yushang_settings, "http://127.0.0.1:8101/v1/news?q=fixture%252Dfeishu%252Dtoken", &Method::GET).is_err());
    }

    #[test]
    fn yushang_webhook_payload_and_receipt_never_forward_credential_fields() {
        use YushangWebhookPlatform::{Feishu, Wecom};
        let yushang_settings = YushangSettings::yushang_fixture(json!({
            "newshub":{"api_key": format!("att_{}", "a".repeat(64))},
            "push":{"platform":"wecom","yushang_routes":[
                {"platform":"feishu","url":"https://open.feishu.cn/open-apis/bot/v2/hook/fixture-feishu-token"}
            ]}
        }));
        let yushang_scope = yushang_settings.yushang_notify_scope().unwrap();
        let yushang_msg = r#"{"msg_type":"text","content":{"text":"测试通知"}}"#;
        assert!(yushang_http_body(&yushang_settings, &YushangRoute::Webhook(Feishu), Some(yushang_msg.into())).is_ok());
        assert!(yushang_webhook_body(&yushang_settings, Wecom, Some(yushang_msg)).is_err());
        assert!(yushang_http_body(&yushang_settings, &YushangRoute::Ai, Some(r#"{"q":"\u0066ixture-feishu-token"}"#.into())).is_err());
        for yushang_body in [
            r#"{"msg_type":"text","content":{"text":"\u0066ixture-feishu-token"}}"#.to_owned(),
            r#"{"msg_type":"text","content":{"text":"fixture%252Dfeishu%252Dtoken"}}"#.to_owned(),
            r#"{"msg_type":"text","content":{"text":"test","url":"https://example.invalid"}}"#.to_owned(),
            json!({"msg_type":"text","content":{"text":yushang_scope}}).to_string(),
        ] {
            assert!(yushang_webhook_body(&yushang_settings, Feishu, Some(&yushang_body)).is_err());
        }
        let yushang_receipt = yushang_webhook_response(StatusCode::OK, Feishu, Some(br#"{"code":1,"msg":"fixture-feishu-token"}"#));
        assert!(!yushang_receipt.to_string().contains("fixture-feishu-token"));
    }

    #[test]
    fn yushang_webhook_receipts_require_a_complete_unambiguous_platform_code() {
        use YushangWebhookPlatform::{Dingtalk, Feishu, Wecom};
        for (yushang_platform, yushang_body) in [
            (Wecom, r#"{"errcode":0,"errmsg":"ok"}"#),
            (Dingtalk, r#"{"errcode":0}"#),
            (Feishu, r#"{"code":0,"data":{"code":37}}"#),
            (Feishu, r#"{"StatusCode":0}"#),
            (Feishu, r#"{"code":0,"StatusCode":0}"#),
            (Feishu, r#"{"\u0063ode":0,"msg":"escaped quote: \" and braces: }{"}"#),
        ] {
            assert_eq!(yushang_webhook_code(yushang_platform, yushang_body.as_bytes()), Some(0));
        }
        for (yushang_platform, yushang_body) in [
            (Wecom, ""),
            (Wecom, "null"),
            (Wecom, r#"[{"errcode":0}]"#),
            (Wecom, r#"{"result":{"errcode":0}}"#),
            (Wecom, r#"{"errcode":"0"}"#),
            (Wecom, r#"{"errcode":0.0}"#),
            (Wecom, r#"{"errcode":45009,"errcode":0}"#),
            (Dingtalk, r#"{"code":0}"#),
            (Dingtalk, r#"{"errcode":false}"#),
            (Dingtalk, r#"{"errcode":0} trailing"#),
            (Feishu, r#"{"code":0,"StatusCode":1}"#),
            (Feishu, r#"{"code":1,"StatusCode":0}"#),
            (Feishu, r#"{"code":0,"StatusCode":null}"#),
            (Feishu, r#"{"code":0,"\u0063ode":11232}"#),
        ] {
            assert_eq!(yushang_webhook_code(yushang_platform, yushang_body.as_bytes()), None);
        }
    }

    #[test]
    fn yushang_webhook_response_keeps_http_status_but_never_echoes_upstream_text() {
        use YushangWebhookPlatform::{Dingtalk, Feishu, Wecom};
        for (yushang_status, yushang_platform, yushang_input, yushang_expected) in [
            (200, Wecom, Some(r#"{"errcode":0,"errmsg":"https://example.invalid/secret"}"#), (true, false, "ok")),
            (200, Wecom, Some(r#"{"errcode":45009}"#), (false, true, "rate_limited")),
            (200, Dingtalk, Some(r#"{"errcode":130101}"#), (false, true, "rate_limited")),
            (200, Feishu, Some(r#"{"code":11232}"#), (false, true, "rate_limited")),
            (200, Wecom, Some(r#"{"errcode":130101,"errmsg":"rate limit"}"#), (false, false, "platform_rejected")),
            (200, Feishu, Some(r#"{"code":11232,"StatusCode":0}"#), (false, false, "invalid_receipt")),
            (200, Feishu, Some(r#"{"msg":"https://example.invalid/secret"}"#), (false, false, "invalid_receipt")),
            (200, Wecom, None, (false, false, "delivery_unknown")),
            (204, Feishu, Some(""), (false, false, "invalid_receipt")),
            (302, Wecom, None, (false, false, "http_error")),
            (400, Feishu, Some(r#"{"code":0}"#), (false, false, "http_error")),
            (429, Wecom, None, (false, true, "rate_limited")),
            (503, Dingtalk, None, (false, false, "delivery_unknown")),
        ] {
            let yushang_result = yushang_webhook_response(
                StatusCode::from_u16(yushang_status).unwrap(), yushang_platform, yushang_input.map(str::as_bytes),
            );
            let yushang_body: Value = serde_json::from_str(yushang_result["body"].as_str().unwrap()).unwrap();
            let (yushang_accepted, yushang_retryable, yushang_code) = yushang_expected;
            assert_eq!(yushang_result["status"], json!(yushang_status));
            assert_eq!(yushang_body, json!({"accepted":yushang_accepted,"retryable":yushang_retryable,"code":yushang_code}));
        }
    }

    #[test]
    fn yushang_admin_probe_is_exact_local_get_without_secrets() {
        let yushang_settings = YushangSettings::default();
        let yushang_url = Url::parse("http://127.0.0.1:8101/healthz").unwrap();
        let yushang_route = yushang_scope_http(&yushang_settings, &yushang_url, &Method::GET).unwrap();
        assert_eq!(yushang_route, YushangRoute::LocalHealth);
        let yushang_probe_headers = yushang_headers(&yushang_settings, &yushang_route, &[
            ("Authorization".into(), "private".into()), ("X-API-Key".into(), "private".into()),
            ("Referer".into(), "private".into())]).unwrap();
        assert!(yushang_probe_headers.is_empty());
        assert!(yushang_scope_http(&yushang_settings, &yushang_url, &Method::POST).is_err());
        for yushang_other in ["http://127.0.0.1:8101/healthz?x=1", "http://127.0.0.1:8101/admin/api/state", "http://127.0.0.1:8111/healthz"] {
            assert_ne!(yushang_scope_http(&yushang_settings, &Url::parse(yushang_other).unwrap(), &Method::GET), Ok(YushangRoute::LocalHealth));
        }
    }
    #[test]
    fn yushang_path_scope_is_not_a_string_prefix() {
        let yushang_base = "https://example.org:9443/my/instance";
        for yushang_reject in [
            "https://example.org:9444/my/instance/v1/news",
            "https://else.example.org:9443/my/instance/v1/news",
            "https://example.org:9443/my/instance-other/v1/news",
            "https://example.org:9443/my/instance/v1/news%2Fadmin",
        ] {
            assert_eq!(
                yushang_relative(&Url::parse(yushang_reject).unwrap(), yushang_base, false),
                None
            );
        }
        assert_eq!(
            yushang_relative(
                &Url::parse("wss://example.org:9443/my/instance/v1/news/stream").unwrap(),
                yushang_base,
                true
            ),
            Some("/v1/news/stream")
        );
    }
    #[test]
    fn yushang_collector_excludes_cloud_and_account_routes() {
        for yushang_path in [
            "/v1/auth/login",
            "/v1/app/update",
            "/v1/ai/proxy/chat",
            "/v1/web/search",
            "/v1/film",
            "/v1/telemetry",
            "/v1/pay/orders",
        ] {
            assert!(!yushang_collector_rest(&Method::GET, yushang_path));
            assert!(!yushang_collector_rest(&Method::POST, yushang_path));
        }
        assert!(yushang_collector_rest(&Method::GET, "/v1/news"));
        assert!(yushang_collector_rest(
            &Method::POST,
            "/v1/news/stream/sse-tickets"
        ));
    }
}

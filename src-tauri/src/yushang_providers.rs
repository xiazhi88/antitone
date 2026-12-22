//! The renderer sees stable virtual origins and audited public metadata, never service roots.
use reqwest::Url;
use serde_json::{json, Value};

const YUSHANG_VIRTUAL_SUFFIX: &str = ".antitone-provider.invalid";
pub(crate) const YUSHANG_UNAVAILABLE_PROVIDER: &str = "unavailable";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct YushangProvider {
    pub(crate) yushang_id: String,
    pub(crate) yushang_provider_id: String,
    yushang_name: String,
    yushang_provider_name: String,
    pub(crate) yushang_root: Url,
    pub(crate) yushang_website: Url,
    pub(crate) yushang_claim_url: Url,
    pub(crate) yushang_primary: bool,
    pub(crate) yushang_signals_write: bool,
    pub(crate) yushang_status: &'static str,
}

pub(crate) fn yushang_provider_id(yushang_id: &str) -> bool {
    (1..=32).contains(&yushang_id.len())
        && yushang_id.as_bytes()[0].is_ascii_lowercase()
        && yushang_id.bytes().all(|yushang_byte| {
            yushang_byte.is_ascii_lowercase()
                || yushang_byte.is_ascii_digit()
                || yushang_byte == b'-'
        })
}

pub(crate) fn yushang_virtual_host(yushang_host: &str) -> bool {
    let yushang_host = yushang_host.trim_end_matches('.');
    yushang_host == &YUSHANG_VIRTUAL_SUFFIX[1..] || yushang_host.ends_with(YUSHANG_VIRTUAL_SUFFIX)
}

pub(crate) fn yushang_virtual_id(yushang_url: &Url) -> Option<&str> {
    let yushang_id = yushang_url
        .host_str()?
        .strip_suffix(YUSHANG_VIRTUAL_SUFFIX)?;
    yushang_provider_id(yushang_id).then_some(yushang_id)
}

pub(crate) fn yushang_public_link(yushang_raw: &str) -> Option<Url> {
    if yushang_raw.len() > 2048
        || !yushang_raw.starts_with("https://")
        || yushang_raw
            .chars()
            .any(|yushang_char| yushang_char.is_whitespace() || yushang_char.is_control())
    {
        return None;
    }
    let yushang_url = Url::parse(yushang_raw).ok()?;
    let yushang_host = match yushang_url.host()? {
        url::Host::Domain(yushang_host) => yushang_host,
        _ => return None,
    };
    let yushang_authority = yushang_raw[8..].split(['/', '?', '#']).next()?;
    if yushang_authority != yushang_host
        || yushang_raw.contains('\\')
        || yushang_url.port().is_some()
        || !yushang_url.username().is_empty()
        || yushang_url.password().is_some()
        || !yushang_host.contains('.')
        || yushang_host.ends_with('.')
        || yushang_virtual_host(yushang_host)
        || [
            ".localhost",
            ".local",
            ".internal",
            ".lan",
            ".home.arpa",
            ".test",
            ".example",
            ".onion",
        ]
        .iter()
        .any(|yushang_suffix| yushang_host.ends_with(yushang_suffix))
        || (!cfg!(test) && yushang_host.ends_with(".invalid"))
        || (yushang_url.as_str() != yushang_raw
            && yushang_url.as_str().strip_suffix('/') != Some(yushang_raw))
    {
        return None;
    }
    Some(yushang_url)
}

impl YushangProvider {
    pub(crate) fn yushang_decode(yushang_data: &Value) -> Option<Self> {
        let yushang_id = yushang_data["id"].as_str()?.to_owned();
        let yushang_provider_id = yushang_data["provider_id"].as_str()?.to_owned();
        if !yushang_provider_id_fn(&yushang_id)
            || !yushang_provider_id_fn(&yushang_provider_id)
            || yushang_id == YUSHANG_UNAVAILABLE_PROVIDER
            || yushang_data["min_api"].as_u64()? != 1
        {
            return None;
        }
        let yushang_root = yushang_public_link(yushang_data["root"].as_str()?)?;
        if yushang_root.path() != "/"
            || yushang_root.query().is_some()
            || yushang_root.fragment().is_some()
            || crate::yushang_settings::yushang_url(yushang_root.as_str()).is_err()
        {
            return None;
        }
        let yushang_website = yushang_public_link(yushang_data["website"].as_str()?)?;
        let yushang_claim_url = yushang_public_link(yushang_data["claim_url"].as_str()?)?;
        if yushang_website.host() != yushang_claim_url.host() {
            return None;
        }
        let yushang_text = |yushang_field: &str| {
            let yushang_text = yushang_data[yushang_field].as_str()?;
            (!yushang_text.trim().is_empty()
                && yushang_text.len() <= 256
                && !yushang_text.chars().any(char::is_control))
            .then(|| yushang_text.to_owned())
        };
        let yushang_status = match yushang_data["status"].as_str()? {
            "active" => "active",
            "maintenance" => "maintenance",
            "retired" => "retired",
            "revoked" => "revoked",
            _ => return None,
        };
        Some(Self {
            yushang_id,
            yushang_provider_id,
            yushang_root,
            yushang_website,
            yushang_claim_url,
            yushang_name: yushang_text("name")?,
            yushang_provider_name: yushang_text("provider_name")?,
            yushang_status,
            yushang_primary: yushang_data["primary"].as_bool()?,
            yushang_signals_write: yushang_data["signals_write"].as_bool()?,
        })
    }

    pub(crate) fn yushang_view(&self) -> Value {
        json!({"id":self.yushang_id, "provider_id":self.yushang_provider_id, "name":self.yushang_name,
            "provider_name":self.yushang_provider_name, "status":self.yushang_status, "primary":self.yushang_primary,
            "signals_write":self.yushang_signals_write, "website":self.yushang_website.as_str(), "claim_url":self.yushang_claim_url.as_str(), "min_api":1})
    }

    pub(crate) fn yushang_can_connect(&self) -> bool {
        self.yushang_primary && self.yushang_status == "active"
    }

    pub(crate) fn yushang_same_binding(&self, yushang_next: &Self) -> bool {
        self.yushang_id == yushang_next.yushang_id
            && self.yushang_provider_id == yushang_next.yushang_provider_id
            && self.yushang_root == yushang_next.yushang_root
            && ![self.yushang_status, yushang_next.yushang_status]
                .iter()
                .any(|yushang_status| matches!(*yushang_status, "retired" | "revoked"))
    }

    pub(crate) fn yushang_same_authority(&self, yushang_next: &Self) -> bool {
        self.yushang_same_binding(yushang_next)
            && self.yushang_primary == yushang_next.yushang_primary
            && self.yushang_signals_write == yushang_next.yushang_signals_write
            && self.yushang_status == yushang_next.yushang_status
    }
}

// Production catalog and in-memory settings fixtures stay independent.
pub(crate) fn yushang_provider(yushang_id: &str) -> Option<(YushangProvider, u64)> {
    if !yushang_provider_id(yushang_id) || yushang_id == YUSHANG_UNAVAILABLE_PROVIDER {
        return None;
    }
    #[cfg(test)]
    if let Some(yushang_entry) = yushang_test_entries()
        .iter()
        .find(|yushang_entry| yushang_entry.yushang_id == yushang_id)
    {
        return Some((yushang_entry.clone(), 1));
    }
    crate::yushang_catalog::yushang_catalog_provider(yushang_id)
}

pub(crate) fn yushang_provider_views() -> Value {
    #[cfg(test)]
    return Value::Array(
        yushang_test_entries()
            .iter()
            .map(YushangProvider::yushang_view)
            .collect(),
    );
    #[cfg(not(test))]
    return Value::Array(crate::yushang_catalog::yushang_catalog_views());
}

pub(crate) fn yushang_market_address(yushang_url: &Url) -> bool {
    let Some(yushang_host) = yushang_url
        .host_str()
        .map(|yushang_host| yushang_host.trim_end_matches('.'))
    else {
        return false;
    };
    #[cfg(test)]
    if yushang_test_entries()
        .iter()
        .any(|yushang_entry| yushang_entry.yushang_root.host_str() == Some(yushang_host))
    {
        return true;
    }
    yushang_virtual_host(yushang_host)
        || crate::yushang_catalog::yushang_reserved_market_host(yushang_host)
}

use yushang_provider_id as yushang_provider_id_fn;

#[cfg(test)]
fn yushang_test_entries() -> &'static [YushangProvider] {
    static YUSHANG_TEST_ENTRIES: std::sync::LazyLock<Vec<YushangProvider>> =
        std::sync::LazyLock::new(|| {
            [("alpha", "测试供应商", true, false), ("signal-provider", "测试预警授权", true, true), ("not-primary", "测试未授权主服务", false, false)]
            .into_iter().map(|(yushang_id, yushang_name, yushang_primary, yushang_signals)| YushangProvider::yushang_decode(&json!({
                "id":yushang_id,"provider_id":yushang_id,"name":yushang_name,"provider_name":yushang_name,
                "root":format!("https://{yushang_id}.market-fixture.invalid"),"website":"https://website-fixture.invalid/",
                "claim_url":"https://website-fixture.invalid/claim","primary":yushang_primary,"signals_write":yushang_signals,"status":"active","min_api":1,
            })).unwrap()).collect()
        });
    &YUSHANG_TEST_ENTRIES
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yushang_registry_has_strict_ids_and_only_public_metadata() {
        for yushang_bad in [
            "",
            "0x",
            "Alpha",
            "a_b",
            "a.b",
            "é",
            " a",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ] {
            assert!(!yushang_provider_id(yushang_bad));
        }
        assert!(yushang_provider_id("a000000000000000000000000000000-"));
        let yushang_views = yushang_provider_views();
        assert_eq!(yushang_views[0]["id"], "alpha");
        assert_eq!(yushang_views[0]["name"], "测试供应商");
        assert!(!yushang_views.to_string().contains("market-fixture.invalid"));
        assert!(yushang_views[0].get("root").is_none());
    }
}

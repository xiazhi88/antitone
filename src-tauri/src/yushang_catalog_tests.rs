use super::*;
use ring::signature::{Ed25519KeyPair, KeyPair};

fn yushang_fixture(
    yushang_revision: u64,
    yushang_root: &str,
    yushang_service_status: &str,
) -> Value {
    json!({"schema":"antitone.catalog/v1","revision":yushang_revision,"issued_at":1000,"expires_at":2000,"open":true,
        "services":[{"id":"market-case","provider_id":"fixture","name":"服务名","provider_name":"商家名","root":yushang_root,
            "website":"https://website-fixture.invalid/","claim_url":"https://website-fixture.invalid/claim","status":yushang_service_status,"primary":true,"signals_write":false,"min_api":1}]})
}

fn yushang_signed(yushang_payload: &str, yushang_key: &Ed25519KeyPair) -> Value {
    let yushang_sig: String = yushang_key
        .sign(yushang_payload.as_bytes())
        .as_ref()
        .iter()
        .map(|yushang_byte| format!("{yushang_byte:02x}"))
        .collect();
    json!({"payload":yushang_payload,"signature":yushang_sig})
}

#[test]
fn yushang_catalog_exact_utf8_and_nondecreasing_revisions() {
    let yushang_key = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
    let yushang_decode = |yushang_value| {
        YushangCatalogData::yushang_decode(yushang_value, yushang_key.public_key().as_ref())
    };
    let yushang_payload = yushang_fixture(5, "https://api-fixture.invalid/", "active").to_string();
    let yushang_signed_fixture = yushang_signed(&yushang_payload, &yushang_key);
    let yushang_catalog = yushang_decode(yushang_signed_fixture.clone()).unwrap();
    assert!(
        yushang_catalog.yushang_accepts(&yushang_decode(yushang_signed_fixture.clone()).unwrap())
    );
    assert_eq!(
        yushang_catalog.yushang_status(699),
        YushangCatalogStatus::Invalid
    );
    assert_eq!(
        yushang_catalog.yushang_status(700),
        YushangCatalogStatus::Ready
    );
    assert_eq!(
        yushang_catalog.yushang_status(1999),
        YushangCatalogStatus::Ready
    );
    assert_eq!(
        yushang_catalog.yushang_status(2000),
        YushangCatalogStatus::Expired
    );
    let mut yushang_tamper = yushang_signed_fixture.clone();
    yushang_tamper["payload"] = json!(format!("{yushang_payload} "));
    assert!(yushang_decode(yushang_tamper).is_none());
    let mut yushang_tamper = yushang_signed_fixture;
    yushang_tamper["signature"] =
        json!(yushang_tamper["signature"].as_str().unwrap().to_uppercase());
    assert!(yushang_decode(yushang_tamper).is_none());
    let yushang_load = |yushang_revision, yushang_status| {
        yushang_decode(yushang_signed(
            &yushang_fixture(
                yushang_revision,
                "https://api-fixture.invalid/",
                yushang_status,
            )
            .to_string(),
            &yushang_key,
        ))
        .unwrap()
    };
    assert!(!yushang_catalog.yushang_accepts(&yushang_load(4, "active")));
    assert!(!yushang_catalog.yushang_accepts(&yushang_load(5, "revoked")));
    assert!(yushang_catalog.yushang_accepts(&yushang_load(6, "revoked")));
    assert!(yushang_decode(yushang_signed(
        &yushang_payload.replacen("\"revision\":5", "\"revision\":4,\"revision\":5", 1),
        &yushang_key
    ))
    .is_none());
}

#[test]
fn yushang_catalog_cache_rechecks_signature_and_epochs_through_delisting() {
    let yushang_key = Ed25519KeyPair::from_seed_unchecked(&[8; 32]).unwrap();
    let yushang_load = |yushang_revision, yushang_host, yushang_status| {
        let yushang_signed = yushang_signed(
            &yushang_fixture(yushang_revision, yushang_host, yushang_status).to_string(),
            &yushang_key,
        );
        YushangCatalogData::yushang_decode(yushang_signed, yushang_key.public_key().as_ref())
            .unwrap()
    };
    let yushang_root = "https://api-fixture.invalid/";
    let mut yushang_state = YushangCatalogState {
        yushang_clock: Some(YushangCatalogClock::yushang_new(1100)),
        ..Default::default()
    };
    for (yushang_revision, yushang_host, yushang_status, yushang_expected_epoch) in [
        (1, yushang_root, "active", 1),
        (2, yushang_root, "active", 1),
        (3, yushang_root, "maintenance", 1),
        (4, yushang_root, "revoked", 4),
        (5, yushang_root, "active", 5),
        (6, "https://new-fixture.invalid/", "active", 6),
        (7, yushang_root, "active", 7),
    ] {
        let yushang_catalog = yushang_load(yushang_revision, yushang_host, yushang_status);
        let yushang_epochs = yushang_state.yushang_next_epochs(&yushang_catalog);
        assert_eq!(yushang_epochs["market-case"], yushang_expected_epoch);
        yushang_state.yushang_adopt(yushang_catalog, yushang_epochs);
    }
    assert!(yushang_state
        .yushang_reserved_hosts
        .contains("new-fixture.invalid"));
    let yushang_nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let yushang_path = std::env::temp_dir().join(format!(
        "antitone-catalog-{}-{yushang_nonce}.json",
        std::process::id()
    ));
    yushang_save_cache(
        &yushang_path,
        yushang_state.yushang_catalog.as_ref().unwrap(),
        1100,
        &yushang_state.yushang_epochs,
    )
    .unwrap();
    let (yushang_read, yushang_seen, yushang_epochs) =
        yushang_load_cache(&yushang_path, yushang_key.public_key().as_ref())
            .unwrap()
            .unwrap();
    assert_eq!(
        (
            yushang_read.yushang_revision,
            yushang_seen,
            yushang_epochs["market-case"]
        ),
        (7, 1100, 7)
    );
    assert!(yushang_load_cache(&yushang_path, &[0; 32]).is_err());
    let _ = std::fs::remove_file(yushang_path);
}

#[test]
fn yushang_catalog_date_and_urls_reject_ambiguous_or_private_values() {
    assert_eq!(yushang_http_date("Thu, 01 Jan 1970 00:00:01 GMT"), Some(1));
    assert_eq!(
        yushang_http_date("Sun, 06 Nov 1994 08:49:37 GMT"),
        Some(784111777)
    );
    assert!(yushang_http_date("Mon, 06 Nov 1994 08:49:37 GMT").is_none());
    assert!(yushang_http_date("Thu, 29 Feb 2001 00:00:00 GMT").is_none());
    for yushang_bad in [
        "https://127.0.0.1/",
        "https://[::1]/",
        "https://a.localhost/",
        "https://@api.invalid/",
        "https://api.invalid:443/",
        "https://api.invalid./",
        "https://api.invalid/a/../claim",
        "http://api.invalid/",
    ] {
        assert!(yushang_public_link(yushang_bad).is_none(), "{yushang_bad}");
    }
    let mut yushang_fixture = yushang_fixture(1, "https://api-fixture.invalid/", "active");
    assert!(YushangProvider::yushang_decode(&yushang_fixture["services"][0]).is_some());
    yushang_fixture["services"][0]["claim_url"] = json!("https://other.invalid/claim");
    assert!(YushangProvider::yushang_decode(&yushang_fixture["services"][0]).is_none());
    assert!(crate::yushang_browser_url("https://antione.cc/").is_ok());
    assert!(crate::yushang_browser_url("http://antione.cc/").is_err());
    assert!(crate::yushang_browser_url("https://antione.cc:443/").is_err());
    assert!(crate::yushang_browser_url("https://alpha.antitone-provider.invalid/").is_err());
}

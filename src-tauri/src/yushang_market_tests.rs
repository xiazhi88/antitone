use super::*;
use std::io::{Read, Write};

fn yushang_slot_fixture() -> YushangSlot {
    YushangSlot {
        yushang_epoch: 1,
        yushang_scope: "12341234123412341234123412341234".into(),
        yushang_lease: None,
        yushang_block: None,
        yushang_retry: None,
    }
}

#[test]
fn yushang_market_lease_state_stops_on_loss_and_never_implicitly_reopens() {
    use YushangMarketAction::{Background, Release, Status, Takeover};
    use YushangMarketStatus::{Conflict, Expired, Idle, Unavailable};
    let yushang_now = Instant::now();
    let mut yushang_slot = yushang_slot_fixture();
    assert_eq!(
        yushang_plan(&mut yushang_slot, Background, yushang_now),
        Err(Idle)
    );
    assert_eq!(
        yushang_plan(&mut yushang_slot, Takeover, yushang_now),
        Err(Idle)
    );
    assert_eq!(
        yushang_plan(&mut yushang_slot, Status, yushang_now),
        Ok(Some("open"))
    );
    let yushang_fixture = json!({"status":"ok","token":"ats_synthetic_token_2ad920","ttl":90,"expires_at":null,"customer_id":"sample-customer"});
    yushang_slot.yushang_lease = YushangLease::yushang_decode(&yushang_fixture, yushang_now, None);
    assert_eq!(
        yushang_plan(
            &mut yushang_slot,
            Status,
            yushang_now + Duration::from_secs(29)
        ),
        Ok(None)
    );
    assert_eq!(
        yushang_plan(
            &mut yushang_slot,
            Background,
            yushang_now + Duration::from_secs(30)
        ),
        Ok(Some("renew"))
    );
    assert_eq!(
        yushang_plan(
            &mut yushang_slot,
            Background,
            yushang_now + Duration::from_secs(90)
        ),
        Err(Conflict)
    );
    assert_eq!(
        yushang_plan(
            &mut yushang_slot,
            Status,
            yushang_now + Duration::from_secs(91)
        ),
        Err(Conflict)
    );
    assert_eq!(
        yushang_plan(
            &mut yushang_slot,
            Takeover,
            yushang_now + Duration::from_secs(91)
        ),
        Ok(Some("open"))
    );
    assert_eq!(
        yushang_plan(&mut yushang_slot, Release, yushang_now),
        Err(Idle)
    );
    assert_eq!(
        yushang_plan(&mut yushang_slot, Status, yushang_now),
        Err(Idle)
    );
    assert_eq!(
        yushang_session_failure(StatusCode::UNAUTHORIZED, None, true),
        Some(Conflict)
    );
    assert_eq!(
        yushang_session_failure(StatusCode::UNAUTHORIZED, None, false),
        Some(Unavailable)
    );
    assert_eq!(
        yushang_session_failure(StatusCode::FORBIDDEN, Some("expired"), true),
        Some(Expired)
    );
    assert_eq!(
        yushang_session_failure(StatusCode::FORBIDDEN, Some("write_forbidden"), true),
        None
    );
}

#[test]
fn yushang_market_client_ids_are_stable_per_service_and_private_per_process_state() {
    let mut yushang_market = YushangMarket::default();
    let yushang_one = yushang_market.yushang_client_id("alpha").unwrap();
    assert!(crate::yushang_updates::yushang_hex(&yushang_one, 16).is_some());
    assert_eq!(
        yushang_market.yushang_client_id("alpha").unwrap(),
        yushang_one
    );
    assert_ne!(
        yushang_market.yushang_client_id("signal-provider").unwrap(),
        yushang_one
    );
    assert_ne!(
        YushangMarket::default().yushang_client_id("alpha").unwrap(),
        yushang_one
    );
}

#[test]
fn yushang_market_receipts_validate_lifetime_and_customer_without_disclosing_them() {
    let yushang_now = Instant::now();
    let yushang_good = json!({"status":"ok","token":"ats_synthetic_token_2ad920","ttl":90,"expires_at":2400000000u64,"customer_id":"fixture-customer"});
    let yushang_lease = YushangLease::yushang_decode(&yushang_good, yushang_now, None).unwrap();
    for (yushang_field, yushang_value) in [
        ("ttl", json!(9000)),
        ("expires_at", json!(-1)),
        ("token", json!("invalid header \r\n")),
        ("customer_id", json!("different-customer")),
    ] {
        let mut yushang_bad = yushang_good.clone();
        yushang_bad[yushang_field] = yushang_value;
        assert!(
            YushangLease::yushang_decode(&yushang_bad, yushang_now, Some(&yushang_lease)).is_none()
        );
    }
    assert_eq!(
        YushangMarketStatus::Ok.yushang_result(yushang_lease.yushang_expires),
        json!({"status":"ok","expires_at":2400000000u64})
    );
}

#[test]
fn yushang_market_exchange_uses_mutually_exclusive_credentials_on_the_wire() {
    // Request builder is exercised against loopback with a test-only URL and known fake values.
    // Production endpoints come exclusively from a signed public HTTPS root and a public-only resolver.
    let yushang_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let yushang_root = Url::parse(&format!(
        "http://{}/",
        yushang_listener.local_addr().unwrap()
    ))
    .unwrap();
    let yushang_fixture_client = "12121212121212121212121212121212";
    let yushang_server = std::thread::spawn(move || {
        yushang_listener.set_nonblocking(true).unwrap();
        for (yushang_action, yushang_takeover) in [
            ("open", false),
            ("open", true),
            ("renew", false),
            ("release", false),
        ] {
            let yushang_until = std::time::Instant::now() + Duration::from_secs(5);
            let mut yushang_conn = loop {
                match yushang_listener.accept() {
                    Ok((yushang_conn, _)) => break yushang_conn,
                    Err(yushang_error)
                        if yushang_error.kind() == std::io::ErrorKind::WouldBlock
                            && std::time::Instant::now() < yushang_until =>
                    {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(yushang_error) => panic!("fixture not reached: {yushang_error}"),
                }
            };
            yushang_conn.set_nonblocking(false).unwrap();
            yushang_conn
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut yushang_received = Vec::new();
            let mut yushang_chunk = [0; 512];
            let yushang_head = loop {
                let yushang_read = yushang_conn.read(&mut yushang_chunk).unwrap();
                assert!(yushang_read > 0 && yushang_received.len() < 8192);
                yushang_received.extend_from_slice(&yushang_chunk[..yushang_read]);
                if let Some(yushang_at) = yushang_received
                    .windows(4)
                    .position(|yushang_part| yushang_part == b"\r\n\r\n")
                {
                    break yushang_at + 4;
                }
            };
            let yushang_headers = std::str::from_utf8(&yushang_received[..yushang_head])
                .unwrap()
                .to_ascii_lowercase();
            let yushang_size: usize = yushang_headers
                .lines()
                .find_map(|yushang_line| yushang_line.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            while yushang_received.len() < yushang_head + yushang_size {
                let yushang_read = yushang_conn.read(&mut yushang_chunk).unwrap();
                assert_ne!(yushang_read, 0);
                yushang_received.extend_from_slice(&yushang_chunk[..yushang_read]);
            }
            assert!(yushang_headers.starts_with("post /v1/session http/1.1\r\n"));
            let yushang_body: Value =
                serde_json::from_slice(&yushang_received[yushang_head..]).unwrap();
            assert_eq!(
                yushang_body,
                json!({"action":yushang_action,"client_id":yushang_fixture_client,"takeover":yushang_takeover})
            );
            if yushang_action == "open" {
                assert!(yushang_headers.contains("\r\nx-api-key: fixture-only-key\r\n"));
                assert!(!yushang_headers.contains("authorization:"));
            } else {
                assert!(yushang_headers
                    .contains("\r\nauthorization: bearer ats_fixture_only_token\r\n"));
                assert!(!yushang_headers.contains("x-api-key:"));
            }
            let (yushang_status, yushang_reply) = if yushang_action == "open" && !yushang_takeover {
                ("409 Conflict", r#"{"error":"conflict"}"#)
            } else {
                (
                    "200 OK",
                    r#"{"status":"ok","token":"ats_fixture_only_token","ttl":90,"expires_at":null,"customer_id":"fixture-customer"}"#,
                )
            };
            write!(yushang_conn,"HTTP/1.1 {yushang_status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{yushang_reply}",yushang_reply.len()).unwrap();
        }
    });
    tauri::async_runtime::block_on(async {
        let yushang_client = crate::yushang_client(false, true).unwrap();
        let yushang_request = |yushang_action, yushang_credential, yushang_takeover| {
            yushang_session_request(
                yushang_client,
                &yushang_root,
                yushang_action,
                yushang_fixture_client,
                yushang_credential,
                yushang_takeover,
            )
            .unwrap()
        };
        assert!(matches!(
            yushang_exchange(
                yushang_request("open", "fixture-only-key", false),
                false,
                None
            )
            .await,
            Err((YushangMarketStatus::Conflict, true))
        ));
        let yushang_open = yushang_exchange(
            yushang_request("open", "fixture-only-key", true),
            false,
            None,
        )
        .await
        .unwrap()
        .unwrap();
        let yushang_renew = yushang_exchange(
            yushang_request("renew", &yushang_open.yushang_token, false),
            false,
            Some(&yushang_open),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(yushang_exchange(
            yushang_request("release", &yushang_renew.yushang_token, false),
            true,
            Some(&yushang_renew)
        )
        .await
        .unwrap()
        .is_none());
    });
    yushang_server.join().unwrap();
}

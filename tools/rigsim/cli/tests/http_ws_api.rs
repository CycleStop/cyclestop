//! End-to-end loopback TCP integration tests for `rigsim-cli` HTTP/1.1 + RFC-6455 WebSocket API.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use rigsim_cli::{
    HeadlessMockHost, HttpAutomationServer, HttpServerConfig, HttpServerError, RigSimRuntime,
    websocket_accept_key,
};
use rigsim_core::{EngineConfig, PeripheralEffect};
use serde_json::{Value, json};

struct HttpRawResponse {
    status_code: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpRawResponse {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|err| {
            panic!(
                "failed to decode JSON response ({err}): {}",
                String::from_utf8_lossy(&self.body)
            )
        })
    }

    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

fn http_request(
    addr: SocketAddr,
    method: &str,
    target: &str,
    token: Option<&str>,
    body: Option<&str>,
) -> HttpRawResponse {
    let mut stream = TcpStream::connect(addr).expect("connect loopback HTTP server");
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .unwrap();

    let payload = body.unwrap_or("");
    let mut req = format!("{method} {target} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n");
    if let Some(tok) = token {
        req.push_str(&format!("Authorization: Bearer {tok}\r\n"));
    }
    if body.is_some() {
        req.push_str("Content-Type: application/json\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", payload.len()));
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).unwrap();
    if !payload.is_empty() {
        stream.write_all(payload.as_bytes()).unwrap();
    }
    stream.flush().unwrap();

    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("HTTP response must contain header separator");
    let head = std::str::from_utf8(&raw[..split]).unwrap();
    let body_bytes = raw[split + 4..].to_vec();

    let mut lines = head.split("\r\n");
    let status_line = lines.next().expect("status line");
    let status_code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .expect("status code")
        .parse()
        .expect("numeric status code");

    let mut headers = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
    }

    HttpRawResponse {
        status_code,
        headers,
        body: body_bytes,
    }
}

/// Reads a single unmasked server->client RFC-6455 frame from `stream` (with leftover buffer).
fn read_ws_frame(stream: &mut TcpStream, leftover: &mut Vec<u8>) -> (u8, Vec<u8>) {
    let ensure_bytes = |stream: &mut TcpStream, buf: &mut Vec<u8>, needed: usize| {
        let mut chunk = [0u8; 512];
        while buf.len() < needed {
            let n = stream.read(&mut chunk).expect("read WS bytes");
            assert!(n > 0, "unexpected EOF while reading WebSocket frame");
            buf.extend_from_slice(&chunk[..n]);
        }
    };

    ensure_bytes(stream, leftover, 2);
    let opcode = leftover[0] & 0x0F;
    let masked = (leftover[1] & 0x80) != 0;
    assert!(!masked, "server->client WS frames must not be masked");
    let len_code = leftover[1] & 0x7F;

    let (header_len, payload_len) = match len_code {
        0..=125 => (2usize, usize::from(len_code)),
        126 => {
            ensure_bytes(stream, leftover, 4);
            let n = u16::from_be_bytes([leftover[2], leftover[3]]) as usize;
            (4usize, n)
        }
        127 => {
            ensure_bytes(stream, leftover, 10);
            let n = u64::from_be_bytes([
                leftover[2],
                leftover[3],
                leftover[4],
                leftover[5],
                leftover[6],
                leftover[7],
                leftover[8],
                leftover[9],
            ]) as usize;
            (10usize, n)
        }
        _ => unreachable!(),
    };

    ensure_bytes(stream, leftover, header_len + payload_len);
    let payload = leftover[header_len..header_len + payload_len].to_vec();
    leftover.drain(..header_len + payload_len);
    (opcode, payload)
}

/// Sends a masked client->server RFC-6455 frame.
fn write_masked_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) {
    let mask = [0x12, 0x34, 0x56, 0x78];
    let mut frame = Vec::with_capacity(payload.len() + 8);
    frame.push(0x80 | (opcode & 0x0F));
    assert!(payload.len() <= 125);
    frame.push(0x80 | (payload.len() as u8));
    frame.extend_from_slice(&mask);
    for (i, &b) in payload.iter().enumerate() {
        frame.push(b ^ mask[i % 4]);
    }
    stream.write_all(&frame).unwrap();
    stream.flush().unwrap();
}

fn spawn_test_server(
    bearer_token: Option<String>,
) -> (
    Arc<HeadlessMockHost>,
    Arc<RigSimRuntime>,
    HttpAutomationServer,
) {
    let host = Arc::new(HeadlessMockHost::new());
    let runtime = Arc::new(RigSimRuntime::new(EngineConfig::default(), host.clone()));
    runtime.start().unwrap();
    let server = HttpAutomationServer::start(
        Arc::clone(&runtime),
        HttpServerConfig {
            bind_addr: "127.0.0.1:0".to_string(),
            bearer_token,
            ws_snapshot_interval_ms: 200,
        },
    )
    .expect("start loopback HTTP server");
    (host, runtime, server)
}

#[test]
fn rest_api_full_lifecycle_controls_engine_and_host() {
    let (host, runtime, server) = spawn_test_server(None);
    let addr = server.local_addr();

    // 1. GET /api/v1/health
    let health = http_request(addr, "GET", "/api/v1/health", None, None);
    assert_eq!(health.status_code, 200);
    let health_json = health.json();
    assert_eq!(health_json["ok"], true);
    assert_eq!(health_json["host"]["is_advertising"], true);
    assert_eq!(health_json["host"]["peripheral_supported"], true);

    // 2. GET /api/v1/state
    let state = http_request(addr, "GET", "/api/v1/state", None, None);
    assert_eq!(state.status_code, 200);
    let state_json = state.json();
    assert_eq!(state_json["snapshot"]["profile"], "standard");
    assert_eq!(state_json["snapshot"]["role"], "trainer_only");
    let seq_after_init = state_json["snapshot"]["latest_log_seq"].as_u64().unwrap();
    assert!(seq_after_init >= 1);

    // 3. POST /api/v1/profile -> magene-strict
    let prof = http_request(
        addr,
        "POST",
        "/api/v1/profile",
        None,
        Some(&json!({"profile": "magene-strict"}).to_string()),
    );
    assert_eq!(prof.status_code, 200);
    let prof_json = prof.json();
    assert_eq!(prof_json["snapshot"]["profile"], "magene-strict");
    assert_eq!(prof_json["snapshot"]["power_range"]["minimum"], 50);
    assert_eq!(prof_json["snapshot"]["power_range"]["maximum"], 1500);
    assert_eq!(prof_json["snapshot"]["power_range"]["increment"], 5);
    assert!(host.rebuild_count() >= 1);

    // 4. POST /api/v1/role -> composite
    let role = http_request(
        addr,
        "POST",
        "/api/v1/role",
        None,
        Some(&json!({"role": "composite"}).to_string()),
    );
    assert_eq!(role.status_code, 200);
    assert_eq!(role.json()["snapshot"]["role"], "composite");

    // 5. POST /api/v1/rider
    let rider = http_request(
        addr,
        "POST",
        "/api/v1/rider",
        None,
        Some(
            &json!({
                "pedaling": false,
                "cadence_rpm": 94.0,
                "base_power_watts": 215.0,
                "hr_bpm": 152,
                "battery_level": 77
            })
            .to_string(),
        ),
    );
    assert_eq!(rider.status_code, 200);
    let rider_json = rider.json();
    assert_eq!(rider_json["snapshot"]["is_pedaling"], false);
    assert_eq!(rider_json["snapshot"]["heart_rate_bpm"], 152);
    assert_eq!(rider_json["snapshot"]["battery_level"], 77);

    // Switch HR to power-linked mode via hr_mode.
    let hr_linked = http_request(
        addr,
        "POST",
        "/api/v1/rider",
        None,
        Some(&json!({"pedaling": true, "hr_mode": "power_linked"}).to_string()),
    );
    assert_eq!(hr_linked.status_code, 200);
    assert_eq!(
        hr_linked.json()["snapshot"]["heart_rate_power_linked"],
        true
    );

    // 6. POST /api/v1/faults
    let faults = http_request(
        addr,
        "POST",
        "/api/v1/faults",
        None,
        Some(
            &json!({
                "timeout": true,
                "zombie": true,
                "guard4": true,
                "reset_unsupported": true,
                "delay_ms": 180,
                "spike_watts": 1750,
                "hr_contact_lost": true,
                "hr_16bit": true,
                "hr_include_rr": true
            })
            .to_string(),
        ),
    );
    assert_eq!(faults.status_code, 200);
    let fjson = faults.json();
    let af = &fjson["snapshot"]["active_faults"];
    assert_eq!(af["timeout"], true);
    assert_eq!(af["zombie_silent"], true);
    assert_eq!(af["guard4_notify_only"], true);
    assert_eq!(af["response_delay_ms"], 180);
    assert_eq!(af["power_spike_watts"], 1750);
    assert_eq!(af["hr_contact_lost"], true);
    assert_eq!(af["hr_16bit_format"], true);
    assert_eq!(af["hr_include_rr"], true);
    assert_eq!(fjson["snapshot"]["control_point_indicate"], false);

    // Clear just spike_watts via null, then clear all faults.
    let clear_spike = http_request(
        addr,
        "POST",
        "/api/v1/faults",
        None,
        Some(&json!({"spike_watts": null}).to_string()),
    );
    assert_eq!(clear_spike.status_code, 200);
    assert!(clear_spike.json()["snapshot"]["active_faults"]["power_spike_watts"].is_null());

    let clear_all = http_request(
        addr,
        "POST",
        "/api/v1/faults",
        None,
        Some(&json!({"clear": true}).to_string()),
    );
    assert_eq!(clear_all.status_code, 200);
    assert_eq!(clear_all.json()["snapshot"]["control_point_indicate"], true);
    assert_eq!(
        clear_all.json()["snapshot"]["active_faults"]["timeout"],
        false
    );

    // 7. POST /api/v1/actions/emit-status
    let emit_lost = http_request(
        addr,
        "POST",
        "/api/v1/actions/emit-status",
        None,
        Some(&json!({"kind": "control_lost"}).to_string()),
    );
    assert_eq!(emit_lost.status_code, 200);
    assert!(host.applied_effects().iter().any(|e| matches!(
        e,
        PeripheralEffect::NotifyOrIndicate { payload, .. } if payload == &[0xFF]
    )));

    // 8. POST /api/v1/actions/drop
    let drop_resp = http_request(
        addr,
        "POST",
        "/api/v1/actions/drop",
        None,
        Some(&json!({"resume_after_ms": 1500}).to_string()),
    );
    assert_eq!(drop_resp.status_code, 200);
    assert_eq!(host.disconnect_count(), 1);

    // 9. POST /api/v1/cli
    let cli_resp = http_request(
        addr,
        "POST",
        "/api/v1/cli",
        None,
        Some(&json!({"line": "status"}).to_string()),
    );
    assert_eq!(cli_resp.status_code, 200);
    assert_eq!(cli_resp.json()["action"], "status");

    let cli_bad = http_request(
        addr,
        "POST",
        "/api/v1/cli",
        None,
        Some(&json!({"line": "not-a-valid-command"}).to_string()),
    );
    assert_eq!(cli_bad.status_code, 400);

    // 10. GET /api/v1/logs?since_seq=seq_after_init
    let logs = http_request(
        addr,
        "GET",
        &format!("/api/v1/logs?since_seq={seq_after_init}"),
        None,
        None,
    );
    assert_eq!(logs.status_code, 200);
    let entries = logs.json()["entries"].as_array().unwrap().clone();
    assert!(!entries.is_empty());
    assert!(
        entries
            .iter()
            .all(|e| e["seq"].as_u64().unwrap() > seq_after_init)
    );

    server.stop();
    runtime.stop();
}

#[test]
fn bearer_token_auth_rejects_401_and_accepts_200() {
    let (_host, runtime, server) = spawn_test_server(Some("top-secret-token".to_string()));
    let addr = server.local_addr();

    // Missing token -> 401
    let missing = http_request(addr, "GET", "/api/v1/state", None, None);
    assert_eq!(missing.status_code, 401);
    assert_eq!(missing.header("www-authenticate"), Some("Bearer"));

    // Wrong token -> 401
    let wrong = http_request(addr, "GET", "/api/v1/state", Some("wrong-token"), None);
    assert_eq!(wrong.status_code, 401);

    // Valid token -> 200
    let ok_health = http_request(
        addr,
        "GET",
        "/api/v1/health",
        Some("top-secret-token"),
        None,
    );
    assert_eq!(ok_health.status_code, 200);
    assert_eq!(ok_health.json()["ok"], true);

    let ok_post = http_request(
        addr,
        "POST",
        "/api/v1/profile",
        Some("top-secret-token"),
        Some(&json!({"profile": "wahoo-rollr"}).to_string()),
    );
    assert_eq!(ok_post.status_code, 200);
    assert_eq!(ok_post.json()["snapshot"]["profile"], "wahoo-rollr");

    server.stop();
    runtime.stop();
}

#[test]
fn non_loopback_bind_without_bearer_token_is_rejected() {
    let host = Arc::new(HeadlessMockHost::new());
    let runtime = Arc::new(RigSimRuntime::new(EngineConfig::default(), host));

    let res = HttpAutomationServer::start(
        Arc::clone(&runtime),
        HttpServerConfig {
            bind_addr: "0.0.0.0:0".to_string(),
            bearer_token: None,
            ws_snapshot_interval_ms: 500,
        },
    );
    assert!(matches!(
        res,
        Err(HttpServerError::TokenRequiredForNonLoopback(_))
    ));

    // Whitespace-only token must also be rejected.
    let res_blank = HttpAutomationServer::start(
        runtime,
        HttpServerConfig {
            bind_addr: "0.0.0.0:0".to_string(),
            bearer_token: Some("   ".to_string()),
            ws_snapshot_interval_ms: 500,
        },
    );
    assert!(matches!(
        res_blank,
        Err(HttpServerError::TokenRequiredForNonLoopback(_))
    ));
}

#[test]
fn rfc6455_websocket_handshake_streams_live_events_and_handles_ping_close() {
    let (_host, runtime, server) = spawn_test_server(Some("ws-secret".to_string()));
    let addr = server.local_addr();

    // Unauthenticated WS upgrade must be rejected with 401.
    let unauth = http_request(addr, "GET", "/api/v1/events", None, None);
    assert_eq!(unauth.status_code, 401);

    // Perform raw RFC-6455 handshake with Bearer Token.
    let mut ws = TcpStream::connect(addr).expect("connect WS");
    ws.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
    ws.set_write_timeout(Some(Duration::from_secs(3))).unwrap();

    let client_key = "dGhlIHNhbXBsZSBub25jZQ==";
    let upgrade_req = format!(
        "GET /api/v1/events HTTP/1.1\r\n\
         Host: {addr}\r\n\
         Authorization: Bearer ws-secret\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Key: {client_key}\r\n\
         Sec-WebSocket-Version: 13\r\n\r\n"
    );
    ws.write_all(upgrade_req.as_bytes()).unwrap();
    ws.flush().unwrap();

    // Read HTTP 101 handshake response (keeping any trailing bytes already belonging to WS frame 1).
    let mut buf = Vec::new();
    let mut tmp = [0u8; 512];
    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        let n = ws.read(&mut tmp).expect("read WS handshake");
        assert!(n > 0, "EOF during WS handshake");
        buf.extend_from_slice(&tmp[..n]);
    };

    let handshake_head = std::str::from_utf8(&buf[..header_end]).unwrap();
    assert!(
        handshake_head.starts_with("HTTP/1.1 101 Switching Protocols\r\n"),
        "unexpected handshake: {handshake_head}"
    );
    let expected_accept = websocket_accept_key(client_key);
    assert!(
        handshake_head.contains(&format!("Sec-WebSocket-Accept: {expected_accept}")),
        "missing/wrong Sec-WebSocket-Accept in handshake: {handshake_head}"
    );
    let mut leftover = buf[header_end + 4..].to_vec();

    // Frame 1: initial live snapshot JSON frame.
    let (opcode, payload) = read_ws_frame(&mut ws, &mut leftover);
    assert_eq!(opcode, 0x1, "expected text frame");
    let first_event: Value = serde_json::from_slice(&payload).expect("valid JSON snapshot frame");
    assert_eq!(first_event["type"], "snapshot");
    assert_eq!(first_event["snapshot"]["profile"], "standard");

    // Trigger a state change via HTTP POST and verify live log event arrives over WS.
    let post_resp = http_request(
        addr,
        "POST",
        "/api/v1/faults",
        Some("ws-secret"),
        Some(&json!({"timeout": true}).to_string()),
    );
    assert_eq!(post_resp.status_code, 200);

    let mut saw_fault_log = false;
    for _ in 0..8 {
        let (op, frame_bytes) = read_ws_frame(&mut ws, &mut leftover);
        assert_eq!(op, 0x1);
        let ev: Value = serde_json::from_slice(&frame_bytes).unwrap();
        if ev["type"] == "log" && ev["entry"]["characteristic"] == "FAULT" {
            saw_fault_log = true;
            break;
        }
    }
    assert!(
        saw_fault_log,
        "expected live FAULT log frame over WebSocket"
    );

    // Send RFC-6455 Ping frame and verify Pong reply echoes payload.
    write_masked_ws_frame(&mut ws, 0x9, b"rigsim-ping");
    let mut saw_pong = false;
    for _ in 0..8 {
        let (op, frame_bytes) = read_ws_frame(&mut ws, &mut leftover);
        if op == 0xA {
            assert_eq!(frame_bytes, b"rigsim-ping");
            saw_pong = true;
            break;
        }
    }
    assert!(saw_pong, "expected Pong frame matching Ping payload");

    // Send RFC-6455 Close frame and verify Close echo.
    write_masked_ws_frame(&mut ws, 0x8, &[]);
    let mut saw_close = false;
    for _ in 0..8 {
        let (op, _) = read_ws_frame(&mut ws, &mut leftover);
        if op == 0x8 {
            saw_close = true;
            break;
        }
    }
    assert!(saw_close, "expected Close frame acknowledgement");

    server.stop();
    runtime.stop();
}

#[test]
fn rest_api_m2_roles_scripts_and_extended_faults() {
    let (_host, runtime, server) = spawn_test_server(None);
    let addr = server.local_addr();

    // 1. Switch through new M2 roles: cps, csc, fec
    for (role_input, expected_role, expected_adv) in [
        ("cps", "power_meter_only", "1818"),
        ("csc", "csc_only", "1816"),
        (
            "fec",
            "fec_trainer_only",
            "6E40FEC1-B5A3-F393-E0A9-E50E24DCCA9E",
        ),
    ] {
        let resp = http_request(
            addr,
            "POST",
            "/api/v1/role",
            None,
            Some(&json!({"role": role_input}).to_string()),
        );
        assert_eq!(resp.status_code, 200);
        assert_eq!(resp.json()["snapshot"]["role"], expected_role);
        assert_eq!(
            runtime.gatt_spec().advertised_service_uuids,
            vec![expected_adv.to_string()]
        );
    }

    // 2. POST /api/v1/script with built-in preset
    let ramp = http_request(
        addr,
        "POST",
        "/api/v1/script",
        None,
        Some(&json!({"preset": "ramp"}).to_string()),
    );
    assert_eq!(ramp.status_code, 200);
    assert_eq!(ramp.json()["snapshot"]["active_script"], "ramp_step");
    assert_eq!(ramp.json()["snapshot"]["script_step_total"], 4);

    // 3. POST /api/v1/script with custom JSON steps array
    let custom = http_request(
        addr,
        "POST",
        "/api/v1/script",
        None,
        Some(
            &json!({
                "steps": [
                    {"duration_ms": 5000, "is_pedaling": true, "cadence_rpm": 88.0, "base_power_watts": 195.0},
                    {"duration_ms": 4000, "is_pedaling": false, "cadence_rpm": 0.0, "base_power_watts": 0.0}
                ]
            })
            .to_string(),
        ),
    );
    assert_eq!(custom.status_code, 200);
    assert_eq!(custom.json()["snapshot"]["active_script"], "custom");
    assert_eq!(custom.json()["snapshot"]["script_step_total"], 2);

    // Invalid script payload -> 400
    let bad_script = http_request(
        addr,
        "POST",
        "/api/v1/script",
        None,
        Some(&json!({"steps": []}).to_string()),
    );
    assert_eq!(bad_script.status_code, 400);

    // Stop script -> none
    let stop_script = http_request(
        addr,
        "POST",
        "/api/v1/script",
        None,
        Some(&json!({"preset": "none"}).to_string()),
    );
    assert_eq!(stop_script.status_code, 200);
    assert_eq!(stop_script.json()["snapshot"]["active_script"], "none");

    // 4. POST /api/v1/faults with counter_rollover & negative_power_drift_watts
    let m2_faults = http_request(
        addr,
        "POST",
        "/api/v1/faults",
        None,
        Some(
            &json!({
                "counter_rollover": true,
                "negative_power_drift_watts": -8
            })
            .to_string(),
        ),
    );
    assert_eq!(m2_faults.status_code, 200);
    let m2_fjson = m2_faults.json();
    assert_eq!(
        m2_fjson["snapshot"]["active_faults"]["counter_rollover_test"],
        true
    );
    assert_eq!(
        m2_fjson["snapshot"]["active_faults"]["negative_power_drift_watts"],
        -8
    );
    assert_eq!(m2_fjson["snapshot"]["cps_crank_revs"], 65_530);
    assert_eq!(m2_fjson["snapshot"]["csc_wheel_revs"], 65_530);

    // Clear negative_power_drift_watts via null
    let clear_drift = http_request(
        addr,
        "POST",
        "/api/v1/faults",
        None,
        Some(&json!({"negative_power_drift_watts": null}).to_string()),
    );
    assert_eq!(clear_drift.status_code, 200);
    assert!(
        clear_drift.json()["snapshot"]["active_faults"]["negative_power_drift_watts"].is_null()
    );

    // 5. POST /api/v1/rider with hr_speed_multiplier
    let hr_speed = http_request(
        addr,
        "POST",
        "/api/v1/rider",
        None,
        Some(&json!({"hr_mode": "power_linked", "hr_speed_multiplier": 10.0}).to_string()),
    );
    assert_eq!(hr_speed.status_code, 200);
    assert_eq!(hr_speed.json()["snapshot"]["hr_speed_multiplier"], 10.0);

    let bad_hr_speed = http_request(
        addr,
        "POST",
        "/api/v1/rider",
        None,
        Some(&json!({"hr_speed_multiplier": 50.0}).to_string()),
    );
    assert_eq!(bad_hr_speed.status_code, 400);

    server.stop();
    runtime.stop();
}

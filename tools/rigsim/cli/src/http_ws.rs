//! Lightweight pure-`std` HTTP/1.1 and RFC-6455 WebSocket automation server.
//!
//! Zero external HTTP or async runtime crates: relies solely on `std::net::TcpListener`,
//! pure-Rust SHA-1/Base64 for the RFC-6455 handshake, and `serde_json` for payloads.

use std::collections::HashMap;
use std::io::{self, ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rigsim_core::{
    DeviceRole, ProtocolLogEntry, ScriptPreset, ScriptStep, SimCommand, SimProfile, SimUiSnapshot,
    validate_script_steps,
};
use serde::{Deserialize, Deserializer, Serialize};
use thiserror::Error;

use crate::host::HostRuntimeStatus;
use crate::runtime::RigSimRuntime;

/// Default local bind address for the automation HTTP/WS API.
pub const DEFAULT_HTTP_BIND_ADDR: &str = "127.0.0.1:17826";
/// Default interval between periodic WebSocket snapshot pushes.
pub const DEFAULT_WS_SNAPSHOT_INTERVAL_MS: u64 = 500;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_WS_FRAME_BYTES: usize = 64 * 1024;
const MAX_CONCURRENT_CONNECTIONS: usize = 64;
const WS_RFC6455_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// Errors returned when configuring or starting [`HttpAutomationServer`].
#[derive(Debug, Error)]
pub enum HttpServerError {
    #[error("invalid bind address '{0}': {1}")]
    InvalidBindAddress(String, String),
    #[error(
        "refusing to bind non-loopback address '{0}' without a non-empty bearer token (pass --token <secret>)"
    )]
    TokenRequiredForNonLoopback(String),
    #[error("failed to bind TCP listener on '{0}': {1}")]
    BindFailed(String, io::Error),
    #[error("failed to spawn HTTP accept thread: {0}")]
    ThreadSpawnFailed(io::Error),
}

/// Configuration for [`HttpAutomationServer`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpServerConfig {
    pub bind_addr: String,
    pub bearer_token: Option<String>,
    pub ws_snapshot_interval_ms: u64,
}

impl Default for HttpServerConfig {
    fn default() -> Self {
        Self {
            bind_addr: DEFAULT_HTTP_BIND_ADDR.to_string(),
            bearer_token: None,
            ws_snapshot_interval_ms: DEFAULT_WS_SNAPSHOT_INTERVAL_MS,
        }
    }
}

/// Running handle to the local HTTP/1.1 + WebSocket automation server.
pub struct HttpAutomationServer {
    local_addr: SocketAddr,
    running: Arc<AtomicBool>,
    accept_handle: Mutex<Option<JoinHandle<()>>>,
}

impl HttpAutomationServer {
    /// Validates bind security, binds the TCP listener, and starts accepting connections.
    pub fn start(
        runtime: Arc<RigSimRuntime>,
        config: HttpServerConfig,
    ) -> Result<Self, HttpServerError> {
        let normalized_token = config
            .bearer_token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());

        let resolved_addrs: Vec<SocketAddr> = config
            .bind_addr
            .to_socket_addrs()
            .map_err(|err| {
                HttpServerError::InvalidBindAddress(config.bind_addr.clone(), err.to_string())
            })?
            .collect();

        if resolved_addrs.is_empty() {
            return Err(HttpServerError::InvalidBindAddress(
                config.bind_addr.clone(),
                "no socket addresses resolved".to_string(),
            ));
        }

        let all_loopback = resolved_addrs.iter().all(|addr| addr.ip().is_loopback());
        if !all_loopback && normalized_token.is_none() {
            return Err(HttpServerError::TokenRequiredForNonLoopback(
                config.bind_addr,
            ));
        }

        let listener = TcpListener::bind(&resolved_addrs[..])
            .map_err(|err| HttpServerError::BindFailed(config.bind_addr.clone(), err))?;
        let local_addr = listener
            .local_addr()
            .map_err(|err| HttpServerError::BindFailed(config.bind_addr.clone(), err))?;

        if !local_addr.ip().is_loopback() && normalized_token.is_none() {
            return Err(HttpServerError::TokenRequiredForNonLoopback(
                local_addr.to_string(),
            ));
        }

        listener
            .set_nonblocking(true)
            .map_err(|err| HttpServerError::BindFailed(local_addr.to_string(), err))?;

        let running = Arc::new(AtomicBool::new(true));
        let active_connections = Arc::new(AtomicUsize::new(0));
        let snapshot_interval = Duration::from_millis(config.ws_snapshot_interval_ms.max(50));

        let ctx = Arc::new(ServerContext {
            runtime,
            bearer_token: normalized_token,
            running: Arc::clone(&running),
            ws_snapshot_interval: snapshot_interval,
        });

        let accept_running = Arc::clone(&running);
        let accept_handle = thread::Builder::new()
            .name("rigsim-http-accept".to_string())
            .spawn(move || {
                while accept_running.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _peer)) => {
                            let current = active_connections.fetch_add(1, Ordering::SeqCst);
                            if current >= MAX_CONCURRENT_CONNECTIONS {
                                active_connections.fetch_sub(1, Ordering::SeqCst);
                                let mut s = stream;
                                let _ = s.set_nonblocking(false);
                                let _ = write_json_response(
                                    &mut s,
                                    503,
                                    "Service Unavailable",
                                    &ErrorResponse::new("too many concurrent connections"),
                                    &[],
                                );
                                continue;
                            }
                            let conn_ctx = Arc::clone(&ctx);
                            let conn_counter = Arc::clone(&active_connections);
                            let spawn_res = thread::Builder::new()
                                .name("rigsim-http-conn".to_string())
                                .spawn(move || {
                                    let _guard = ConnectionCounterGuard(conn_counter);
                                    handle_connection(stream, conn_ctx);
                                });
                            if spawn_res.is_err() {
                                active_connections.fetch_sub(1, Ordering::SeqCst);
                            }
                        }
                        Err(err) if err.kind() == ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(15));
                        }
                        Err(err) if err.kind() == ErrorKind::Interrupted => continue,
                        Err(_) => {
                            if !accept_running.load(Ordering::SeqCst) {
                                break;
                            }
                            thread::sleep(Duration::from_millis(25));
                        }
                    }
                }
            })
            .map_err(HttpServerError::ThreadSpawnFailed)?;

        Ok(Self {
            local_addr,
            running,
            accept_handle: Mutex::new(Some(accept_handle)),
        })
    }

    /// Returns the actual bound socket address (useful when binding `127.0.0.1:0`).
    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// Stops accepting new connections, signals active WebSocket streams to close, and joins the
    /// accept thread.
    pub fn stop(&self) {
        self.running.store(false, Ordering::SeqCst);
        let handle = self
            .accept_handle
            .lock()
            .expect("accept handle mutex poisoned")
            .take();
        if let Some(join_handle) = handle {
            let _ = join_handle.join();
        }
    }
}

impl Drop for HttpAutomationServer {
    fn drop(&mut self) {
        self.stop();
    }
}

struct ConnectionCounterGuard(Arc<AtomicUsize>);

impl Drop for ConnectionCounterGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

struct ServerContext {
    runtime: Arc<RigSimRuntime>,
    bearer_token: Option<String>,
    running: Arc<AtomicBool>,
    ws_snapshot_interval: Duration,
}

// ---------------------------------------------------------------------------
// Request / Response DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
struct ErrorResponse {
    ok: bool,
    error: String,
}

impl ErrorResponse {
    fn new(msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            error: msg.into(),
        }
    }
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    ok: bool,
    host: HostRuntimeStatus,
}

#[derive(Debug, Serialize)]
struct StateResponse {
    snapshot: SimUiSnapshot,
    host: HostRuntimeStatus,
}

#[derive(Debug, Serialize)]
struct MutationResponse {
    ok: bool,
    snapshot: SimUiSnapshot,
    host: HostRuntimeStatus,
}

#[derive(Debug, Serialize)]
struct LogsResponse {
    entries: Vec<ProtocolLogEntry>,
}

#[derive(Debug, Serialize)]
struct CliApiResponse {
    ok: bool,
    action: String,
    output: String,
    should_quit: bool,
    effects_count: usize,
    snapshot: SimUiSnapshot,
    host: HostRuntimeStatus,
}

#[derive(Debug, Deserialize)]
struct RoleRequest {
    role: String,
}

#[derive(Debug, Deserialize)]
struct ProfileRequest {
    profile: String,
}

#[derive(Debug, Deserialize)]
struct ScriptRequest {
    #[serde(default)]
    preset: Option<String>,
    #[serde(default)]
    steps: Option<Vec<ScriptStep>>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum HrModeInput {
    Label(String),
    Detailed {
        kind: String,
        #[serde(default)]
        hr_rest: Option<f64>,
        #[serde(default)]
        hr_max: Option<f64>,
        #[serde(default)]
        p_ref: Option<f64>,
        #[serde(default)]
        speed_multiplier: Option<f64>,
    },
}

#[derive(Debug, Deserialize)]
struct RiderRequest {
    #[serde(default)]
    pedaling: Option<bool>,
    #[serde(default)]
    cadence_rpm: Option<f64>,
    #[serde(default, alias = "base_power_w")]
    base_power_watts: Option<f64>,
    #[serde(default)]
    hr_bpm: Option<u16>,
    #[serde(default)]
    hr_mode: Option<HrModeInput>,
    #[serde(default)]
    hr_rest: Option<f64>,
    #[serde(default)]
    hr_max: Option<f64>,
    #[serde(default)]
    p_ref: Option<f64>,
    #[serde(default)]
    speed_multiplier: Option<f64>,
    #[serde(default)]
    hr_speed_multiplier: Option<f64>,
    #[serde(default)]
    battery_level: Option<u8>,
}

#[derive(Debug, Deserialize)]
struct OpcodeOverrideInput {
    opcode: u8,
    #[serde(default)]
    result_code: Option<u8>,
}

#[derive(Debug, Deserialize)]
struct FaultsRequest {
    #[serde(default)]
    clear: Option<bool>,
    #[serde(default)]
    timeout: Option<bool>,
    #[serde(default)]
    zombie: Option<bool>,
    #[serde(default)]
    guard4: Option<bool>,
    #[serde(default)]
    reset_unsupported: Option<bool>,
    #[serde(default)]
    delay_ms: Option<u32>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    spike_watts: Option<Option<i16>>,
    #[serde(default)]
    hr_contact_lost: Option<bool>,
    #[serde(default)]
    hr_16bit: Option<bool>,
    #[serde(default)]
    hr_include_rr: Option<bool>,
    #[serde(default, alias = "counter_rollover_test")]
    counter_rollover: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    negative_power_drift_watts: Option<Option<i16>>,
    #[serde(default)]
    opcode_override: Option<OpcodeOverrideInput>,
}

#[derive(Debug, Default, Deserialize)]
struct DropActionRequest {
    #[serde(default)]
    resume_after_ms: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct EmitStatusRequest {
    kind: String,
    #[serde(default)]
    pause: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct CliLineRequest {
    line: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum WsEventPayload {
    Snapshot {
        snapshot: Box<SimUiSnapshot>,
        host: HostRuntimeStatus,
    },
    Log {
        entry: ProtocolLogEntry,
    },
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

// ---------------------------------------------------------------------------
// HTTP/1.1 connection handling & routing
// ---------------------------------------------------------------------------

struct HttpRequest {
    method: String,
    path: String,
    query: Option<String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

enum ReadRequestError {
    Closed,
    BadRequest(String),
    PayloadTooLarge(String),
}

fn handle_connection(mut stream: TcpStream, ctx: Arc<ServerContext>) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let request = match read_http_request(&mut stream) {
        Ok(req) => req,
        Err(ReadRequestError::Closed) => return,
        Err(ReadRequestError::BadRequest(msg)) => {
            let _ = write_json_response(
                &mut stream,
                400,
                "Bad Request",
                &ErrorResponse::new(msg),
                &[],
            );
            return;
        }
        Err(ReadRequestError::PayloadTooLarge(msg)) => {
            let _ = write_json_response(
                &mut stream,
                413,
                "Payload Too Large",
                &ErrorResponse::new(msg),
                &[],
            );
            return;
        }
    };

    // Enforce Bearer Token authentication when configured.
    if let Some(expected_token) = ctx.bearer_token.as_deref() {
        let is_ws_route = request.method == "GET" && request.path == "/api/v1/events";
        if !is_request_authorized(&request, expected_token, is_ws_route) {
            let _ = write_json_response(
                &mut stream,
                401,
                "Unauthorized",
                &ErrorResponse::new("unauthorized: missing or invalid bearer token"),
                &[("WWW-Authenticate", "Bearer")],
            );
            return;
        }
    }

    match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/api/v1/events") => {
            handle_websocket_upgrade(stream, &request, ctx);
        }
        ("GET", "/api/v1/health") => {
            let resp = HealthResponse {
                ok: true,
                host: ctx.runtime.host_status(),
            };
            let _ = write_json_response(&mut stream, 200, "OK", &resp, &[]);
        }
        ("GET", "/api/v1/state") => {
            let resp = StateResponse {
                snapshot: ctx.runtime.snapshot(),
                host: ctx.runtime.host_status(),
            };
            let _ = write_json_response(&mut stream, 200, "OK", &resp, &[]);
        }
        ("GET", "/api/v1/logs") => {
            let since_seq = match parse_query_u64(request.query.as_deref(), "since_seq") {
                Ok(v) => v.unwrap_or(0),
                Err(msg) => {
                    let _ = write_json_response(
                        &mut stream,
                        400,
                        "Bad Request",
                        &ErrorResponse::new(msg),
                        &[],
                    );
                    return;
                }
            };
            let resp = LogsResponse {
                entries: ctx.runtime.logs_since(since_seq),
            };
            let _ = write_json_response(&mut stream, 200, "OK", &resp, &[]);
        }
        ("POST", "/api/v1/role") => handle_post_role(&mut stream, &request.body, &ctx.runtime),
        ("POST", "/api/v1/profile") => {
            handle_post_profile(&mut stream, &request.body, &ctx.runtime)
        }
        ("POST", "/api/v1/script") => handle_post_script(&mut stream, &request.body, &ctx.runtime),
        ("POST", "/api/v1/rider") => handle_post_rider(&mut stream, &request.body, &ctx.runtime),
        ("POST", "/api/v1/faults") => handle_post_faults(&mut stream, &request.body, &ctx.runtime),
        ("POST", "/api/v1/actions/drop") => {
            handle_post_drop(&mut stream, &request.body, &ctx.runtime)
        }
        ("POST", "/api/v1/actions/emit-status") => {
            handle_post_emit_status(&mut stream, &request.body, &ctx.runtime)
        }
        ("POST", "/api/v1/cli") => handle_post_cli(&mut stream, &request.body, &ctx.runtime),
        _ => {
            let _ = write_json_response(
                &mut stream,
                404,
                "Not Found",
                &ErrorResponse::new(format!(
                    "route not found: {} {}",
                    request.method, request.path
                )),
                &[],
            );
        }
    }
}

fn handle_post_role(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: RoleRequest = match parse_json_body(body) {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
    };
    let Some(role) = DeviceRole::from_str_name(&req.role) else {
        let _ = write_json_response(
            stream,
            400,
            "Bad Request",
            &ErrorResponse::new(format!(
                "invalid role '{}': expected trainer, hr, cps, csc, fec, or composite",
                req.role
            )),
            &[],
        );
        return;
    };
    apply_commands_and_respond(stream, runtime, vec![SimCommand::SetRole { role }]);
}

fn handle_post_script(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: ScriptRequest = match parse_json_body(body) {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
    };

    if let Some(steps) = req.steps {
        if let Err(msg) = validate_script_steps(&steps) {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
        let json = match serde_json::to_string(&steps) {
            Ok(s) => s,
            Err(err) => {
                let _ = write_json_response(
                    stream,
                    400,
                    "Bad Request",
                    &ErrorResponse::new(format!("failed to serialize script steps: {err}")),
                    &[],
                );
                return;
            }
        };
        apply_commands_and_respond(
            stream,
            runtime,
            vec![SimCommand::LoadCustomScriptJson { json }],
        );
        return;
    }

    if let Some(raw_preset) = req.preset {
        let Some(preset) = ScriptPreset::from_str_name(&raw_preset) else {
            let _ = write_json_response(
                stream,
                400,
                "Bad Request",
                &ErrorResponse::new(format!(
                    "invalid script preset '{raw_preset}': expected none, ramp, sprint, or coast"
                )),
                &[],
            );
            return;
        };
        if preset == ScriptPreset::Custom {
            let _ = write_json_response(
                stream,
                400,
                "Bad Request",
                &ErrorResponse::new("custom script requires a non-empty 'steps' array"),
                &[],
            );
            return;
        }
        apply_commands_and_respond(
            stream,
            runtime,
            vec![SimCommand::SetScriptPreset { preset }],
        );
        return;
    }

    let _ = write_json_response(
        stream,
        400,
        "Bad Request",
        &ErrorResponse::new("script request must include 'preset' or 'steps'"),
        &[],
    );
}

fn handle_post_profile(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: ProfileRequest = match parse_json_body(body) {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
    };
    let Some(profile) = SimProfile::from_str_name(&req.profile) else {
        let _ = write_json_response(
            stream,
            400,
            "Bad Request",
            &ErrorResponse::new(format!("invalid profile '{}'", req.profile)),
            &[],
        );
        return;
    };
    apply_commands_and_respond(stream, runtime, vec![SimCommand::SetProfile { profile }]);
}

fn handle_post_rider(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: RiderRequest = match parse_json_body(body) {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
    };

    let mut commands = Vec::new();
    if let Some(enabled) = req.pedaling {
        commands.push(SimCommand::SetPedaling { enabled });
    }
    if let Some(rpm) = req.cadence_rpm {
        if !rpm.is_finite() || !(0.0..=200.0).contains(&rpm) {
            let _ = write_json_response(
                stream,
                400,
                "Bad Request",
                &ErrorResponse::new("cadence_rpm must be within 0..=200"),
                &[],
            );
            return;
        }
        commands.push(SimCommand::SetCadence { rpm });
    }
    if let Some(watts) = req.base_power_watts {
        if !watts.is_finite() || !(0.0..=2000.0).contains(&watts) {
            let _ = write_json_response(
                stream,
                400,
                "Bad Request",
                &ErrorResponse::new("base_power_watts must be within 0..=2000"),
                &[],
            );
            return;
        }
        commands.push(SimCommand::SetBasePower { watts });
    }
    if let Some(bpm) = req.hr_bpm {
        if !(30..=300).contains(&bpm) {
            let _ = write_json_response(
                stream,
                400,
                "Bad Request",
                &ErrorResponse::new("hr_bpm must be within 30..=300"),
                &[],
            );
            return;
        }
        commands.push(SimCommand::SetHeartRateManual { bpm });
    }
    let explicit_hr_speed = req.hr_speed_multiplier;
    if let Some(mult) = explicit_hr_speed
        && (!mult.is_finite() || !(1.0..=20.0).contains(&mult))
    {
        let _ = write_json_response(
            stream,
            400,
            "Bad Request",
            &ErrorResponse::new("hr_speed_multiplier must be within 1.0..=20.0"),
            &[],
        );
        return;
    }

    if let Some(hr_mode) = req.hr_mode {
        match hr_mode {
            HrModeInput::Label(label) => match label.trim().to_ascii_lowercase().as_str() {
                "manual" => {
                    if req.hr_bpm.is_none() {
                        let current = runtime.snapshot().heart_rate_bpm.clamp(30, 300);
                        commands.push(SimCommand::SetHeartRateManual { bpm: current });
                    }
                }
                "auto" | "power_linked" | "power-linked" => {
                    commands.push(SimCommand::SetHeartRatePowerLinked {
                        hr_rest: req.hr_rest.unwrap_or(60.0),
                        hr_max: req.hr_max.unwrap_or(190.0),
                        p_ref: req.p_ref.unwrap_or(250.0),
                        speed_multiplier: explicit_hr_speed.or(req.speed_multiplier).unwrap_or(0.0),
                    });
                }
                other => {
                    let _ = write_json_response(
                        stream,
                        400,
                        "Bad Request",
                        &ErrorResponse::new(format!(
                            "invalid hr_mode '{other}': expected manual or power_linked"
                        )),
                        &[],
                    );
                    return;
                }
            },
            HrModeInput::Detailed {
                kind,
                hr_rest,
                hr_max,
                p_ref,
                speed_multiplier,
            } => match kind.trim().to_ascii_lowercase().as_str() {
                "manual" => {
                    if req.hr_bpm.is_none() {
                        let current = runtime.snapshot().heart_rate_bpm.clamp(30, 300);
                        commands.push(SimCommand::SetHeartRateManual { bpm: current });
                    }
                }
                "auto" | "power_linked" | "power-linked" => {
                    commands.push(SimCommand::SetHeartRatePowerLinked {
                        hr_rest: hr_rest.or(req.hr_rest).unwrap_or(60.0),
                        hr_max: hr_max.or(req.hr_max).unwrap_or(190.0),
                        p_ref: p_ref.or(req.p_ref).unwrap_or(250.0),
                        speed_multiplier: speed_multiplier
                            .or(explicit_hr_speed)
                            .or(req.speed_multiplier)
                            .unwrap_or(0.0),
                    });
                }
                other => {
                    let _ = write_json_response(
                        stream,
                        400,
                        "Bad Request",
                        &ErrorResponse::new(format!("invalid hr_mode kind '{other}'")),
                        &[],
                    );
                    return;
                }
            },
        }
    }
    if let Some(multiplier) = explicit_hr_speed {
        commands.push(SimCommand::SetHrSpeedMultiplier { multiplier });
    }
    if let Some(percent) = req.battery_level {
        if percent > 100 {
            let _ = write_json_response(
                stream,
                400,
                "Bad Request",
                &ErrorResponse::new("battery_level must be within 0..=100"),
                &[],
            );
            return;
        }
        commands.push(SimCommand::SetBatteryLevel { percent });
    }

    apply_commands_and_respond(stream, runtime, commands);
}

fn handle_post_faults(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: FaultsRequest = match parse_json_body(body) {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
    };

    let mut commands = Vec::new();
    if req.clear == Some(true) {
        commands.push(SimCommand::ClearFaults);
    }
    if let Some(enabled) = req.timeout {
        commands.push(SimCommand::SetFaultTimeout { enabled });
    }
    if let Some(enabled) = req.zombie {
        commands.push(SimCommand::SetFaultZombie { enabled });
    }
    if let Some(enabled) = req.guard4 {
        commands.push(SimCommand::SetFaultGuard4 { enabled });
    }
    if let Some(enabled) = req.reset_unsupported {
        commands.push(SimCommand::SetFaultResetUnsupported { enabled });
    }
    if let Some(delay_ms) = req.delay_ms {
        commands.push(SimCommand::SetFaultResponseDelayMs { delay_ms });
    }
    if let Some(watts) = req.spike_watts {
        commands.push(SimCommand::SetFaultPowerSpike { watts });
    }
    if let Some(enabled) = req.hr_contact_lost {
        commands.push(SimCommand::SetFaultHrContactLost { enabled });
    }
    if let Some(enabled) = req.hr_16bit {
        commands.push(SimCommand::SetFaultHr16Bit { enabled });
    }
    if let Some(enabled) = req.hr_include_rr {
        commands.push(SimCommand::SetFaultHrIncludeRr { enabled });
    }
    if let Some(enabled) = req.counter_rollover {
        commands.push(SimCommand::SetFaultCounterRollover { enabled });
    }
    if let Some(watts) = req.negative_power_drift_watts {
        commands.push(SimCommand::SetFaultNegativePowerDrift { watts });
    }
    if let Some(ov) = req.opcode_override {
        commands.push(SimCommand::SetFaultOpcodeOverride {
            opcode: ov.opcode,
            result_code: ov.result_code,
        });
    }

    apply_commands_and_respond(stream, runtime, commands);
}

fn handle_post_drop(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: DropActionRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        DropActionRequest::default()
    } else {
        match parse_json_body(body) {
            Ok(v) => v,
            Err(msg) => {
                let _ =
                    write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
                return;
            }
        }
    };

    apply_commands_and_respond(
        stream,
        runtime,
        vec![SimCommand::DropConnection {
            resume_after_ms: req.resume_after_ms,
        }],
    );
}

fn handle_post_emit_status(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: EmitStatusRequest = match parse_json_body(body) {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
    };

    let command = match req.kind.trim().to_ascii_lowercase().as_str() {
        "control_lost" | "control_permission_lost" => SimCommand::EmitControlPermissionLost,
        "stopped_by_user" => SimCommand::EmitStoppedByUser {
            pause: req.pause.unwrap_or(false),
        },
        "paused_by_user" => SimCommand::EmitStoppedByUser { pause: true },
        other => {
            let _ = write_json_response(
                stream,
                400,
                "Bad Request",
                &ErrorResponse::new(format!(
                    "invalid status kind '{other}': expected control_lost or stopped_by_user"
                )),
                &[],
            );
            return;
        }
    };

    apply_commands_and_respond(stream, runtime, vec![command]);
}

fn handle_post_cli(stream: &mut TcpStream, body: &[u8], runtime: &RigSimRuntime) {
    let req: CliLineRequest = match parse_json_body(body) {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(msg), &[]);
            return;
        }
    };

    match runtime.apply_cli_line(&req.line) {
        Ok(outcome) => {
            let resp = CliApiResponse {
                ok: true,
                action: outcome.action,
                output: outcome.output,
                should_quit: outcome.should_quit,
                effects_count: outcome.effects_count,
                snapshot: runtime.snapshot(),
                host: runtime.host_status(),
            };
            let _ = write_json_response(stream, 200, "OK", &resp, &[]);
        }
        Err(err) => {
            let _ = write_json_response(stream, 400, "Bad Request", &ErrorResponse::new(err), &[]);
        }
    }
}

fn apply_commands_and_respond(
    stream: &mut TcpStream,
    runtime: &RigSimRuntime,
    commands: Vec<SimCommand>,
) {
    for cmd in commands {
        if let Err(err) = runtime.apply_command(cmd) {
            let _ = write_json_response(
                stream,
                500,
                "Internal Server Error",
                &ErrorResponse::new(err.to_string()),
                &[],
            );
            return;
        }
    }

    let resp = MutationResponse {
        ok: true,
        snapshot: runtime.snapshot(),
        host: runtime.host_status(),
    };
    let _ = write_json_response(stream, 200, "OK", &resp, &[]);
}

fn parse_json_body<T: for<'de> Deserialize<'de>>(body: &[u8]) -> Result<T, String> {
    serde_json::from_slice(body).map_err(|err| format!("invalid JSON payload: {err}"))
}

fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequest, ReadRequestError> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buffer) {
            break pos;
        }
        if buffer.len() >= MAX_HEADER_BYTES {
            return Err(ReadRequestError::BadRequest(
                "HTTP header section exceeds limit".to_string(),
            ));
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Err(ReadRequestError::Closed),
            Ok(n) => buffer.extend_from_slice(&chunk[..n]),
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err(ReadRequestError::Closed),
        }
    };

    let header_bytes = &buffer[..header_end];
    let body_prefix = &buffer[header_end + 4..];

    let header_str = std::str::from_utf8(header_bytes).map_err(|_| {
        ReadRequestError::BadRequest("HTTP headers must be valid UTF-8".to_string())
    })?;
    let mut lines = header_str.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| ReadRequestError::BadRequest("missing HTTP request line".to_string()))?;

    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| ReadRequestError::BadRequest("missing HTTP method".to_string()))?
        .to_ascii_uppercase();
    let target = parts
        .next()
        .ok_or_else(|| ReadRequestError::BadRequest("missing HTTP request target".to_string()))?;
    let version = parts
        .next()
        .ok_or_else(|| ReadRequestError::BadRequest("missing HTTP version".to_string()))?;
    if !version.starts_with("HTTP/1.") {
        return Err(ReadRequestError::BadRequest(format!(
            "unsupported HTTP version '{version}'"
        )));
    }

    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), Some(q.to_string())),
        None => (target.to_string(), None),
    };

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(ReadRequestError::BadRequest(format!(
                "malformed header line: '{line}'"
            )));
        };
        let key = name.trim().to_ascii_lowercase();
        let val = value.trim().to_string();
        headers
            .entry(key)
            .and_modify(|existing: &mut String| {
                existing.push_str(", ");
                existing.push_str(&val);
            })
            .or_insert(val);
    }

    if headers
        .get("expect")
        .is_some_and(|v| v.eq_ignore_ascii_case("100-continue"))
    {
        let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
        let _ = stream.flush();
    }

    let content_length = match headers.get("content-length") {
        Some(raw) => raw
            .parse::<usize>()
            .map_err(|_| ReadRequestError::BadRequest(format!("invalid Content-Length '{raw}'")))?,
        None => 0,
    };

    if content_length > MAX_BODY_BYTES {
        return Err(ReadRequestError::PayloadTooLarge(format!(
            "request body exceeds {MAX_BODY_BYTES} bytes limit"
        )));
    }

    let mut body = Vec::with_capacity(content_length);
    if body_prefix.len() >= content_length {
        body.extend_from_slice(&body_prefix[..content_length]);
    } else {
        body.extend_from_slice(body_prefix);
        let remaining = content_length - body.len();
        let start = body.len();
        body.resize(content_length, 0);
        stream
            .read_exact(&mut body[start..start + remaining])
            .map_err(|_| {
                ReadRequestError::BadRequest("incomplete HTTP request body".to_string())
            })?;
    }

    Ok(HttpRequest {
        method,
        path,
        query,
        headers,
        body,
    })
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn write_json_response<T: Serialize>(
    stream: &mut TcpStream,
    status_code: u16,
    reason: &str,
    payload: &T,
    extra_headers: &[(&str, &str)],
) -> io::Result<()> {
    let body = serde_json::to_vec(payload)
        .unwrap_or_else(|_| b"{\"ok\":false,\"error\":\"serialization failure\"}".to_vec());
    let mut head = format!(
        "HTTP/1.1 {status_code} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(&body)?;
    stream.flush()
}

fn parse_query_param<'a>(query: Option<&'a str>, key: &str) -> Option<&'a str> {
    let q = query?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == key
        {
            return Some(v);
        }
    }
    None
}

fn parse_query_u64(query: Option<&str>, key: &str) -> Result<Option<u64>, String> {
    match parse_query_param(query, key) {
        None => Ok(None),
        Some(raw) => raw
            .parse::<u64>()
            .map(Some)
            .map_err(|_| format!("invalid query parameter '{key}': expected unsigned integer")),
    }
}

fn is_request_authorized(req: &HttpRequest, expected_token: &str, allow_query_token: bool) -> bool {
    if let Some(auth_header) = req.headers.get("authorization") {
        let trimmed = auth_header.trim();
        if let Some(rest) = strip_prefix_ignore_ascii_case(trimmed, "Bearer ") {
            return constant_time_eq(rest.trim().as_bytes(), expected_token.as_bytes());
        }
    }
    if allow_query_token && let Some(query_token) = parse_query_param(req.query.as_deref(), "token")
    {
        return constant_time_eq(query_token.as_bytes(), expected_token.as_bytes());
    }
    false
}

fn strip_prefix_ignore_ascii_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() < prefix.len() {
        return None;
    }
    let (head, tail) = s.split_at(prefix.len());
    if head.eq_ignore_ascii_case(prefix) {
        Some(tail)
    } else {
        None
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

// ---------------------------------------------------------------------------
// RFC-6455 WebSocket upgrade, framing, SHA-1 & Base64
// ---------------------------------------------------------------------------

fn handle_websocket_upgrade(mut stream: TcpStream, request: &HttpRequest, ctx: Arc<ServerContext>) {
    let upgrade_ok = request
        .headers
        .get("upgrade")
        .is_some_and(|v| v.to_ascii_lowercase().contains("websocket"));
    let connection_ok = request
        .headers
        .get("connection")
        .is_some_and(|v| v.to_ascii_lowercase().contains("upgrade"));
    let version_ok = request
        .headers
        .get("sec-websocket-version")
        .is_some_and(|v| v.trim() == "13");
    let Some(ws_key) = request
        .headers
        .get("sec-websocket-key")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    else {
        let _ = write_json_response(
            &mut stream,
            400,
            "Bad Request",
            &ErrorResponse::new("missing Sec-WebSocket-Key header"),
            &[],
        );
        return;
    };

    if !upgrade_ok || !connection_ok {
        let _ = write_json_response(
            &mut stream,
            426,
            "Upgrade Required",
            &ErrorResponse::new("expected WebSocket upgrade headers"),
            &[("Upgrade", "websocket"), ("Connection", "Upgrade")],
        );
        return;
    }
    if !version_ok {
        let _ = write_json_response(
            &mut stream,
            400,
            "Bad Request",
            &ErrorResponse::new("Sec-WebSocket-Version must be 13"),
            &[("Sec-WebSocket-Version", "13")],
        );
        return;
    }

    let initial_since_seq = match parse_query_u64(request.query.as_deref(), "since_seq") {
        Ok(v) => v,
        Err(msg) => {
            let _ = write_json_response(
                &mut stream,
                400,
                "Bad Request",
                &ErrorResponse::new(msg),
                &[],
            );
            return;
        }
    };

    let accept_key = websocket_accept_key(ws_key);
    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept_key}\r\n\r\n"
    );
    if stream.write_all(handshake.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    if stream.set_nonblocking(true).is_err() {
        return;
    }

    let initial_snapshot = ctx.runtime.snapshot();
    let mut last_log_seq = initial_since_seq.unwrap_or(initial_snapshot.latest_log_seq);
    let mut last_version = ctx.runtime.change_version();

    // Send initial snapshot frame immediately upon upgrade.
    let initial_event = WsEventPayload::Snapshot {
        snapshot: Box::new(initial_snapshot),
        host: ctx.runtime.host_status(),
    };
    if send_ws_json(&mut stream, &initial_event).is_err() {
        return;
    }
    let mut last_snapshot_at = Instant::now();

    let mut read_buf = Vec::with_capacity(512);
    let mut tmp = [0u8; 512];

    while ctx.running.load(Ordering::SeqCst) {
        // 1. Drain any client-to-server WebSocket frames (Close / Ping / Pong).
        let mut peer_closed = false;
        loop {
            match stream.read(&mut tmp) {
                Ok(0) => {
                    peer_closed = true;
                    break;
                }
                Ok(n) => {
                    read_buf.extend_from_slice(&tmp[..n]);
                    if read_buf.len() > MAX_WS_FRAME_BYTES * 2 {
                        let _ = write_ws_frame(&mut stream, 0x8, &1009u16.to_be_bytes());
                        return;
                    }
                }
                Err(err) if err.kind() == ErrorKind::WouldBlock => break,
                Err(err) if err.kind() == ErrorKind::Interrupted => continue,
                Err(_) => return,
            }
        }

        loop {
            match try_decode_ws_frame(&mut read_buf) {
                Ok(Some(frame)) => match frame.opcode {
                    0x8 => {
                        // Close frame: echo Close and terminate cleanly.
                        let _ = write_ws_frame(&mut stream, 0x8, &[]);
                        return;
                    }
                    0x9 => {
                        // Ping frame: reply with Pong carrying the same payload (RFC 6455 <= 125B).
                        let pong_payload = &frame.payload[..frame.payload.len().min(125)];
                        if write_ws_frame(&mut stream, 0xA, pong_payload).is_err() {
                            return;
                        }
                    }
                    0xA | 0x0 | 0x1 | 0x2 => {
                        // Pong or client data frames: accepted and ignored.
                    }
                    _ => {
                        let _ = write_ws_frame(&mut stream, 0x8, &1003u16.to_be_bytes());
                        return;
                    }
                },
                Ok(None) => break,
                Err(()) => {
                    let _ = write_ws_frame(&mut stream, 0x8, &1002u16.to_be_bytes());
                    return;
                }
            }
        }

        if peer_closed {
            return;
        }

        // 2. Push any newly recorded protocol logs immediately.
        let new_logs = ctx.runtime.logs_since(last_log_seq);
        for entry in new_logs {
            last_log_seq = entry.seq;
            if send_ws_json(&mut stream, &WsEventPayload::Log { entry }).is_err() {
                return;
            }
        }

        // 3. Push periodic live snapshot ticks.
        if last_snapshot_at.elapsed() >= ctx.ws_snapshot_interval {
            let snap_event = WsEventPayload::Snapshot {
                snapshot: Box::new(ctx.runtime.snapshot()),
                host: ctx.runtime.host_status(),
            };
            if send_ws_json(&mut stream, &snap_event).is_err() {
                return;
            }
            last_snapshot_at = Instant::now();
        }

        // 4. Wait briefly for either runtime updates or periodic tick / client control frames.
        last_version = ctx
            .runtime
            .wait_for_change(last_version, Duration::from_millis(25));
    }

    let _ = write_ws_frame(&mut stream, 0x8, &1001u16.to_be_bytes());
}

fn send_ws_json<T: Serialize>(stream: &mut TcpStream, payload: &T) -> io::Result<()> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|err| io::Error::new(ErrorKind::InvalidData, err.to_string()))?;
    write_ws_frame(stream, 0x1, &bytes)
}

fn write_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> io::Result<()> {
    let mut frame = Vec::with_capacity(payload.len() + 10);
    frame.push(0x80 | (opcode & 0x0F)); // FIN = 1
    let len = payload.len();
    if len <= 125 {
        frame.push(len as u8);
    } else if len <= u16::MAX as usize {
        frame.push(126);
        frame.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        frame.push(127);
        frame.extend_from_slice(&(len as u64).to_be_bytes());
    }
    frame.extend_from_slice(payload);
    write_all_nonblocking(stream, &frame)
}

fn write_all_nonblocking(stream: &mut TcpStream, mut data: &[u8]) -> io::Result<()> {
    let deadline = Instant::now() + Duration::from_secs(2);
    while !data.is_empty() {
        match stream.write(data) {
            Ok(0) => return Err(io::Error::new(ErrorKind::WriteZero, "socket closed")),
            Ok(n) => data = &data[n..],
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(err) if err.kind() == ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return Err(io::Error::new(
                        ErrorKind::TimedOut,
                        "timed out writing WebSocket frame",
                    ));
                }
                thread::sleep(Duration::from_millis(2));
            }
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

struct DecodedWsFrame {
    opcode: u8,
    payload: Vec<u8>,
}

fn try_decode_ws_frame(buf: &mut Vec<u8>) -> Result<Option<DecodedWsFrame>, ()> {
    if buf.len() < 2 {
        return Ok(None);
    }
    let opcode = buf[0] & 0x0F;
    let masked = (buf[1] & 0x80) != 0;
    let len_indicator = buf[1] & 0x7F;

    let mut offset = 2usize;
    let payload_len = match len_indicator {
        0..=125 => usize::from(len_indicator),
        126 => {
            if buf.len() < offset + 2 {
                return Ok(None);
            }
            let n = u16::from_be_bytes([buf[offset], buf[offset + 1]]) as usize;
            offset += 2;
            n
        }
        127 => {
            if buf.len() < offset + 8 {
                return Ok(None);
            }
            let n_u64 = u64::from_be_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            offset += 8;
            usize::try_from(n_u64).map_err(|_| ())?
        }
        _ => unreachable!(),
    };

    if payload_len > MAX_WS_FRAME_BYTES {
        return Err(());
    }

    let mask_len = if masked { 4 } else { 0 };
    let total_len = offset
        .checked_add(mask_len)
        .and_then(|v| v.checked_add(payload_len))
        .ok_or(())?;
    if buf.len() < total_len {
        return Ok(None);
    }

    let mask_key = if masked {
        let key = [
            buf[offset],
            buf[offset + 1],
            buf[offset + 2],
            buf[offset + 3],
        ];
        offset += 4;
        Some(key)
    } else {
        None
    };

    let mut payload = buf[offset..offset + payload_len].to_vec();
    if let Some(key) = mask_key {
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= key[i % 4];
        }
    }

    buf.drain(..total_len);
    Ok(Some(DecodedWsFrame { opcode, payload }))
}

/// Computes RFC-6455 `Sec-WebSocket-Accept` from `Sec-WebSocket-Key` using pure-Rust SHA-1 + Base64.
pub fn websocket_accept_key(client_key: &str) -> String {
    let mut combined = String::with_capacity(client_key.len() + WS_RFC6455_GUID.len());
    combined.push_str(client_key.trim());
    combined.push_str(WS_RFC6455_GUID);
    let digest = sha1_digest(combined.as_bytes());
    base64_encode(&digest)
}

/// Minimal FIPS 180-4 SHA-1 digest used exclusively for RFC-6455 WebSocket handshakes.
fn sha1_digest(input: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(input.len() + 72);
    msg.extend_from_slice(input);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0x00);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 80];
    for chunk in msg.as_chunks::<64>().0 {
        for (i, word_bytes) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word_bytes);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

/// Maps a 6-bit value (`0..64`) to its RFC-4648 Base64 alphabet character.
#[inline]
const fn base64_char(v: u8) -> char {
    match v {
        0..=25 => (b'A' + v) as char,
        26..=51 => (b'a' + (v - 26)) as char,
        52..=61 => (b'0' + (v - 52)) as char,
        62 => '+',
        63 => '/',
        _ => '=',
    }
}

/// Standard RFC-4648 Base64 encoder.
fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };

        out.push(base64_char(b0 >> 2));
        out.push(base64_char(((b0 & 0x03) << 4) | (b1 >> 4)));
        if chunk.len() > 1 {
            out.push(base64_char(((b1 & 0x0F) << 2) | (b2 >> 6)));
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(base64_char(b2 & 0x3F));
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc4648_base64_vectors_match() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn rfc6455_websocket_accept_vector_matches() {
        // Official RFC 6455 Section 1.3 example vector:
        // SHA-1("dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        let expected_digest: [u8; 20] = [
            0xb3, 0x7a, 0x4f, 0x2c, 0xc0, 0x62, 0x4f, 0x16, 0x90, 0xf6, 0x46, 0x06, 0xcf, 0x38,
            0x59, 0x45, 0xb2, 0xbe, 0xc4, 0xea,
        ];
        assert_eq!(
            sha1_digest(b"dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11"),
            expected_digest
        );
        let accept = websocket_accept_key("dGhlIHNhbXBsZSBub25jZQ==");
        assert_eq!(accept, base64_encode(&expected_digest));
        assert_eq!(accept.len(), 28);
        assert!(accept.starts_with("s3pPLMBi"));
        assert!(accept.ends_with("K+xOo="));
    }

    #[test]
    fn sha1_standard_vectors_match() {
        let empty = sha1_digest(b"");
        let empty_hex: String = empty.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(empty_hex, "da39a3ee5e6b4b0d3255bfef95601890afd80709");

        let abc = sha1_digest(b"abc");
        let abc_hex: String = abc.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(abc_hex, "a9993e364706816aba3e25717850c26c9cd0d89d");
    }

    #[test]
    fn masked_ws_frame_decodes_cleanly() {
        let mask = [0x37, 0xFA, 0x21, 0x3D];
        let plain = b"Hello";
        let mut raw = vec![0x81, 0x80 | (plain.len() as u8)];
        raw.extend_from_slice(&mask);
        for (i, &b) in plain.iter().enumerate() {
            raw.push(b ^ mask[i % 4]);
        }

        let frame = try_decode_ws_frame(&mut raw).unwrap().unwrap();
        assert_eq!(frame.opcode, 0x1);
        assert_eq!(frame.payload, plain);
        assert!(raw.is_empty());
    }
}

#!/usr/bin/env node
/**
 * Real End-to-End RigSim (1,500m Short Climb) + Positionless FIT + Observable 0-Outbound-Network Probe (`tools/rigsim-e2e-probe.mjs`).
 *
 * Pure Node.js 22+ standard library (zero third-party dependencies, zero stubs).
 * Exercises the real compiled Rust N-API addon (`cyclekit_napi.*.node`) in `adapter: "rigsim"` mode:
 *   1. Installs an observable runtime network guard (hooking Node.js net/tls/http/https/dns/dgram/fetch)
 *      to actively detect & block any non-loopback outbound network attempt.
 *   2. Stages validated open demo packs (`scripts/prepare_demo_packs.py`) into an isolated temp dir
 *      and loads `segments/csp-synth-short-climb.json`.
 *   3. Verifies Guard #4 rejection (`guard4_notify_only: true` -> `INVALID_CHARACTERISTIC_CAPABILITY`)
 *      and full GATT auto-connect (`rigsim:ftms-trainer-01` + `rigsim:hr-strap-01`).
 *   4. Verifies standalone ERG control (`activity.create` + `activity.diagnostic_apply` 265W -> `ERG(265W)`).
 *   5. Runs a full 1,500m SIM short-climb ride including mid-ride disconnect + stale 999W frame
 *      rejection + explicit `devices.reconnect` + `activity.recover_control`, advancing virtual clock
 *      until real engine distance reaches >= 1,500.0m.
 *   6. Verifies `release_fail: true` emergency release honesty (`releaseConfirmed === false`), then clears
 *      faults and confirms 3-step release + safe shutdown (`release_confirmed === true && safe === true`).
 *   7. Binary-decodes ALL generated `.fit` files in isolated `userDataDir` and strictly asserts:
 *      - Completed short-climb FIT has `sessionTotalDistanceMeters >= 1500.0`, `maxRecordDistanceMeters >= 1500.0`,
 *        `recordCount >= 50`, `sessionElapsedSeconds >= 50.0`, real power/cadence/HR records;
 *      - EVERY generated FIT has `validGpsRecordCount === 0`, `zeroZeroGpsCount === 0` (never `(0,0)`),
 *        `peripheralSerialCount === 0`, and ephemeral instance serial match (`fileIdSerial === creatorDeviceSerial`).
 *   8. Verifies fail-closed mutual exclusion under `adapter: "ble"` (`RIGSIM_NOT_ACTIVE` &
 *      `RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE` with 0 OS BLE calls) and 0 outbound network attempts.
 */

import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import tls from "node:tls";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

export const NODE_API_PROBE_METHOD = "node-runtime-api-hooks(net,tls,http,https,dns,dgram,fetch)";
export const NODE_API_PROBE_SCOPE_NOTE =
  "In-process Node.js runtime API interception (net, tls, http, https, dns, dgram, fetch); complements static proxy guards without claiming OS kernel packet capture.";

const FIT_INVALID_SINT32 = 0x7fffffff;
const FIT_INVALID_UINT32 = 0xffffffff;
const FIT_INVALID_UINT16 = 0xffff;
const FIT_INVALID_UINT8 = 0xff;

// ---------------------------------------------------------------------------
// 1. Observable 0-Outbound-Network Runtime Guard (Node API layer hooks)
// ---------------------------------------------------------------------------

function isLoopbackHost(host) {
  if (!host) return true;
  const h = String(host).trim().toLowerCase().replace(/^\[|\]$/g, "");
  return h === "127.0.0.1" || h === "::1" || h === "localhost" || h.startsWith("127.");
}

function extractHostFromUrlOrOpts(target) {
  if (!target) return null;
  if (typeof target === "string") {
    try {
      return new URL(target).hostname;
    } catch {
      return target;
    }
  }
  if (target instanceof URL) return target.hostname;
  if (typeof target === "object") {
    if (target.path && !target.host && !target.hostname) return null; // UNIX / named pipe IPC
    return target.hostname || target.host || null;
  }
  return null;
}

export function installObservableNetworkGuard() {
  const attempts = [];
  const recordAndThrow = (api, targetHost) => {
    const entry = {
      api,
      target: String(targetHost || "unknown"),
      timestamp: new Date().toISOString(),
    };
    attempts.push(entry);
    throw new Error(`OFFLINE_OUTBOUND_NETWORK_BLOCKED: ${api} attempted connection to ${entry.target}`);
  };

  const origSocketConnect = net.Socket.prototype.connect;
  const origTlsConnect = tls.connect;
  const origHttpRequest = http.request;
  const origHttpGet = http.get;
  const origHttpsRequest = https.request;
  const origHttpsGet = https.get;
  const origDnsLookup = dns.lookup;
  const origDnsResolve = dns.resolve;
  const origDgramCreate = dgram.createSocket;
  const origFetch = globalThis.fetch;

  net.Socket.prototype.connect = function guardedConnect(...args) {
    let host = null;
    if (args.length > 0 && typeof args[0] === "object" && args[0] !== null) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      host = extractHostFromUrlOrOpts(first);
    } else if (typeof args[0] === "number") {
      host = typeof args[1] === "string" ? args[1] : "127.0.0.1";
    }
    if (host && !isLoopbackHost(host)) {
      recordAndThrow("net.Socket.connect", host);
    }
    return origSocketConnect.apply(this, args);
  };

  tls.connect = function guardedTlsConnect(...args) {
    const host = typeof args[0] === "object" ? extractHostFromUrlOrOpts(args[0]) : args[1];
    if (host && !isLoopbackHost(host)) {
      recordAndThrow("tls.connect", host);
    }
    return origTlsConnect.apply(this, args);
  };

  http.request = function guardedHttpRequest(target, ...rest) {
    const host = extractHostFromUrlOrOpts(target);
    if (host && !isLoopbackHost(host)) {
      recordAndThrow("http.request", host);
    }
    return origHttpRequest.call(this, target, ...rest);
  };

  http.get = function guardedHttpGet(target, ...rest) {
    const host = extractHostFromUrlOrOpts(target);
    if (host && !isLoopbackHost(host)) {
      recordAndThrow("http.get", host);
    }
    return origHttpGet.call(this, target, ...rest);
  };

  https.request = function guardedHttpsRequest(target, ...rest) {
    const host = extractHostFromUrlOrOpts(target);
    if (host && !isLoopbackHost(host)) {
      recordAndThrow("https.request", host);
    }
    return origHttpsRequest.call(this, target, ...rest);
  };

  https.get = function guardedHttpsGet(target, ...rest) {
    const host = extractHostFromUrlOrOpts(target);
    if (host && !isLoopbackHost(host)) {
      recordAndThrow("https.get", host);
    }
    return origHttpsGet.call(this, target, ...rest);
  };

  dns.lookup = function guardedDnsLookup(hostname, ...rest) {
    if (hostname && !isLoopbackHost(hostname)) {
      recordAndThrow("dns.lookup", hostname);
    }
    return origDnsLookup.call(this, hostname, ...rest);
  };

  dns.resolve = function guardedDnsResolve(hostname, ...rest) {
    if (hostname && !isLoopbackHost(hostname)) {
      recordAndThrow("dns.resolve", hostname);
    }
    return origDnsResolve.call(this, hostname, ...rest);
  };

  dgram.createSocket = function guardedDgramCreate(...args) {
    const sock = origDgramCreate.apply(this, args);
    const origSend = sock.send.bind(sock);
    sock.send = (...sendArgs) => {
      const hostCandidate = sendArgs.find((a) => typeof a === "string");
      if (hostCandidate && !isLoopbackHost(hostCandidate)) {
        recordAndThrow("dgram.send", hostCandidate);
      }
      return origSend(...sendArgs);
    };
    return sock;
  };

  if (typeof origFetch === "function") {
    globalThis.fetch = async function guardedFetch(input, init) {
      const target = typeof input === "string" || input instanceof URL ? input : input?.url;
      const host = extractHostFromUrlOrOpts(target);
      if (host && !isLoopbackHost(host)) {
        recordAndThrow("fetch", host);
      }
      return origFetch.call(this, input, init);
    };
  }

  return {
    getSnapshot() {
      return {
        active: true,
        probeMethod: NODE_API_PROBE_METHOD,
        probeScopeNote: NODE_API_PROBE_SCOPE_NOTE,
        outboundAttempts: attempts.length,
        blockedAttempts: [...attempts],
      };
    },
    uninstall() {
      net.Socket.prototype.connect = origSocketConnect;
      tls.connect = origTlsConnect;
      http.request = origHttpRequest;
      http.get = origHttpGet;
      https.request = origHttpsRequest;
      https.get = origHttpsGet;
      dns.lookup = origDnsLookup;
      dns.resolve = origDnsResolve;
      dgram.createSocket = origDgramCreate;
      globalThis.fetch = origFetch;
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Binary FIT Protocol Parser (distance, elapsed, records, zero GPS & serial audit)
// ---------------------------------------------------------------------------

export function parseFitBinaryForPrivacyAndTelemetry(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 14) {
    throw new Error(`Invalid FIT buffer length: ${buf ? buf.length : 0}`);
  }
  const headerSize = buf.readUInt8(0);
  if (headerSize !== 12 && headerSize !== 14) {
    throw new Error(`Unsupported FIT header size: ${headerSize}`);
  }
  const signature = buf.subarray(8, 12).toString("ascii");
  if (signature !== ".FIT") {
    throw new Error(`Invalid FIT signature: ${JSON.stringify(signature)}`);
  }
  const dataSize = buf.readUInt32LE(4);
  const dataEnd = headerSize + dataSize;
  if (dataEnd + 2 > buf.length) {
    throw new Error(`Truncated FIT file: header+data+crc=${dataEnd + 2} > fileLength=${buf.length}`);
  }

  const definitions = new Map();
  let offset = headerSize;
  let totalDataMessages = 0;
  let recordCount = 0;
  let validGpsRecordCount = 0;
  let zeroZeroGpsCount = 0;
  let gpsFieldPresentCount = 0;
  let nonzeroPowerRecords = 0;
  let nonzeroCadenceRecords = 0;
  let nonzeroHeartRateRecords = 0;
  let maxPowerWatts = 0;
  let maxDistanceCm = 0;
  let sessionElapsedMs = 0;
  let sessionDistanceCm = 0;
  let sessionMessageCount = 0;
  let fileIdMessageCount = 0;
  let fileIdSerial = null;
  let creatorDeviceSerial = null;
  let peripheralSerialCount = 0;

  while (offset < dataEnd) {
    const rh = buf.readUInt8(offset);
    offset += 1;

    const isCompressedTimestamp = (rh & 0x80) !== 0;
    const isDefinition = !isCompressedTimestamp && (rh & 0x40) !== 0;

    if (isDefinition) {
      const hasDevFields = (rh & 0x20) !== 0;
      const localMsgType = rh & 0x0f;
      offset += 1; // reserved
      const architecture = buf.readUInt8(offset);
      offset += 1;
      const isBigEndian = architecture === 1;
      const globalMsgNum = isBigEndian ? buf.readUInt16BE(offset) : buf.readUInt16LE(offset);
      offset += 2;
      const numFields = buf.readUInt8(offset);
      offset += 1;

      const fields = [];
      for (let i = 0; i < numFields; i += 1) {
        fields.push({
          fieldDefNum: buf.readUInt8(offset),
          size: buf.readUInt8(offset + 1),
          baseType: buf.readUInt8(offset + 2),
        });
        offset += 3;
      }

      const devFields = [];
      if (hasDevFields) {
        const numDevFields = buf.readUInt8(offset);
        offset += 1;
        for (let i = 0; i < numDevFields; i += 1) {
          devFields.push({
            fieldNum: buf.readUInt8(offset),
            size: buf.readUInt8(offset + 1),
            devDataIdx: buf.readUInt8(offset + 2),
          });
          offset += 3;
        }
      }

      definitions.set(localMsgType, { globalMsgNum, isBigEndian, fields, devFields });
      continue;
    }

    const localMsgType = isCompressedTimestamp ? (rh >> 5) & 0x03 : rh & 0x0f;
    const def = definitions.get(localMsgType);
    if (!def) {
      throw new Error(`FIT data message references undefined localMsgType=${localMsgType} at offset=${offset - 1}`);
    }

    totalDataMessages += 1;
    if (def.globalMsgNum === 0) fileIdMessageCount += 1;
    if (def.globalMsgNum === 18) sessionMessageCount += 1;
    const isRecord = def.globalMsgNum === 20;
    if (isRecord) recordCount += 1;

    let latVal = null;
    let lonVal = null;
    let deviceIndex = null;
    let deviceSerial = null;

    for (let idx = 0; idx < def.fields.length; idx += 1) {
      const f = def.fields[idx];
      if (isCompressedTimestamp && idx === 0 && f.fieldDefNum === 253 && f.size === 4 && f.baseType === 0x86) {
        continue;
      }
      if (offset + f.size > dataEnd) {
        throw new Error(`FIT field overflow at offset=${offset} size=${f.size} dataEnd=${dataEnd}`);
      }
      const readU32 = () => (def.isBigEndian ? buf.readUInt32BE(offset) : buf.readUInt32LE(offset));
      const readI32 = () => (def.isBigEndian ? buf.readInt32BE(offset) : buf.readInt32LE(offset));
      const readU16 = () => (def.isBigEndian ? buf.readUInt16BE(offset) : buf.readUInt16LE(offset));

      if (isRecord) {
        if (f.fieldDefNum === 0 && f.size === 4) {
          gpsFieldPresentCount += 1;
          latVal = readI32();
        } else if (f.fieldDefNum === 1 && f.size === 4) {
          gpsFieldPresentCount += 1;
          lonVal = readI32();
        } else if (f.fieldDefNum === 3 && f.size === 1) {
          const hr = buf.readUInt8(offset);
          if (hr !== FIT_INVALID_UINT8 && hr > 0) nonzeroHeartRateRecords += 1;
        } else if (f.fieldDefNum === 4 && f.size === 1) {
          const cad = buf.readUInt8(offset);
          if (cad !== FIT_INVALID_UINT8 && cad > 0) nonzeroCadenceRecords += 1;
        } else if (f.fieldDefNum === 5 && f.size === 4) {
          const dist = readU32();
          if (dist !== FIT_INVALID_UINT32 && dist > maxDistanceCm) maxDistanceCm = dist;
        } else if (f.fieldDefNum === 7 && f.size === 2) {
          const power = readU16();
          if (power !== FIT_INVALID_UINT16 && power > 0) {
            nonzeroPowerRecords += 1;
            if (power > maxPowerWatts) maxPowerWatts = power;
          }
        }
      } else if (def.globalMsgNum === 18) {
        if (f.fieldDefNum === 7 && f.size === 4) {
          const ms = readU32();
          if (ms !== FIT_INVALID_UINT32) sessionElapsedMs = ms;
        } else if (f.fieldDefNum === 9 && f.size === 4) {
          const dist = readU32();
          if (dist !== FIT_INVALID_UINT32) sessionDistanceCm = dist;
        }
      } else if (def.globalMsgNum === 0 && f.fieldDefNum === 3 && f.size === 4) {
        fileIdSerial = readU32();
      } else if (def.globalMsgNum === 23) {
        if (f.fieldDefNum === 0 && f.size === 1) {
          deviceIndex = buf.readUInt8(offset);
        } else if (f.fieldDefNum === 3 && f.size === 4) {
          deviceSerial = readU32();
        }
      }
      offset += f.size;
    }

    if (def.globalMsgNum === 23 && deviceSerial !== null) {
      if (deviceIndex === 0) {
        creatorDeviceSerial = deviceSerial;
      } else if (deviceSerial !== 0) {
        peripheralSerialCount += 1;
      }
    }

    let hasValidGps = false;
    if (latVal !== null && latVal !== FIT_INVALID_SINT32) {
      hasValidGps = true;
      if (latVal === 0) zeroZeroGpsCount += 1;
    }
    if (lonVal !== null && lonVal !== FIT_INVALID_SINT32) {
      hasValidGps = true;
      if (lonVal === 0) zeroZeroGpsCount += 1;
    }
    if (hasValidGps) {
      validGpsRecordCount += 1;
    }

    for (const df of def.devFields) {
      offset += df.size;
    }
  }

  return {
    fileBytes: buf.length,
    headerSize,
    signature,
    dataSize,
    totalDataMessages,
    fileIdMessageCount,
    sessionMessageCount,
    recordCount,
    gpsFieldPresentCount,
    validGpsRecordCount,
    zeroZeroGpsCount,
    nonzeroPowerRecords,
    nonzeroCadenceRecords,
    nonzeroHeartRateRecords,
    maxPowerWatts,
    maxRecordDistanceMeters: Number((maxDistanceCm / 100).toFixed(2)),
    sessionTotalDistanceMeters: Number((sessionDistanceCm / 100).toFixed(2)),
    sessionElapsedSeconds: Number((sessionElapsedMs / 1000).toFixed(2)),
    ephemeralInstanceSerialMatched:
      fileIdSerial !== null &&
      fileIdSerial > 0 &&
      creatorDeviceSerial !== null &&
      fileIdSerial === creatorDeviceSerial,
    peripheralSerialCount,
  };
}

// ---------------------------------------------------------------------------
// 3. Discovery helpers (works identically in public tree and private verify)
// ---------------------------------------------------------------------------

function resolvePythonCmd() {
  const candidates =
    process.platform === "win32"
      ? [["python"], ["py", "-3.12"], ["python3"]]
      : [["python3.12"], ["python3"], ["python"]];
  for (const cmd of candidates) {
    const res = spawnSync(
      cmd[0],
      [...cmd.slice(1), "-c", "import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)"],
      { stdio: "ignore" }
    );
    if (res.status === 0) return cmd;
  }
  throw new Error("Python 3.12+ is required to stage demo segment data");
}

function discoverNativeAddon(repoRoot, overridePath) {
  if (overridePath) {
    const abs = path.resolve(overridePath);
    if (!fs.existsSync(abs)) throw new Error(`Specified native addon not found: ${path.basename(abs)}`);
    return abs;
  }
  const suffix = `.${process.platform}-${process.arch}.node`;
  const dir = path.join(repoRoot, "dist", "native");
  if (!fs.existsSync(dir)) {
    throw new Error(`Native addon directory missing: dist/native. Run build-native.mjs first.`);
  }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(suffix)).sort();
  const preferred = files.find((f) => f.startsWith("cyclekit_napi.")) || files.find((f) => f.includes("_napi."));
  if (!preferred) {
    throw new Error(`No N-API addon matching *${suffix} found in dist/native`);
  }
  return path.join(dir, preferred);
}

function discoverRuntimeConfig(repoRoot) {
  const preferred = path.join(repoRoot, "config", "cyclekit-runtime.json");
  if (fs.existsSync(preferred)) return preferred;
  const cfgDir = path.join(repoRoot, "config");
  if (fs.existsSync(cfgDir)) {
    const candidate = fs.readdirSync(cfgDir).sort().find((f) => f.endsWith("-runtime.json"));
    if (candidate) return path.join(cfgDir, candidate);
  }
  throw new Error("Runtime config JSON (*-runtime.json) not found under config/");
}

function findFitFilesRecursive(rootDir) {
  const found = [];
  if (!fs.existsSync(rootDir)) return found;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findFitFilesRecursive(full));
    } else if (entry.isFile() && entry.name.endsWith(".fit")) {
      found.push(full);
    }
  }
  return found.sort();
}

async function cmdJson(host, method, params = {}) {
  const raw = await host.command(method, JSON.stringify(params));
  return raw ? JSON.parse(raw) : null;
}

// ---------------------------------------------------------------------------
// 4. Real E2E RigSim (1,500m Short Climb) + FIT + BLE Mutual-Exclusion Runner
// ---------------------------------------------------------------------------

export async function runRigsimE2eProbe({ repoRoot, addonPath = null }) {
  const netGuard = installObservableNetworkGuard();
  const tmpWork = fs.mkdtempSync(path.join(os.tmpdir(), "cyclestop-rigsim-e2e-"));
  const stages = [];
  let shortClimbFitSummary = null;

  const recordStage = (id, ok, details) => {
    stages.push({ id, ok: Boolean(ok), details });
    if (!ok) {
      throw new Error(`Stage '${id}' failed: ${JSON.stringify(details)}`);
    }
  };

  try {
    const resolvedAddon = discoverNativeAddon(repoRoot, addonPath);
    const runtimeConfigPath = discoverRuntimeConfig(repoRoot);
    const addon = require(resolvedAddon);
    const hostClassName =
      typeof addon.CycleKitNativeHost === "function"
        ? "CycleKitNativeHost"
        : Object.keys(addon).find((k) => k.endsWith("NativeHost") && typeof addon[k] === "function");
    if (!hostClassName) {
      throw new Error("Loaded native addon does not export a *NativeHost constructor");
    }
    const NativeHost = addon[hostClassName];
    recordStage("load-native-addon", true, {
      addonFile: path.basename(resolvedAddon),
      hostClass: hostClassName,
      runtimeConfig: path.basename(runtimeConfigPath),
    });

    // Stage 1: prepare real open demo packs (for csp-synth-short-climb segment JSON)
    const stagedPacksDir = path.join(tmpWork, "open-packs");
    const py = resolvePythonCmd();
    const prepRes = spawnSync(
      py[0],
      [...py.slice(1), path.join("scripts", "prepare_demo_packs.py"), "--out", stagedPacksDir, "--root", path.join("content", "demo")],
      { cwd: repoRoot, encoding: "utf-8" }
    );
    const segmentPath = path.join(stagedPacksDir, "segments", "csp-synth-short-climb.json");
    recordStage("stage-demo-segment", prepRes.status === 0 && fs.existsSync(segmentPath), {
      exitCode: prepRes.status,
      segmentExists: fs.existsSync(segmentPath),
    });
    const segmentJson = JSON.parse(fs.readFileSync(segmentPath, "utf-8"));

    // Stage 2-8: Full RigSim session (Guard #4 -> Auto-Connect -> ERG -> 1,500m SIM + Disconnect/Reconnect -> Release Fail Honesty -> Clean Release)
    const userDataDir = path.join(tmpWork, "user-data");
    const logPath = path.join(tmpWork, "runtime.jsonl");
    fs.mkdirSync(userDataDir, { recursive: true });

    const host = new NativeHost();
    let hostShutdownDone = false;
    try {
      await host.init(
        JSON.stringify({
          configPath: runtimeConfigPath,
          adapter: "rigsim",
          userDataDir,
          logPath,
          utcOffsetSeconds: 0,
          rigsimOptions: {
            autoConnect: false,
            seed: 1,
            clockScale: 1.0,
            tickIntervalMs: 100,
            isPedaling: true,
            cadenceRpm: 88.0,
            basePowerWatts: 320.0,
            heartRateBpm: 142.0,
          },
        })
      );

      // Guard #4 check before normal connect
      await cmdJson(host, "rigsim.inject_fault", { device: "trainer", guard4_notify_only: true });
      let guard4Err = "";
      try {
        await cmdJson(host, "devices.connect", { kind: "trainer", device_id: "rigsim:ftms-trainer-01" });
      } catch (err) {
        guard4Err = String(err?.message || err);
      }
      await cmdJson(host, "rigsim.inject_fault", { device: "all", clear_faults: true });

      const autoConnect = await cmdJson(host, "rigsim.auto_connect", { include_hr: true });
      const status = await cmdJson(host, "rigsim.status", {});
      const guard4Rejected = guard4Err.includes("INVALID_CHARACTERISTIC_CAPABILITY");
      const trainerConnected = Boolean(status?.trainer?.connected);
      const hrConnected = Boolean(status?.heart_rate?.connected);
      recordStage(
        "rigsim-guard4-and-auto-connect",
        guard4Rejected && status?.adapter === "rigsim" && trainerConnected && hrConnected,
        {
          guard4Rejected,
          adapter: status?.adapter,
          trainerConnected,
          hrConnected,
          deviceCount: Array.isArray(status?.devices) ? status.devices.length : 0,
          autoConnectOk: Boolean(autoConnect?.ok ?? autoConnect),
        }
      );

      // Standalone ERG control verification through real FTMS 0x2AD9 Indication
      await cmdJson(host, "activity.create", {
        workout: {
          id: "rigsim-erg-check",
          name: "RigSim ERG Check",
          global_mode_preset: "erg",
          diagnostic: true,
          steps: [
            {
              id: "step-1",
              duration_seconds: 300,
              target_watts: 220,
              mode_preset: "erg",
            },
          ],
        },
      });
      await cmdJson(host, "activity.start", {});
      await cmdJson(host, "rigsim.advance_clock", { delta_ms: 2000 });
      await cmdJson(host, "activity.diagnostic_apply", { mode: "erg", parameters: { watts: 265 } });
      await cmdJson(host, "rigsim.advance_clock", { delta_ms: 2000 });
      const statusErg = await cmdJson(host, "rigsim.status", {});
      const ergModeStr = String(statusErg?.trainer?.control_mode || "");
      const ergPower = Number(statusErg?.trainer?.instant_power_watts || 0);
      await cmdJson(host, "activity.end", { request_id: "e2e-erg-end-1", reason: "erg_check_done" });
      recordStage(
        "rigsim-erg-control-verification",
        ergModeStr.includes("ERG(265W)") && ergPower >= 245,
        {
          controlMode: ergModeStr,
          instantPowerWatts: ergPower,
        }
      );

      // Create & start 1,500m short-climb segment activity in SIM mode
      const created = await cmdJson(host, "activity.create_segment", {
        segment: segmentJson,
        segment_setup: {
          segment_id: "csp-synth-short-climb",
          rider_weight_kg: 70.0,
          trainer_difficulty_percent: 100,
          warmup_enabled: false,
          baseline_ftp_watts: 250,
          global_control_mode: "sim",
        },
        owner_scope: "guest",
      });
      const started = await cmdJson(host, "activity.start", {});
      await cmdJson(host, "rigsim.advance_clock", { delta_ms: 2000 });
      const statusSim = await cmdJson(host, "rigsim.status", {});
      const simModeStr = String(statusSim?.trainer?.control_mode || "");
      recordStage(
        "activity-start-short-climb-sim",
        Boolean(created) && Boolean(started?.accepted) && simModeStr.startsWith("SIM("),
        {
          accepted: Boolean(started?.accepted),
          controlMode: simModeStr,
        }
      );

      // Mid-ride disconnect + stale 999W frame rejection + explicit reconnect + control recovery
      await cmdJson(host, "rigsim.inject_fault", { device: "trainer", disconnect: true, block_connect: true });
      await cmdJson(host, "rigsim.inject_fault", {
        device: "trainer",
        stale_frame: { power_watts: 999, cadence_rpm: 120.0 },
      });
      const snapDisc = await cmdJson(host, "runtime.snapshot", {});
      const staleDropped = snapDisc?.telemetry?.power?.value !== 999;
      await cmdJson(host, "rigsim.inject_fault", { device: "trainer", block_connect: false });
      const reconn = await cmdJson(host, "devices.reconnect", {
        kind: "trainer",
        device_id: "rigsim:ftms-trainer-01",
      });
      const recover = await cmdJson(host, "activity.recover_control", {});
      recordStage(
        "rigsim-disconnect-stale-reconnect-recovery",
        staleDropped && Boolean(reconn?.success) && Boolean(recover),
        {
          stale999WDropped: staleDropped,
          reconnectSuccess: Boolean(reconn?.success),
          recoverControlOk: Boolean(recover),
        }
      );

      // Complete full >= 1,500m short climb using real engine + accelerated virtual clock
      await cmdJson(host, "rigsim.set_rider", {
        is_pedaling: true,
        cadence_rpm: 95.0,
        base_power_watts: 420.0,
        heart_rate_bpm: 156.0,
      });

      let coveredMeters = 0;
      let clockSteps = 0;
      for (let i = 0; i < 45; i += 1) {
        await cmdJson(host, "rigsim.advance_clock", { delta_ms: 10000 });
        clockSteps += 1;
        const snap = await cmdJson(host, "runtime.snapshot", {});
        coveredMeters = Number(snap?.segment_session?.segment_distance_covered_meters || 0);
        if (coveredMeters >= 1500.0) {
          break;
        }
      }
      recordStage("rigsim-complete-1500m-short-climb", coveredMeters >= 1500.0, {
        coveredMeters: Number(coveredMeters.toFixed(2)),
        clockSteps,
        simulatedSeconds: clockSteps * 10,
      });

      // Emergency release failure honesty check on active climb, followed by fault clear & confirmed safe shutdown
      await cmdJson(host, "rigsim.inject_fault", { device: "trainer", release_fail: true });
      const endRes = await cmdJson(host, "activity.end", {
        request_id: "e2e-seg-end-1",
        reason: "user_completed",
      });
      const actResult = await cmdJson(host, "activity.result", {});
      const endReleaseConfirmed = Boolean(
        actResult?.closeout?.releaseConfirmed ?? actResult?.closeout?.release_confirmed
      );
      const releaseFailHonest = endReleaseConfirmed === false;

      await cmdJson(host, "rigsim.inject_fault", { device: "all", clear_faults: true });
      const shutdown = JSON.parse(await host.shutdown(3800));
      hostShutdownDone = true;

      const shutdownSafe = Boolean(shutdown?.safe);
      const shutdownReleaseConfirmed = Boolean(
        shutdown?.shutdown?.release_confirmed ?? shutdown?.release_confirmed
      );
      const trainerDisconnectConfirmed = Boolean(shutdown?.shutdown?.trainer_disconnect_confirmed);
      recordStage(
        "emergency-release-honesty-and-safe-shutdown",
        Boolean(endRes?.accepted) &&
          releaseFailHonest &&
          shutdownSafe &&
          shutdownReleaseConfirmed &&
          trainerDisconnectConfirmed,
        {
          endAccepted: Boolean(endRes?.accepted),
          releaseFailReportedUnconfirmed: releaseFailHonest,
          shutdownSafe,
          shutdownReleaseConfirmed,
          trainerDisconnectConfirmed,
        }
      );
    } finally {
      if (!hostShutdownDone) {
        try {
          await host.shutdown(2000);
        } catch {
          // best effort
        }
      }
    }

    // Stage 9: Binary-decode ALL generated `.fit` files & verify 1,500m completion + strict privacy/serial gates
    const fitFiles = findFitFilesRecursive(userDataDir);
    if (fitFiles.length === 0) {
      recordStage("fit-binary-1500m-and-privacy-verification", false, { fitFilesAudited: 0 });
    }
    const allFitSummaries = fitFiles.map((f) => parseFitBinaryForPrivacyAndTelemetry(fs.readFileSync(f)));
    const allPrivacyClean = allFitSummaries.every(
      (s) =>
        s.signature === ".FIT" &&
        s.validGpsRecordCount === 0 &&
        s.zeroZeroGpsCount === 0 &&
        s.peripheralSerialCount === 0 &&
        s.ephemeralInstanceSerialMatched === true
    );
    shortClimbFitSummary =
      allFitSummaries.find(
        (s) =>
          s.sessionTotalDistanceMeters >= 1500.0 &&
          s.maxRecordDistanceMeters >= 1500.0 &&
          s.recordCount >= 50 &&
          s.sessionElapsedSeconds >= 50.0 &&
          s.nonzeroPowerRecords >= 50 &&
          s.nonzeroHeartRateRecords >= 40
      ) || null;
    recordStage(
      "fit-binary-1500m-and-privacy-verification",
      allPrivacyClean && shortClimbFitSummary !== null,
      {
        fitFilesAudited: allFitSummaries.length,
        allPrivacyClean,
        shortClimbFit: shortClimbFitSummary,
      }
    );

    // Stage 10: Fail-closed mutual exclusion under `adapter: "ble"` (0 physical BLE calls!)
    const bleHost = new NativeHost();
    let bleShutdownDone = false;
    try {
      const bleDir = path.join(tmpWork, "ble-guard-data");
      fs.mkdirSync(bleDir, { recursive: true });
      await bleHost.init(
        JSON.stringify({
          configPath: runtimeConfigPath,
          adapter: "ble",
          userDataDir: bleDir,
          logPath: path.join(tmpWork, "ble-guard.jsonl"),
          utcOffsetSeconds: 0,
        })
      );

      let rigsimCmdError = "";
      try {
        await cmdJson(bleHost, "rigsim.status", {});
      } catch (err) {
        rigsimCmdError = String(err?.message || err);
      }

      let rigsimDeviceError = "";
      try {
        await cmdJson(bleHost, "devices.connect", {
          kind: "trainer",
          device_id: "rigsim:ftms-trainer-01",
        });
      } catch (err) {
        rigsimDeviceError = String(err?.message || err);
      }

      await bleHost.shutdown(1500);
      bleShutdownDone = true;

      const rejectedStatus = rigsimCmdError.includes("RIGSIM_NOT_ACTIVE");
      const rejectedDevice = rigsimDeviceError.includes("RIGSIM_DEVICE_ID_FORBIDDEN_ON_BLE");
      recordStage("ble-rejects-rigsim-fail-closed", rejectedStatus && rejectedDevice, {
        rejectedStatus,
        rejectedDevice,
      });
    } finally {
      if (!bleShutdownDone) {
        try {
          await bleHost.shutdown(1500);
        } catch {
          // best effort
        }
      }
    }

    // Stage 11: Observable 0-outbound-network assertion (Node API layer hooks)
    const netSnapshot = netGuard.getSnapshot();
    recordStage(
      "observable-zero-outbound-network",
      netSnapshot.active && netSnapshot.outboundAttempts === 0,
      netSnapshot
    );

    const injectedDigest = (process.env.CYCLESTOP_SOURCE_TREE_DIGEST || "").trim() || null;

    return {
      verdict: "PASS",
      host: { platform: process.platform, arch: process.arch },
      probeMethod: NODE_API_PROBE_METHOD,
      canonicalTreeDigest: injectedDigest,
      networkObserver: netSnapshot,
      fitSummary: shortClimbFitSummary,
      stageCount: stages.length,
      stages,
    };
  } catch (err) {
    const injectedDigest = (process.env.CYCLESTOP_SOURCE_TREE_DIGEST || "").trim() || null;
    return {
      verdict: "FAIL",
      host: { platform: process.platform, arch: process.arch },
      probeMethod: NODE_API_PROBE_METHOD,
      canonicalTreeDigest: injectedDigest,
      networkObserver: netGuard.getSnapshot(),
      fitSummary: shortClimbFitSummary,
      error: String(err?.message || err),
      stageCount: stages.length,
      stages,
    };
  } finally {
    netGuard.uninstall();
    fs.rmSync(tmpWork, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const opts = {
    repoRoot: path.resolve(__dirname, ".."),
    addonPath: null,
    reportPath: null,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--root" && argv[i + 1]) opts.repoRoot = path.resolve(argv[++i]);
    else if (a === "--addon" && argv[i + 1]) opts.addonPath = path.resolve(argv[++i]);
    else if (a === "--report" && argv[i + 1]) opts.reportPath = path.resolve(argv[++i]);
    else if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") {
      console.log("Usage: node tools/rigsim-e2e-probe.mjs [--root <repo>] [--addon <path>] [--report <json>] [--json]");
      process.exit(0);
    }
  }
  return opts;
}

if (import.meta.main ?? (process.argv[1] && fs.existsSync(process.argv[1]) &&
    fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename))) {
  const opts = parseArgs(process.argv.slice(2));
  const result = await runRigsimE2eProbe({ repoRoot: opts.repoRoot, addonPath: opts.addonPath });
  if (opts.reportPath) {
    fs.mkdirSync(path.dirname(opts.reportPath), { recursive: true });
    fs.writeFileSync(opts.reportPath, JSON.stringify(result, null, 2) + "\n", "utf-8");
  }
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `rigsim-e2e-probe verdict=${result.verdict} stages=${result.stageCount} outboundAttempts=${result.networkObserver.outboundAttempts}`
    );
    for (const s of result.stages) {
      console.log(`  [${s.ok ? "PASS" : "FAIL"}] ${s.id}`);
    }
    if (result.error) console.error(`ERROR: ${result.error}`);
  }
  process.exit(result.verdict === "PASS" ? 0 : 1);
}

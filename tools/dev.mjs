#!/usr/bin/env node
/**
 * CycleStop Zero-Secret Cross-Platform Developer & Cold-Build Entrypoint (`tools/dev.mjs`).
 *
 * Pure Node.js 22+ standard library (zero third-party dependencies, zero private scripts).
 * Supports macOS, Linux, and Windows cleanly with explicit separation between:
 *   - online public-deps fetch (`fetch-deps`)
 *   - strictly offline verification (`doctor`, `matrix`, `supply-chain-verify`, `ci-offline`)
 *   - zero-secret local demo launch (`demo --target desktop|android-emulator|ipad-simulator`)
 *
 * Fail-closed acceptance rules:
 *   - Every step reports exact `exitCode`, `status`, and structured `probe`.
 *   - Any failed probe (`probe.ok === false`), unknown target, 0 executed tests, or skipped
 *     platform under `--target all` REJECTS acceptance with a non-zero exit code.
 */

import { resolveTargetSpec } from "../scripts/build-native.mjs";
import { stripVTControlCharacters } from "node:util";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const GRADLE_WRAPPER_URL =
  "https://raw.githubusercontent.com/gradle/gradle/v8.10.2/gradle/wrapper/gradle-wrapper.jar";
const GRADLE_WRAPPER_SHA256 =
  "2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046";
export const ANDROID_AAPT2_VERSION = "8.7.3-12006047";
export const ANDROID_REQUIRED_PREFETCH_CONFIGS = Object.freeze([
  "debugCompileClasspath",
  "debugRuntimeClasspath",
  "debugAnnotationProcessorClasspath",
  "debugUnitTestCompileClasspath",
  "debugUnitTestRuntimeClasspath",
  "debugUnitTestAnnotationProcessorClasspath",
  "kotlinBuildToolsApiClasspath",
  "kotlinCompilerClasspath",
  "kotlinCompilerPluginClasspath",
  "kotlinCompilerPluginClasspathDebug",
  "kotlinCompilerPluginClasspathDebugUnitTest",
  "androidJdkImage",
  "coreLibraryDesugaring",
]);
export const ANDROID_FORBIDDEN_FETCH_DEPS_TASKS = Object.freeze([
  ":app:preBuild",
  ":app:compileDebugKotlin",
  ":app:compileDebugUnitTestKotlin",
  ":app:testDebugUnitTest",
  ":app:assembleDebug",
  ":app:syncOpenPacksAssets",
  ":app:buildAndroidWebGpu",
  ":app:mergeDebugAssets",
]);

export const VALID_CI_OFFLINE_TARGETS = Object.freeze([
  "all",
  "audit",
  "packctl",
  "packs",
  "rust",
  "rigsim",
  "desktop",
  "rigsim-e2e",
  "mobile-3d",
  "android",
  "ipad",
]);

export const CANONICAL_CI_MATRIX = Object.freeze({
  schemaVersion: "1.0.0",
  targets: [
    {
      target: "audit",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        { id: "ci-self-test", probe: "node:test passed > 0 and failed == 0" },
        { id: "public-audit", probe: "verdict == PASS and findingCount == 0" },
      ],
    },
    {
      target: "packctl",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        { id: "packctl-unit-tests", probe: "unittest Ran N > 0 tests and OK" },
      ],
    },
    {
      target: "packs",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        { id: "validate-content-demo-scene-short-climb", probe: "sha256 digest present" },
        { id: "preview-content-demo-scene-short-climb", probe: "html > 1KB and status == offline-preview-ready" },
        { id: "validate-content-demo-scene-hairpins", optional: true, probe: "sha256 digest present (if pack exists)" },
        { id: "preview-content-demo-scene-hairpins", optional: true, probe: "html > 1KB and status == offline-preview-ready (if pack exists)" },
        { id: "validate-content-demo-rider-basic", probe: "sha256 digest present" },
        { id: "preview-content-demo-rider-basic", probe: "html > 1KB and status == offline-preview-ready" },
        { id: "validate-content-demo-skin-slate", probe: "sha256 digest present" },
        { id: "preview-content-demo-skin-slate", probe: "html > 1KB and status == offline-preview-ready" },
        { id: "validate-content-demo-hud-minimal", probe: "sha256 digest present" },
        { id: "preview-content-demo-hud-minimal", probe: "html > 1KB and status == offline-preview-ready" },
        { id: "prepare-demo-packs", probe: "index.json >= 4 packs and full THIRD_PARTY_NOTICES present" },
        { id: "scripts-demo-pack-tests", probe: "unittest Ran N > 0 tests and OK" },
      ],
    },
    {
      target: "rust",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        { id: "rust-check-zero-os-deps", probe: "exitCode == 0" },
        { id: "rust-core-default", probe: "cargo test passed > 0 and failed == 0" },
        { id: "rust-core-fake-adapter", probe: "cargo test passed > 0 and failed == 0" },
        { id: "rust-mobile", probe: "cargo test passed > 0 and failed == 0" },
      ],
    },
    {
      target: "rigsim",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        {
          id: "rust-rigsim-workspace",
          probe: "cargo test passed > 0 across tools/rigsim --workspace, native/<ble> rigsim_transport, and native/<napi> rigsim_tests (ERG, disconnect/reconnect, timeout, 1500m FIT)",
        },
      ],
    },
    {
      target: "desktop",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        { id: "desktop-build-native", probe: "native .node addon exists and --smoke passed" },
        { id: "desktop-typecheck", probe: "tsc --noEmit exitCode == 0" },
        { id: "desktop-unit-tests", probe: "vitest passed > 0 and failed == 0" },
        { id: "desktop-build", probe: "out/main/index.js and out/renderer/index.html exist" },
      ],
    },
    {
      target: "rigsim-e2e",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        {
          id: "rigsim-e2e-fit-and-network-probe",
          probe: "real N-API rigsim full 1500m short-climb + ERG + disconnect/reconnect + FIT (>=1500m, 0 valid GPS, 0 peripheral serials) + release_fail honesty + BLE reject + Node API hooks 0 outbound network",
        },
      ],
    },
    {
      target: "mobile-3d",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      steps: [
        { id: "desktop-build-mobile-3d", probe: "index.html exists and assets/ contains >= 1 non-empty .js bundle" },
      ],
    },
    {
      target: "android",
      phase: "offline",
      supportedHosts: ["linux", "darwin", "win32"],
      requiresToolchain: ["java17", "android-sdk", "android-ndk-r27+", "cargo-ndk", "rust-android-targets"],
      steps: [
        {
          id: "android-build-mobile-native",
          probe: "lib*_mobile.so exists in jniLibs/arm64-v8a, UniFFI Kotlin bindings generated, and host cdylib built",
        },
        {
          id: "android-gradle-debug-and-tests",
          probe: "BUILD SUCCESSFUL, JUnit tests > 0 with 0 failures and 0 skipped, RigSimNativeJnaIntegrationTest executed, app-debug.apk verified (fresh .so, 5-pack, byte-for-byte licenses, 0 fonts)",
        },
      ],
    },
    {
      target: "ipad",
      phase: "offline",
      supportedHosts: ["darwin"],
      requiresToolchain: ["xcode16+", "xcodegen", "ios-simulator-runtime", "rust-ios-targets"],
      steps: [
        { id: "ipad-build-ios-native", probe: "*MobileFFI.xcframework exists" },
        { id: "ipad-build-mobile-3d", probe: "index.html and >= 1 .js asset exist" },
        { id: "ipad-sync-assets", probe: "Resources/.sync-stamp.json and open-packs/index.json exist" },
        { id: "ipad-swiftpm-tests", probe: "swift test executed > 0 with 0 failures" },
        { id: "ipad-xcodegen", probe: "apps/ios/CycleStop.xcodeproj/project.pbxproj exists" },
        { id: "ipad-simulator-tests", probe: "dynamically created isolated iPad simulator UDID, Release unsigned tests > 0 passed, UDID deleted" },
      ],
    },
  ],
});

// ---------------------------------------------------------------------------
// Cross-platform spawn & Windows .cmd/.bat safety (Node 20+/22+/24+ CVE-2024-27980)
// ---------------------------------------------------------------------------

export function quoteWinCmdArg(arg) {
  const s = String(arg);
  if (/[\r\n\0]/.test(s)) {
    throw new Error("Control character forbidden in Windows command argument");
  }
  if (s.length === 0) return '""';
  if (!/[\s"&|<>^()%!]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function buildCrossPlatformSpawn(cmd, args, platform = process.platform) {
  const safeArgs = (args || []).map((a) => String(a));
  if (platform === "win32" && /\.(cmd|bat)$/i.test(cmd)) {
    const cmdLine = [quoteWinCmdArg(cmd), ...safeArgs.map(quoteWinCmdArg)].join(" ");
    return {
      command: "cmd.exe",
      args: ["/d", "/s", "/c", `"${cmdLine}"`],
      options: { shell: false, windowsVerbatimArguments: true, windowsHide: true },
    };
  }
  return {
    command: cmd,
    args: safeArgs,
    options: { shell: false, windowsHide: true },
  };
}

function spawnCrossPlatform(cmd, args, opts = {}) {
  const spec = buildCrossPlatformSpawn(cmd, args, process.platform);
  return spawnSync(spec.command, spec.args, {
    ...spec.options,
    ...opts,
  });
}

// ---------------------------------------------------------------------------
// Dynamic iOS Simulator selection (zero hardcoded models, isolated per-run UDID)
// ---------------------------------------------------------------------------

function parseSemverTuple(ver) {
  const parts = String(ver || "")
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number.parseInt(n, 10));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemverDesc(a, b) {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  for (let i = 0; i < 3; i += 1) {
    if (tb[i] !== ta[i]) return tb[i] - ta[i];
  }
  return 0;
}

function rankIpadDeviceType(dt) {
  const name = String(dt?.name || "");
  if (/iPad Pro 13-inch/i.test(name)) return 100;
  if (/iPad Pro 11-inch/i.test(name)) return 90;
  if (/iPad Pro/i.test(name)) return 85;
  if (/iPad Air 13-inch/i.test(name)) return 80;
  if (/iPad Air/i.test(name)) return 75;
  if (/iPad \(/i.test(name) || /^iPad\b/i.test(name)) return 60;
  if (/iPad mini/i.test(name)) return 50;
  return 0;
}

export function selectBestIosSimulatorSpec(runtimesJson, deviceTypesJson) {
  const runtimes = Array.isArray(runtimesJson?.runtimes) ? runtimesJson.runtimes : [];
  const availableIosRuntimes = runtimes
    .filter((r) => {
      const avail = r.isAvailable !== false && !r.availabilityError;
      const isIos =
        String(r.platform || "").toLowerCase() === "ios" ||
        String(r.identifier || "").includes("SimRuntime.iOS-") ||
        /^iOS\b/i.test(String(r.name || ""));
      return avail && isIos && Boolean(r.identifier);
    })
    .sort((a, b) => compareSemverDesc(a.version, b.version));

  if (availableIosRuntimes.length === 0) {
    return { ok: false, reason: "No available iOS Simulator runtime found via xcrun simctl" };
  }

  const allDeviceTypes = Array.isArray(deviceTypesJson?.devicetypes)
    ? deviceTypesJson.devicetypes
    : [];
  const ipadDeviceTypes = allDeviceTypes.filter(
    (dt) =>
      dt &&
      dt.identifier &&
      (/iPad/i.test(String(dt.name || "")) || /iPad/i.test(String(dt.identifier || "")))
  );

  for (const runtime of availableIosRuntimes) {
    let candidates = ipadDeviceTypes;
    if (Array.isArray(runtime.supportedDeviceTypes) && runtime.supportedDeviceTypes.length > 0) {
      const supportedIds = new Set(runtime.supportedDeviceTypes.map((d) => d.identifier));
      const intersected = ipadDeviceTypes.filter((dt) => supportedIds.has(dt.identifier));
      if (intersected.length > 0) candidates = intersected;
    }
    if (candidates.length === 0) continue;
    const sorted = [...candidates].sort((a, b) => {
      const diff = rankIpadDeviceType(b) - rankIpadDeviceType(a);
      if (diff !== 0) return diff;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
    const bestDevice = sorted[0];
    return {
      ok: true,
      runtimeId: runtime.identifier,
      runtimeName: runtime.name || runtime.identifier,
      runtimeVersion: runtime.version || "unknown",
      deviceTypeId: bestDevice.identifier,
      deviceTypeName: bestDevice.name || bestDevice.identifier,
    };
  }

  return { ok: false, reason: "No compatible iPad simulator device type found via xcrun simctl" };
}

function queryHostIosSimulatorSpec() {
  if (process.platform !== "darwin") {
    return { ok: false, reason: "Not macOS" };
  }
  const rtRes = spawnCrossPlatform("xcrun", ["simctl", "list", "runtimes", "available", "-j"], {
    encoding: "utf-8",
  });
  const dtRes = spawnCrossPlatform("xcrun", ["simctl", "list", "devicetypes", "-j"], {
    encoding: "utf-8",
  });
  if (rtRes.status !== 0 || dtRes.status !== 0) {
    return {
      ok: false,
      reason: `xcrun simctl list failed (runtimes=${rtRes.status}, devicetypes=${dtRes.status})`,
    };
  }
  try {
    return selectBestIosSimulatorSpec(JSON.parse(rtRes.stdout), JSON.parse(dtRes.stdout));
  } catch (err) {
    return { ok: false, reason: `Failed to parse simctl JSON: ${err.message}` };
  }
}

// ---------------------------------------------------------------------------
// Path, toolchain & probe helpers
// ---------------------------------------------------------------------------

function resolveRepoRoot(overrideRoot) {
  if (overrideRoot) return path.resolve(overrideRoot);
  return path.resolve(__dirname, "..");
}

function resolveCompanionTool(repoRoot, fileName) {
  const publicTool = path.join(repoRoot, "tools", fileName);
  if (fs.existsSync(publicTool)) return publicTool;
  const sibling = path.join(__dirname, fileName);
  if (fs.existsSync(sibling)) return sibling;
  return publicTool;
}

function resolveNpmCmd() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function resolveGradlewCmd(androidDir) {
  return process.platform === "win32"
    ? path.join(androidDir, "gradlew.bat")
    : path.join(androidDir, "gradlew");
}

function resolvePythonCmd() {
  const candidates =
    process.platform === "win32"
      ? [["python"], ["py", "-3.12"], ["python3"]]
      : [["python3.12"], ["python3"], ["python"]];
  for (const cmd of candidates) {
    const res = spawnCrossPlatform(
      cmd[0],
      [
        ...cmd.slice(1),
        "-c",
        "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}'); sys.exit(0 if sys.version_info >= (3, 12) else 1)",
      ],
      { encoding: "utf-8" }
    );
    if (res.status === 0) {
      return { cmd, version: (res.stdout || "").trim() };
    }
  }
  return null;
}

function probeCommand(bin, args = ["--version"]) {
  const res = spawnCrossPlatform(bin, args, { encoding: "utf-8" });
  if (res.error || res.status !== 0) {
    return { available: false, version: null };
  }
  const firstLine = `${res.stdout || ""}\n${res.stderr || ""}`.trim().split(/\r?\n/)[0] || "ok";
  return { available: true, version: firstLine.trim() };
}

function detectNativeCrates(repoRoot) {
  const cargoToml = path.join(repoRoot, "native", "Cargo.toml");
  const fallback = {
    core: "cyclekit-core",
    ble: "cyclekit-ble",
    napi: "cyclekit-napi",
    mobile: "cyclekit-mobile",
  };
  if (!fs.existsSync(cargoToml)) return fallback;
  const text = fs.readFileSync(cargoToml, "utf-8");
  const members = [...text.matchAll(/"([a-z0-9_-]+)"/g)].map((m) => m[1]);
  return {
    core: members.find((m) => m.endsWith("-core")) || fallback.core,
    ble: members.find((m) => m.endsWith("-ble")) || fallback.ble,
    napi: members.find((m) => m.endsWith("-napi")) || fallback.napi,
    mobile: members.find((m) => m.endsWith("-mobile")) || fallback.mobile,
  };
}

function readExpectedRustChannel(repoRoot) {
  const tc = path.join(repoRoot, "native", "rust-toolchain.toml");
  if (!fs.existsSync(tc)) return null;
  const m = fs.readFileSync(tc, "utf-8").match(/channel\s*=\s*"([^"]+)"/);
  return m ? m[1] : null;
}

function detectInstalledRustTargets() {
  const res = spawnCrossPlatform("rustup", ["target", "list", "--installed"], { encoding: "utf-8" });
  if (res.status !== 0) return [];
  return (res.stdout || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function detectAndroidNdk() {
  const sdkRoot = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "";
  const candidates = [
    process.env.ANDROID_NDK_HOME,
    process.env.ANDROID_NDK_ROOT,
    process.env.NDK_HOME,
  ].filter(Boolean);
  if (sdkRoot) {
    const ndkBase = path.join(sdkRoot, "ndk");
    if (fs.existsSync(ndkBase)) {
      const dirs = fs.readdirSync(ndkBase).sort().reverse();
      for (const d of dirs) candidates.push(path.join(ndkBase, d));
    }
  }
  for (const dir of candidates) {
    const props = path.join(dir, "source.properties");
    if (!fs.existsSync(props)) continue;
    const m = fs.readFileSync(props, "utf-8").match(/Pkg\.Revision\s*=\s*([0-9.]+)/);
    const version = m ? m[1] : path.basename(dir);
    const major = Number.parseInt(String(version).split(".")[0], 10) || 0;
    return { available: true, version, meetsR27: major >= 27 };
  }
  return { available: false, version: null, meetsR27: false };
}

export function probeMobile3dOutput(outDir) {
  const indexHtmlPath = path.join(outDir, "index.html");
  const indexHtmlExists =
    fs.existsSync(indexHtmlPath) && fs.statSync(indexHtmlPath).size > 0;
  const assetsDir = path.join(outDir, "assets");
  let jsAssets = [];
  if (fs.existsSync(assetsDir)) {
    jsAssets = fs
      .readdirSync(assetsDir)
      .filter((f) => f.endsWith(".js") && fs.statSync(path.join(assetsDir, f)).size > 0);
  }
  const ok = indexHtmlExists && jsAssets.length > 0;
  return {
    ok,
    reason: ok ? undefined : "Expected index.html and >= 1 non-empty assets/*.js in mobile-3d outDir",
    indexHtmlExists,
    jsAssetCount: jsAssets.length,
  };
}

function parseCargoPassedTests(stdout) {
  const matches = [...stdout.matchAll(/test result: (ok|FAILED)\. (\d+) passed; (\d+) failed/g)];
  let totalPassed = 0;
  let totalFailed = 0;
  for (const m of matches) {
    totalPassed += Number.parseInt(m[2], 10);
    totalFailed += Number.parseInt(m[3], 10);
  }
  const ok = matches.length > 0 && totalPassed > 0 && totalFailed === 0;
  return {
    ok,
    reason: ok ? undefined : "No passing cargo tests detected (or failures > 0)",
    suiteCount: matches.length,
    totalPassed,
    totalFailed,
  };
}

function parseUnittestSummary(stderr, stdout = "") {
  const combined = `${stderr}\n${stdout}`;
  const m = combined.match(/Ran (\d+) tests? in/);
  const ranCount = m ? Number.parseInt(m[1], 10) : 0;
  const hasOk = /\nOK(?:\s|\n|$)/.test(combined) || /^OK(?:\s|\n|$)/.test(combined);
  const ok = ranCount > 0 && hasOk;
  return {
    ok,
    reason: ok ? undefined : `unittest did not report Ran > 0 tests + OK (ran=${ranCount})`,
    ranCount,
    hasOk,
  };
}

function parseVitestSummary(stdout, stderr = "") {
  const clean = `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;]*m/g, "");
  const testMatch = clean.match(/Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed/);
  const fileMatch = clean.match(/Test Files\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed/);
  const failedTests = testMatch && testMatch[1] ? Number.parseInt(testMatch[1], 10) : 0;
  const passedTests = testMatch ? Number.parseInt(testMatch[2], 10) : 0;
  const passedFiles = fileMatch ? Number.parseInt(fileMatch[2], 10) : 0;
  const ok = passedTests > 0 && failedTests === 0;
  return {
    ok,
    reason: ok ? undefined : `vitest did not report > 0 passed tests (passed=${passedTests}, failed=${failedTests})`,
    passedFiles,
    passedTests,
    failedTests,
  };
}

export function parseJunitXmlDir(dirPath, { requireJnaIntegration = true } = {}) {
  if (!fs.existsSync(dirPath)) {
    return {
      ok: false,
      reason: "JUnit XML test-results directory not found",
      xmlFiles: 0,
      totalTests: 0,
      failures: 0,
      errors: 0,
      skipped: 0,
      jnaIntegrationTests: 0,
      jnaIntegrationSkipped: 0,
      jnaIntegrationOk: false,
    };
  }
  const xmlFiles = fs.readdirSync(dirPath).filter((f) => f.endsWith(".xml")).sort();
  let totalTests = 0;
  let failures = 0;
  let errors = 0;
  let skipped = 0;
  let jnaXmlFound = false;
  let jnaIntegrationTests = 0;
  let jnaIntegrationFailures = 0;
  let jnaIntegrationErrors = 0;
  let jnaIntegrationSkipped = 0;

  for (const f of xmlFiles) {
    const content = fs.readFileSync(path.join(dirPath, f), "utf-8");
    const m = content.match(/<testsuite\b[^>]*>/);
    if (!m) continue;
    const tag = m[0];
    const t = tag.match(/\btests="(\d+)"/);
    const fl = tag.match(/\bfailures="(\d+)"/);
    const er = tag.match(/\berrors="(\d+)"/);
    const sk = tag.match(/\bskipped="(\d+)"/);
    const testsVal = t ? Number.parseInt(t[1], 10) : 0;
    const failVal = fl ? Number.parseInt(fl[1], 10) : 0;
    const errVal = er ? Number.parseInt(er[1], 10) : 0;
    const skipVal = sk ? Number.parseInt(sk[1], 10) : 0;
    totalTests += testsVal;
    failures += failVal;
    errors += errVal;
    skipped += skipVal;
    if (f.includes("RigSimNativeJnaIntegrationTest")) {
      jnaXmlFound = true;
      jnaIntegrationTests += testsVal;
      jnaIntegrationFailures += failVal;
      jnaIntegrationErrors += errVal;
      jnaIntegrationSkipped += skipVal;
    }
  }
  const jnaIntegrationOk =
    !requireJnaIntegration ||
    (jnaXmlFound &&
      jnaIntegrationTests > 0 &&
      jnaIntegrationFailures === 0 &&
      jnaIntegrationErrors === 0 &&
      jnaIntegrationSkipped === 0);
  const ok = totalTests > 0 && failures === 0 && errors === 0 && skipped === 0 && jnaIntegrationOk;
  let reason;
  if (!ok) {
    if (totalTests === 0) {
      reason = "Android JUnit executed 0 tests";
    } else if (failures > 0 || errors > 0) {
      reason = `Android JUnit tests failed (tests=${totalTests}, failures=${failures}, errors=${errors}, skipped=${skipped})`;
    } else if (skipped > 0) {
      reason = `Android JUnit tests had skipped cases — skipped is NEVER PASS (tests=${totalTests}, skipped=${skipped}, jnaSkipped=${jnaIntegrationSkipped})`;
    } else if (!jnaIntegrationOk) {
      reason = `Real Rust JVM+JNA integration test RigSimNativeJnaIntegrationTest was missing or not executed (found=${jnaXmlFound}, tests=${jnaIntegrationTests}, skipped=${jnaIntegrationSkipped})`;
    }
  }
  return {
    ok,
    reason,
    xmlFiles: xmlFiles.length,
    totalTests,
    failures,
    errors,
    skipped,
    jnaIntegrationTests,
    jnaIntegrationSkipped,
    jnaIntegrationOk,
  };
}

export function androidBuildVerdict({ built, apkBytes, junit, apkCheck }) {
  const ok = built && apkBytes > 0 && junit.ok === true && apkCheck.ok === true;
  return {
    ...junit,
    apkBytes,
    apkIntegrity: apkCheck,
    ok,
    reason: ok ? undefined : junit.reason || apkCheck.reason ||
      (apkBytes === 0 ? "Missing app-debug.apk" : "Gradle or APK verification failed"),
  };
}

export function parseXcodeOrSwiftTestCounts(stdout, stderr = "") {
  const combined = `${stdout}\n${stderr}`;
  const xctMatches = [...combined.matchAll(/Executed (\d+) tests?, with (\d+) failures?/g)];
  const stMatches = [...combined.matchAll(/Test run with (\d+) tests?(?: in \d+ suites?)? passed/g)];
  // XCTest prints nested class, bundle and "All tests" summaries for the same run.
  const executed = Number(xctMatches.at(-1)?.[1] ?? 0) + Number(stMatches.at(-1)?.[1] ?? 0);
  const failures = xctMatches.reduce((n, match) => Math.max(n, Number(match[2])), 0);
  const swiftWarnings = (combined.match(/\.swift:\d+(?::\d+)?:\s*warning:/gi) || []).length;
  const ok = executed > 0 && failures === 0 && swiftWarnings === 0;
  return {
    ok,
    reason: ok ? undefined : `Swift checks failed (executed=${executed}, failures=${failures}, warnings=${swiftWarnings})`,
    executed,
    failures,
    swiftWarnings,
  };
}

export function inspectIpadBundle(repoRoot, appDir) {
  const licenses = {};
  for (const name of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.generated.txt"]) {
    const source = fs.readFileSync(path.join(repoRoot, name));
    const bundled = path.join(appDir, "licenses", name);
    if (!source.length || !fs.existsSync(bundled) || !source.equals(fs.readFileSync(bundled))) {
      return { ok: false, reason: "Missing or changed iPad bundle license: " + name };
    }
    licenses[name] = createHash("sha256").update(source).digest("hex");
  }
  const fontCount = fs.readdirSync(appDir, { recursive: true })
    .filter((file) => /\.(ttf|otf|woff2?)$/i.test(file)).length;
  return { ok: fontCount === 0, licenses, fontCount, reason: fontCount ? "Unexpected packaged fonts" : undefined };
}

const NODE_API_EGRESS_PROBE_METHOD = "node-runtime-api-hooks(net,tls,http,https,dns,dgram,fetch)";
const NODE_API_EGRESS_PROBE_SCOPE_NOTE =
  "In-process Node.js runtime API interception (net, tls, http, https, dns, dgram, fetch); complements static proxy guards without claiming OS kernel packet capture.";

function scrubHostPathsFromValue(val, repoRoot) {
  if (typeof val === "string") {
    let out = val;
    if (repoRoot) {
      const absRoot = path.resolve(repoRoot);
      if (out.includes(absRoot)) out = out.split(absRoot).join("<REPO>");
    }
    const home = os.homedir();
    if (home && out.includes(home)) out = out.split(home).join("<HOME>");
    out = out
      .replace(/\/Users\/[A-Za-z0-9._-]+\//g, "<HOME>/")
      .replace(/\/home\/[A-Za-z0-9._-]+\//g, "<HOME>/")
      .replace(/[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g, "<HOME>\\");
    return out;
  }
  if (Array.isArray(val)) return val.map((x) => scrubHostPathsFromValue(x, repoRoot));
  if (val && typeof val === "object") {
    const res = {};
    for (const [k, v] of Object.entries(val)) {
      res[k] = scrubHostPathsFromValue(v, repoRoot);
    }
    return res;
  }
  return val;
}

export function buildOfflineEgressProbe({ rigsimStep, rigsimDetail, sourceTreeDigest, repoRoot = null }) {
  if (!rigsimStep) {
    return null;
  }
  const digestPassthrough =
    typeof sourceTreeDigest === "string" && sourceTreeDigest.trim().length > 0
      ? sourceTreeDigest.trim()
      : null;

  const observer = rigsimDetail && typeof rigsimDetail.networkObserver === "object" ? rigsimDetail.networkObserver : null;
  const observerActive = observer?.active === true;
  const rawAttempts = observer?.outboundAttempts;
  const hasValidAttempts =
    observerActive &&
    typeof rawAttempts === "number" &&
    Number.isInteger(rawAttempts) &&
    rawAttempts >= 0;

  // Fail-closed: NEVER fabricate 0 when probe failed, was missing, or observer was inactive.
  const externalEgressAttempts = hasValidAttempts ? rawAttempts : null;
  const passed =
    rigsimStep.status === "PASS" &&
    rigsimStep.exitCode === 0 &&
    rigsimDetail?.verdict === "PASS" &&
    hasValidAttempts &&
    rawAttempts === 0;

  return {
    verdict: passed ? "PASS" : "FAIL",
    externalEgressAttempts,
    probeMethod: NODE_API_EGRESS_PROBE_METHOD,
    probeScopeNote: NODE_API_EGRESS_PROBE_SCOPE_NOTE,
    canonicalTreeDigest: digestPassthrough,
    observerActive,
    blockedAttempts: Array.isArray(observer?.blockedAttempts)
      ? scrubHostPathsFromValue(observer.blockedAttempts, repoRoot)
      : [],
    fitSummary: rigsimDetail?.fitSummary
      ? scrubHostPathsFromValue(rigsimDetail.fitSummary, repoRoot)
      : null,
    stages: Array.isArray(rigsimDetail?.stages)
      ? scrubHostPathsFromValue(rigsimDetail.stages, repoRoot)
      : [],
    error: !passed ? scrubHostPathsFromValue(rigsimDetail?.error || rigsimStep.probe?.reason || "Runtime egress probe failed or incomplete", repoRoot) : null,
  };
}

export function computeCiOfflineVerdict(steps) {
  const list = Array.isArray(steps) ? steps : [];
  const passed = list.filter((s) => s.status === "PASS");
  const failed = list.filter((s) => s.status === "FAIL");
  const skipped = list.filter((s) => s.status === "SKIPPED_HOST_UNSUPPORTED");
  let verdict = "PASS";
  if (list.length === 0 || failed.length > 0) {
    verdict = "FAIL";
  } else if (skipped.length > 0) {
    verdict = "INCOMPLETE_MATRIX";
  }
  return {
    verdict,
    exitCode: verdict === "PASS" ? 0 : 1,
    totalSteps: list.length,
    passedSteps: passed.length,
    failedSteps: failed.length,
    skippedSteps: skipped.length,
  };
}

export function evaluateStepOutcome({ rawExitCode, spawnError, probe }) {
  if (spawnError) {
    return { status: "FAIL", exitCode: 1, probeFailed: false };
  }
  if (rawExitCode !== 0) {
    return { status: "FAIL", exitCode: rawExitCode, probeFailed: false };
  }
  if (probe && probe.ok === false) {
    return { status: "FAIL", exitCode: 1, probeFailed: true };
  }
  return { status: "PASS", exitCode: 0, probeFailed: false };
}

function sanitizeArgForReport(arg, repoRoot) {
  const s = String(arg);
  const propMatch = s.match(/^(-P[A-Za-z0-9_.-]+=)(.+)$/);
  if (propMatch) {
    return `${propMatch[1]}${sanitizeArgForReport(propMatch[2], repoRoot)}`;
  }
  if (repoRoot) {
    const absRoot = path.resolve(repoRoot);
    if (s === absRoot) return ".";
    if (s.startsWith(absRoot + path.sep)) {
      return path.relative(absRoot, s).split(path.sep).join("/");
    }
  }
  const tmpBase = os.tmpdir();
  if (
    (tmpBase && s.startsWith(tmpBase)) ||
    /^\/(?:private\/)?var\/folders\//.test(s) ||
    /^\/(?:private\/)?tmp\//.test(s)
  ) {
    return `<tmp>/${path.basename(s)}`;
  }
  return scrubHostPathsFromValue(s, repoRoot);
}

// Include earlier compiler/test diagnostics when the tail only says "build failed".
export function diagnosticTail(text, repoRoot) {
  const lines = stripVTControlCharacters(text || "").split(/[\r\n]+/).filter(Boolean);
  const earlier = lines.slice(0, -16);
  const warnings = earlier.filter(line => /\.swift:\d+(?::\d+)?:\s*warning:/i.test(line));
  const errors = earlier.filter(line =>
    /error[: (]|warning:|failed|assertion|recorded an issue|exception|❌|✘/i.test(line));
  return [...new Set([...warnings.slice(-4), ...errors.slice(-12)]), ...lines.slice(-16)].map(line => {
    if (/authorization|cookie|bearer\s|password|secret|(?:access|refresh|id|github)[_-]?token|private key|gh[pousr]_|github_pat_|api[_-]?key|\b(?:token|passwd|credential|signature|session_id)\b["\x27]?\s*[:=]/i.test(line))
      return "[sensitive line omitted]";
    return scrubHostPathsFromValue(line, repoRoot)
      .replace(/(?:\/private)?\/var\/folders\/[^/]+\/[^/]+\//g, "<TEMP>/")
      .replace(/[a-z]:[\\/]Users[\\/][^\\/]+[\\/]/gi, "<HOME>/")
      .replace(/https?:\/\/\S+/gi, "<URL>")
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, "<email>")
      .replace(/[A-Za-z0-9_+\/=-]{48,}/g, "<opaque>")
      .replace(/::/g, ": :").replace(/##\[/g, "# #[").slice(0, 500);
  }).join("\n");
}

function logStep(s, repoRoot) {
  console.log('[' + s.status + '] ' + s.id + ' (exit=' + s.exitCode + ', ' + s.durationMs + 'ms)');
  if (s.status !== "FAIL") return;
  const summary = s.id + " failed (process exit " + (s.rawExitCode ?? s.exitCode) + ", probe failed " + Boolean(s.probeFailed) + ")";
  console.error(summary);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "- " + summary + "\n");
  for (const [key, value] of Object.entries({ probe: s.probe?.reason, stderr: s.stderrTail, stdout: s.stdoutTail })) {
    if (value) for (const line of diagnosticTail(value, repoRoot).split("\n")) console.error("  " + key + " | " + line);
  }
}

function runStep({ id, cmd, args, cwd, repoRoot, env, probeFn }) {
  const started = Date.now();
  const res = spawnCrossPlatform(cmd, args, {
    cwd,
    env,
    encoding: "utf-8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;
  const rawExitCode = res.error ? 1 : res.status === null ? 1 : res.status;
  const stdout = res.stdout || "";
  const stderr = res.error ? `${res.stderr || ""}\n${res.error.message}`.trim() : res.stderr || "";
  const probe = probeFn ? probeFn({ exitCode: rawExitCode, stdout, stderr }) : null;
  const outcome = evaluateStepOutcome({ rawExitCode, spawnError: res.error, probe });
  const relCwd = repoRoot ? path.relative(repoRoot, cwd) || "." : ".";
  return {
    id,
    status: outcome.status,
    exitCode: outcome.exitCode,
    rawExitCode,
    probeFailed: outcome.probeFailed,
    durationMs,
    command: [path.basename(cmd), ...args.map((a) => sanitizeArgForReport(a, repoRoot))],
    cwd: relCwd,
    probe,
    stdoutTail: diagnosticTail(stdout, repoRoot),
    stderrTail: diagnosticTail(stderr, repoRoot),
  };
}

function offlineEnv(extra = {}) {
  return {
    ...process.env,
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "2",
    CARGO_NET_OFFLINE: "true",
    NPM_CONFIG_OFFLINE: "true",
    CYCLESTOP_PACK_MODE: "demo",
    CYCLESTOP_RUNTIME_MODE: "offline",
    ...extra,
  };
}

function onlineDepsEnv(extra = {}) {
  const base = {
    ...process.env,
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "2",
    CYCLESTOP_PACK_MODE: "demo",
    CYCLESTOP_RUNTIME_MODE: "offline",
    ...extra,
  };
  delete base.CARGO_NET_OFFLINE;
  delete base.NPM_CONFIG_OFFLINE;
  return base;
}

// ---------------------------------------------------------------------------
// 1. doctor
// ---------------------------------------------------------------------------

function cmdDoctor(repoRoot, { json }) {
  const py = resolvePythonCmd();
  const nodeCheck = probeCommand(process.execPath, ["--version"]);
  const npmCheck = probeCommand(resolveNpmCmd(), ["--version"]);
  const cargoCheck = probeCommand("cargo", ["--version"]);
  const rustcCheck = probeCommand("rustc", ["--version"]);
  const cargoNdkCheck = probeCommand("cargo", ["ndk", "--version"]);
  const javaCheck = probeCommand("java", ["-version"]);
  const xcodeCheck =
    process.platform === "darwin" ? probeCommand("xcodebuild", ["-version"]) : { available: false, version: null };
  const xcodegenCheck =
    process.platform === "darwin" ? probeCommand("xcodegen", ["--version"]) : { available: false, version: null };
  const simctlSpec = process.platform === "darwin" ? queryHostIosSimulatorSpec() : { ok: false, reason: "Not macOS" };
  const linuxDbusCheck =
    process.platform === "linux"
      ? probeCommand("pkg-config", ["--exists", "dbus-1"])
      : { available: true, version: "n/a" };
  const androidSdk = Boolean(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT);
  const androidNdk = detectAndroidNdk();
  const expectedRust = readExpectedRustChannel(repoRoot);
  const rustcMatchesPinned = Boolean(
    expectedRust && rustcCheck.version && rustcCheck.version.includes(expectedRust)
  );
  const rustTargets = detectInstalledRustTargets();
  const crates = detectNativeCrates(repoRoot);

  const report = {
    host: { platform: process.platform, arch: process.arch },
    repoName: path.basename(repoRoot),
    expectedRustChannel: expectedRust,
    rustcMatchesPinned,
    installedRustTargets: {
      androidArm64: rustTargets.includes("aarch64-linux-android"),
      androidX86_64: rustTargets.includes("x86_64-linux-android"),
      iosArm64: rustTargets.includes("aarch64-apple-ios"),
      iosArm64Sim: rustTargets.includes("aarch64-apple-ios-sim"),
    },
    detectedNativeCrates: crates,
    tools: {
      node: nodeCheck,
      npm: npmCheck,
      python312: py ? { available: true, version: py.version, command: py.cmd } : { available: false, version: null },
      cargo: cargoCheck,
      rustc: rustcCheck,
      cargoNdk: cargoNdkCheck,
      linuxDbusDev: linuxDbusCheck,
      java: javaCheck,
      androidSdk: { available: androidSdk },
      androidNdk,
      xcodebuild: xcodeCheck,
      xcodegen: xcodegenCheck,
      iosSimulator: simctlSpec,
    },
    readiness: {
      core: Boolean(nodeCheck.available && npmCheck.available && py && cargoCheck.available && rustcCheck.available),
      desktop: Boolean(
        nodeCheck.available &&
          npmCheck.available &&
          py &&
          cargoCheck.available &&
          (process.platform !== "linux" || linuxDbusCheck.available)
      ),
      android: Boolean(
        nodeCheck.available &&
          py &&
          cargoCheck.available &&
          cargoNdkCheck.available &&
          javaCheck.available &&
          androidSdk &&
          androidNdk.meetsR27 &&
          rustTargets.includes("aarch64-linux-android")
      ),
      ipad: Boolean(
        process.platform === "darwin" &&
          xcodeCheck.available &&
          xcodegenCheck.available &&
          simctlSpec.ok &&
          cargoCheck.available &&
          rustTargets.includes("aarch64-apple-ios") &&
          rustTargets.includes("aarch64-apple-ios-sim")
      ),
    },
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`CycleStop dev doctor (${process.platform}/${process.arch})`);
    console.log(`  Node: ${nodeCheck.version || "MISSING"} | npm: ${npmCheck.version || "MISSING"}`);
    console.log(`  Python 3.12+: ${py ? py.version : "MISSING"}`);
    console.log(
      `  Rust: ${rustcCheck.version || "MISSING"} (pinned: ${expectedRust || "unknown"}, match=${rustcMatchesPinned})`
    );
    console.log(
      `  Java: ${javaCheck.version || "not found"} | Android SDK: ${androidSdk ? "set" : "not set"} | NDK r27+: ${androidNdk.meetsR27 ? androidNdk.version : "missing"} | cargo-ndk: ${cargoNdkCheck.available ? "ok" : "missing"}`
    );
    if (process.platform === "linux") {
      console.log(`  Linux libdbus-1-dev (pkg-config dbus-1): ${linuxDbusCheck.available ? "ok" : "MISSING"}`);
    }
    if (process.platform === "darwin") {
      console.log(
        `  Xcode: ${xcodeCheck.version || "not found"} | XcodeGen: ${xcodegenCheck.version || "not found"} | iPad Sim: ${simctlSpec.ok ? `${simctlSpec.deviceTypeName} (${simctlSpec.runtimeName})` : simctlSpec.reason}`
      );
    }
    console.log(`  Readiness: ${JSON.stringify(report.readiness)}`);
  }
  return report.readiness.core ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 2. matrix (fixed canonical matrix manifest for exporter verification)
// ---------------------------------------------------------------------------

function cmdMatrix({ json }) {
  if (json) {
    console.log(JSON.stringify(CANONICAL_CI_MATRIX, null, 2));
  } else {
    console.log(`CycleStop Canonical CI Matrix (schema ${CANONICAL_CI_MATRIX.schemaVersion})`);
    for (const t of CANONICAL_CI_MATRIX.targets) {
      console.log(`  [${t.target}] hosts=${t.supportedHosts.join(",")} steps=${t.steps.length}`);
      for (const s of t.steps) {
        console.log(`    - ${s.id}${s.optional ? " (optional)" : ""}: ${s.probe}`);
      }
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------
// 3. fetch-deps (ONLY online public-dependency stage)
// ---------------------------------------------------------------------------

async function ensureGradleWrapperJar(androidDir) {
  const wrapperJar = path.join(androidDir, "gradle", "wrapper", "gradle-wrapper.jar");
  if (fs.existsSync(wrapperJar)) {
    const actual = createHash("sha256").update(fs.readFileSync(wrapperJar)).digest("hex");
    if (actual === GRADLE_WRAPPER_SHA256) return { ok: true, bootstrapped: false, sha256: actual };
    throw new Error(`Existing gradle-wrapper.jar SHA-256 mismatch: ${actual}`);
  }
  const resp = await fetch(GRADLE_WRAPPER_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch official Gradle 8.10.2 wrapper JAR: HTTP ${resp.status}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  const actual = createHash("sha256").update(buf).digest("hex");
  if (actual !== GRADLE_WRAPPER_SHA256) {
    throw new Error(`Downloaded gradle-wrapper.jar SHA-256 mismatch: expected ${GRADLE_WRAPPER_SHA256}, got ${actual}`);
  }
  fs.mkdirSync(path.dirname(wrapperJar), { recursive: true });
  fs.writeFileSync(wrapperJar, buf);
  return { ok: true, bootstrapped: true, sha256: actual };
}

export function resolveAapt2Classifier(platform = process.platform) {
  if (platform === "darwin") return "osx";
  if (platform === "win32") return "windows";
  return "linux";
}

export function resolveHostMobileCdylibName(mobileCrateName = "cyclekit-mobile", platform = process.platform) {
  const stem = String(mobileCrateName).replace(/-/g, "_");
  if (platform === "darwin") return `lib${stem}.dylib`;
  if (platform === "win32") return `${stem}.dll`;
  return `lib${stem}.so`;
}

export function buildGradleOfflinePrefetchInitScript(platform = process.platform) {
  const aapt2Classifier = resolveAapt2Classifier(platform);
  const configListLiteral = ANDROID_REQUIRED_PREFETCH_CONFIGS.map((n) => `"${n}"`).join(", ");
  const mandatoryNonEmpty = [
    "debugCompileClasspath",
    "debugRuntimeClasspath",
    "debugUnitTestCompileClasspath",
    "debugUnitTestRuntimeClasspath",
    "kotlinCompilerClasspath",
    "kotlinCompilerPluginClasspathDebug",
    "kotlinCompilerPluginClasspathDebugUnitTest",
  ]
    .map((n) => `"${n}"`)
    .join(", ");

  return `
allprojects {
    tasks.register("resolveAllOfflineDependencies") {
        doLast {
            def resolvedBuildscript = 0
            buildscript.configurations.findAll { it.canBeResolved && it.name == "classpath" }.each { cfg ->
                def files = cfg.resolve()
                resolvedBuildscript += files.size()
            }

            if (plugins.hasPlugin("com.android.application")) {
                def requiredNames = [${configListLiteral}]
                def mandatoryNonEmpty = [${mandatoryNonEmpty}] as Set
                def resolvedConfigCount = 0
                def resolvedArtifactFiles = 0

                requiredNames.each { cfgName ->
                    def cfg = configurations.findByName(cfgName)
                    if (cfg == null) {
                        if (mandatoryNonEmpty.contains(cfgName)) {
                            throw new GradleException("Required Android prefetch configuration missing: " + cfgName)
                        }
                        return
                    }
                    if (!cfg.canBeResolved) {
                        throw new GradleException("Required Android prefetch configuration is not resolvable: " + cfgName)
                    }
                    def files = (cfgName == "debugUnitTestCompileClasspath")
                        ? cfg.incoming.artifactView {
                              componentFilter { it instanceof org.gradle.api.artifacts.component.ModuleComponentIdentifier }
                          }.files.files
                        : cfg.resolve()
                    if (mandatoryNonEmpty.contains(cfgName) && files.isEmpty()) {
                        throw new GradleException("Mandatory Android prefetch configuration resolved 0 artifacts: " + cfgName)
                    }
                    resolvedConfigCount += 1
                    resolvedArtifactFiles += files.size()
                }

                // Strictly resolve lazily-fetched platform AAPT2 tool artifact required by AGP 8.7.3 offline resource merging/linking.
                def aapt2Coord = "com.android.tools.build:aapt2:${ANDROID_AAPT2_VERSION}:${aapt2Classifier}"
                def aapt2Cfg = configurations.detachedConfiguration(dependencies.create(aapt2Coord))
                aapt2Cfg.transitive = false
                def aapt2Files = aapt2Cfg.resolve()
                if (aapt2Files.isEmpty() || !aapt2Files.any { it.isFile() && it.length() > 0L }) {
                    throw new GradleException("Failed to resolve required AAPT2 artifact: " + aapt2Coord)
                }

                println("PREFETCH_OK: project=" + project.path +
                    " buildscriptFiles=" + resolvedBuildscript +
                    " configs=" + resolvedConfigCount +
                    " artifacts=" + resolvedArtifactFiles +
                    " aapt2=" + aapt2Files.collect { it.name }.join(","))
            }
        }
    }
}
`.trimStart();
}

export function writeGradleOfflinePrefetchInitScript(dir, platform = process.platform) {
  const initPath = path.join(dir, "prefetch-offline.gradle");
  fs.writeFileSync(initPath, buildGradleOfflinePrefetchInitScript(platform), "utf-8");
  return initPath;
}

export function buildAndroidFetchDepsArgs(initScript) {
  return [
    "--no-daemon",
    "-I",
    initScript,
    "resolveAllOfflineDependencies",
    "-PcycleStopPackMode=demo",
    "--max-workers=2",
    "--console=plain",
  ];
}

export function probeAndroidFetchDepsOutput(stdout) {
  const text = String(stdout || "");
  const buildSuccessful = text.includes("BUILD SUCCESSFUL");
  const prefetchMarker = text.includes("PREFETCH_OK:");
  const forbiddenExecuted = ANDROID_FORBIDDEN_FETCH_DEPS_TASKS.filter((taskName) =>
    text.includes(`> Task ${taskName}`)
  );
  const ok = buildSuccessful && prefetchMarker && forbiddenExecuted.length === 0;
  let reason;
  if (!ok) {
    if (forbiddenExecuted.length > 0) {
      reason = `fetch-deps MUST NOT compile, test, package, or trigger preBuild (executed: ${forbiddenExecuted.join(", ")})`;
    } else if (!prefetchMarker) {
      reason = "Gradle offline prefetch did not report PREFETCH_OK summary";
    } else {
      reason = "Gradle offline prefetch did not report BUILD SUCCESSFUL";
    }
  }
  return {
    ok,
    reason,
    buildSuccessful,
    prefetchMarker,
    forbiddenExecuted,
  };
}

export function buildAndroidCiOfflineGradleArgs({ hostNativeLibDir }) {
  return [
    "--offline",
    "--no-daemon",
    "--rerun-tasks",
    ":app:testDebugUnitTest",
    ":app:mergeDebugAssets",
    ":app:assembleDebug",
    "-PcycleStopPackMode=demo",
    `-PcycleStopHostNativeLibDir=${hostNativeLibDir}`,
    "--max-workers=2",
    "--console=plain",
  ];
}

export function probeAndroidNativeArtifacts({ androidDir, hostNativeLibDir, mobileCrateName = "cyclekit-mobile", platform = process.platform }) {
  const jniDir = path.join(androidDir, "app", "src", "main", "jniLibs", "arm64-v8a");
  const soFile = fs.existsSync(jniDir)
    ? fs.readdirSync(jniDir).find((f) => f.endsWith("_mobile.so") && fs.statSync(path.join(jniDir, f)).size > 0)
    : null;
  const uniffiDir = path.join(androidDir, "app", "src", "main", "java", "cn", "cyclestop", "cyclekit", "mobile", "uniffi");
  const bindingFile = fs.existsSync(uniffiDir)
    ? fs.readdirSync(uniffiDir).find((f) => f.endsWith("_mobile.kt") && fs.statSync(path.join(uniffiDir, f)).size > 0)
    : null;
  const hostLibName = resolveHostMobileCdylibName(mobileCrateName, platform);
  const hostLibPath = hostNativeLibDir ? path.join(hostNativeLibDir, hostLibName) : "";
  const hostLibExists = Boolean(hostLibPath && fs.existsSync(hostLibPath) && fs.statSync(hostLibPath).size > 0);

  const ok = Boolean(soFile) && Boolean(bindingFile) && hostLibExists;
  let reason;
  if (!soFile) reason = "Missing built arm64-v8a lib*_mobile.so";
  else if (!bindingFile) reason = "Missing generated UniFFI Kotlin binding *_mobile.kt";
  else if (!hostLibExists) reason = `Missing freshly built host cdylib ${hostLibName} for JVM+JNA integration test`;

  return {
    ok,
    reason,
    soFile: soFile || null,
    bindingFile: bindingFile || null,
    hostLibFile: hostLibExists ? hostLibName : null,
  };
}

function verifyAndroidDebugApkIntegrity({ pyBin, pyPrefix, repoRoot, androidDir, apkPath }) {
  if (!fs.existsSync(apkPath) || fs.statSync(apkPath).size === 0) {
    return { ok: false, reason: "Missing or empty app-debug.apk" };
  }
  const verifierPy = `
import hashlib, json, sys, zipfile
from pathlib import Path

repo_root = Path(sys.argv[1])
android_dir = Path(sys.argv[2])
apk_path = Path(sys.argv[3])

def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()

violations = []
with zipfile.ZipFile(apk_path, "r") as zf:
    names = set(zf.namelist())
    font_exts = (".ttf", ".otf", ".woff", ".woff2")
    bundled_fonts = [n for n in sorted(names) if n.lower().endswith(font_exts)]
    if bundled_fonts:
        violations.append(f"Forbidden bundled fonts in APK: {bundled_fonts}")

    licenses_ok = {}
    for lic in ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.generated.txt"):
        entry = f"assets/licenses/{lic}"
        root_file = repo_root / lic
        if not root_file.is_file():
            violations.append(f"Missing repo root {lic}")
            licenses_ok[lic] = False
        elif entry not in names:
            violations.append(f"Missing {entry} in APK")
            licenses_ok[lic] = False
        else:
            match = sha256(zf.read(entry)) == sha256(root_file.read_bytes())
            licenses_ok[lic] = match
            if not match:
                violations.append(f"SHA-256 mismatch for {entry}")

    runtime_entry = "assets/cyclekit-runtime.json"
    runtime_src = repo_root / "config" / "cyclekit-runtime.json"
    runtime_ok = runtime_entry in names and runtime_src.is_file() and sha256(zf.read(runtime_entry)) == sha256(runtime_src.read_bytes())
    if not runtime_ok:
        violations.append("Missing or mismatched assets/cyclekit-runtime.json in APK")

    pack_count = 0
    pack_paths = []
    idx_entry = "assets/open-packs/index.json"
    if idx_entry not in names:
        violations.append("Missing assets/open-packs/index.json in APK")
    else:
        idx = json.loads(zf.read(idx_entry).decode("utf-8"))
        packs = idx.get("packs", [])
        pack_count = len(packs)
        pack_paths = [p.get("path") for p in packs]
        for req in ("scene/short-climb", "rider/basic", "skin/slate", "hud/minimal"):
            if req not in pack_paths:
                violations.append(f"Missing required demo pack {req} in APK index.json")

    so_entries = [n for n in sorted(names) if n.startswith("lib/arm64-v8a/") and n.endswith("_mobile.so")]
    so_match = False
    if len(so_entries) != 1:
        violations.append(f"Expected 1 arm64-v8a *_mobile.so in APK, got {so_entries}")
    else:
        so_name = Path(so_entries[0]).name
        src_so = android_dir / "app" / "src" / "main" / "jniLibs" / "arm64-v8a" / so_name
        if not src_so.is_file():
            violations.append(f"Missing source {so_name} in jniLibs/arm64-v8a")
        else:
            so_match = sha256(zf.read(so_entries[0])) == sha256(src_so.read_bytes())
            if not so_match:
                violations.append(f"APK {so_entries[0]} SHA-256 mismatch against jniLibs/arm64-v8a/{so_name}")

print(json.dumps({
    "ok": len(violations) == 0,
    "violations": violations,
    "bundledFontCount": len(bundled_fonts),
    "licensesVerified": licenses_ok,
    "runtimeConfigVerified": runtime_ok,
    "openPackCount": pack_count,
    "openPackPaths": pack_paths,
    "arm64SoMatched": so_match,
}))
`;
  const res = spawnCrossPlatform(pyBin, [...pyPrefix, "-c", verifierPy, repoRoot, androidDir, apkPath], {
    cwd: repoRoot,
    encoding: "utf-8",
  });
  if (res.status !== 0) {
    return { ok: false, reason: `APK integrity verifier exited with ${res.status}: ${(res.stderr || "").trim()}` };
  }
  try {
    const parsed = JSON.parse((res.stdout || "").trim());
    return {
      ...parsed,
      reason: parsed.ok ? undefined : (parsed.violations || []).join("; "),
    };
  } catch (err) {
    return { ok: false, reason: `Invalid APK verifier JSON: ${err.message}` };
  }
}

async function cmdFetchDeps(repoRoot, { target, json }) {
  const validTargets = new Set(["all", "rust", "desktop", "android", "ipad"]);
  if (!validTargets.has(target)) {
    console.error(`Unknown fetch-deps target: ${target}`);
    return 1;
  }
  const env = onlineDepsEnv();
  const steps = [];
  const tempWorkDirs = [];
  const mkTmp = (prefix) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempWorkDirs.push(d);
    return d;
  };

  try {
    if (target === "all" || target === "rust") {
      steps.push(
        runStep({
          id: "fetch-rust-native",
          cmd: "cargo",
          args: ["fetch", "--locked", "--manifest-path", path.join("native", "Cargo.toml")],
          cwd: repoRoot,
          repoRoot,
          env,
        })
      );
      steps.push(
        runStep({
          id: "fetch-rust-rigsim",
          cmd: "cargo",
          args: ["fetch", "--locked", "--manifest-path", path.join("tools", "rigsim", "Cargo.toml")],
          cwd: repoRoot,
          repoRoot,
          env,
        })
      );
    }

    if (target === "all" || target === "desktop") {
      steps.push(
        runStep({
          id: "fetch-desktop-npm",
          cmd: resolveNpmCmd(),
          args: ["--prefix", path.join("apps", "desktop"), "ci", "--no-audit", "--no-fund"],
          cwd: repoRoot,
          repoRoot,
          env,
        })
      );
    }

    if (target === "all" || target === "android") {
      const androidDir = path.join(repoRoot, "apps", "android");
      const hasJava = probeCommand("java", ["-version"]).available;
      const hasSdk = Boolean(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT);
      if (target === "android" || (hasJava && hasSdk)) {
        const started = Date.now();
        try {
          const info = await ensureGradleWrapperJar(androidDir);
          steps.push({
            id: "bootstrap-gradle-wrapper",
            status: "PASS",
            exitCode: 0,
            rawExitCode: 0,
            probeFailed: false,
            durationMs: Date.now() - started,
            probe: info,
          });
        } catch (err) {
          steps.push({
            id: "bootstrap-gradle-wrapper",
            status: "FAIL",
            exitCode: 1,
            rawExitCode: 1,
            probeFailed: false,
            durationMs: Date.now() - started,
            stderrTail: String(err.message || err),
          });
        }
        if (steps[steps.length - 1].exitCode === 0) {
          // Strict zero-compilation offline Gradle prefetch: resolve ONLY required configurations,
          // buildscript plugins, Kotlin 2.0.21/Compose compiler plugins, test deps, and lazily-resolved
          // platform AAPT2 (8.7.3-12006047) into GRADLE_USER_HOME — NEVER compiling, testing, packaging,
          // or triggering :app:preBuild before UniFFI bindings exist.
          const prefetchTmp = mkTmp("cyclestop-gradle-prefetch-");
          const initScript = writeGradleOfflinePrefetchInitScript(prefetchTmp, process.platform);
          const androidEnv = onlineDepsEnv({
            ANDROID_USER_HOME: process.env.ANDROID_USER_HOME || path.join(prefetchTmp, "android-home"),
          });
          steps.push(
            runStep({
              id: "fetch-android-gradle-full-offline-cache",
              cmd: resolveGradlewCmd(androidDir),
              args: buildAndroidFetchDepsArgs(initScript),
              cwd: androidDir,
              repoRoot,
              env: androidEnv,
              probeFn: ({ stdout }) => probeAndroidFetchDepsOutput(stdout),
            })
          );
        }
      } else {
        steps.push({
          id: "fetch-android-gradle-full-offline-cache",
          status: "SKIPPED_HOST_UNSUPPORTED",
          exitCode: 0,
          rawExitCode: 0,
          probeFailed: false,
          durationMs: 0,
        });
      }
    }

    if (target === "all" || target === "ipad") {
      if (process.platform === "darwin") {
        steps.push(
          runStep({
            id: "fetch-ipad-swiftpm",
            cmd: "swift",
            args: ["package", "resolve"],
            cwd: path.join(repoRoot, "apps", "ios", "Packages", "CycleStopCore"),
            repoRoot,
            env,
          })
        );
      } else if (target === "ipad") {
        steps.push({
          id: "fetch-ipad-swiftpm",
          status: "FAIL",
          exitCode: 1,
          rawExitCode: 1,
          probeFailed: false,
          durationMs: 0,
          stderrTail: "iPad target requires macOS host",
        });
      } else {
        steps.push({
          id: "fetch-ipad-swiftpm",
          status: "SKIPPED_HOST_UNSUPPORTED",
          exitCode: 0,
          rawExitCode: 0,
          probeFailed: false,
          durationMs: 0,
        });
      }
    }
  } finally {
    for (const d of tempWorkDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }

  const failed = steps.filter((s) => s.status === "FAIL");
  const skipped = steps.filter((s) => s.status === "SKIPPED_HOST_UNSUPPORTED");
  const incompleteAll = target === "all" && skipped.length > 0;
  const verdict = failed.length > 0 ? "FAIL" : incompleteAll ? "INCOMPLETE_MATRIX" : "PASS";
  const summary = { command: "fetch-deps", target, verdict, steps };
  if (json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const s of steps) {
      logStep(s, repoRoot);
    }
  }
  return verdict === "PASS" ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 4. supply-chain-verify (strictly offline, zero private scripts)
// ---------------------------------------------------------------------------

function cmdSupplyChainVerify(repoRoot, { json }) {
  const auditScript = resolveCompanionTool(repoRoot, "public-audit.mjs");
  const args = [auditScript, "--root", repoRoot, "--mode", "supply-chain"];
  if (json) args.push("--json");
  const res = spawnCrossPlatform(process.execPath, args, {
    cwd: repoRoot,
    env: offlineEnv(),
    stdio: "inherit",
  });
  return res.status === null ? 1 : res.status;
}

// ---------------------------------------------------------------------------
// 5. ci-offline (single-target or full serial offline matrix — fail-closed!)
// ---------------------------------------------------------------------------

function runIpadIsolatedSimulatorTests({ repoRoot, env, mkTmp }) {
  const started = Date.now();
  const spec = queryHostIosSimulatorSpec();
  if (!spec.ok) {
    return {
      id: "ipad-simulator-tests",
      status: "FAIL",
      exitCode: 1,
      rawExitCode: 1,
      probeFailed: true,
      durationMs: Date.now() - started,
      command: ["xcrun", "simctl", "list"],
      cwd: "apps/ios",
      probe: spec,
      stdoutTail: "",
      stderrTail: spec.reason || "No iPad simulator runtime available",
    };
  }

  const simName = `CycleStop-CI-Isolated-${Date.now()}-${process.pid}`;
  const createRes = spawnCrossPlatform(
    "xcrun",
    ["simctl", "create", simName, spec.deviceTypeId, spec.runtimeId],
    { cwd: repoRoot, env, encoding: "utf-8" }
  );
  const createdUdid = (createRes.stdout || "").trim();
  const validUdid = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(
    createdUdid
  );
  if (createRes.status !== 0 || !validUdid) {
    return {
      id: "ipad-simulator-tests",
      status: "FAIL",
      exitCode: 1,
      rawExitCode: createRes.status === null ? 1 : createRes.status,
      probeFailed: true,
      durationMs: Date.now() - started,
      command: ["xcrun", "simctl", "create", simName, spec.deviceTypeId, spec.runtimeId],
      cwd: "apps/ios",
      probe: { ok: false, reason: "Failed to create isolated iPad simulator UDID", spec },
      stdoutTail: (createRes.stdout || "").trim(),
      stderrTail: (createRes.stderr || "").trim(),
    };
  }

  const derivedDataDir = mkTmp("cyclestop-ipad-derived-");
  const iosDir = path.join(repoRoot, "apps", "ios");
  let testStep = null;
  let cleanedUp = false;
  try {
    testStep = runStep({
      id: "ipad-simulator-tests",
      cmd: "xcodebuild",
      args: [
        "test",
        "-project",
        "CycleStop.xcodeproj",
        "-scheme",
        "CycleStop",
        "-configuration",
        "Release",
        "-destination",
        `platform=iOS Simulator,id=${createdUdid}`,
        "-derivedDataPath",
        derivedDataDir,
        "-jobs",
        "2",
        "-parallel-testing-enabled",
        "NO",
        "ENABLE_TESTABILITY=YES",
        "CODE_SIGNING_ALLOWED=NO",
        "CODE_SIGNING_REQUIRED=NO",
        "DEVELOPMENT_TEAM=",
      ],
      cwd: iosDir,
      repoRoot,
      env,
      probeFn: ({ stdout, stderr }) => {
        const succeeded = stdout.includes("** TEST SUCCEEDED **");
        const counts = parseXcodeOrSwiftTestCounts(stdout, stderr);
        const bundle = succeeded
          ? inspectIpadBundle(repoRoot, path.join(derivedDataDir, "Build", "Products", "Release-iphonesimulator", "CycleStop.app"))
          : null;
        const ok = succeeded && counts.ok && bundle.ok;
        return {
          ok,
          reason: ok ? undefined : counts.reason || bundle?.reason || "xcodebuild test did not print ** TEST SUCCEEDED **",
          testSucceededBanner: succeeded,
          executed: counts.executed,
          failures: counts.failures,
          swiftWarnings: counts.swiftWarnings,
          bundle,
          runtimeName: spec.runtimeName,
          deviceTypeName: spec.deviceTypeName,
          isolatedSimulatorCreated: true,
        };
      },
    });
  } finally {
    // Strictly shut down & delete ONLY the isolated simulator UDID created by this run.
    spawnCrossPlatform("xcrun", ["simctl", "shutdown", createdUdid], { encoding: "utf-8" });
    const delRes = spawnCrossPlatform("xcrun", ["simctl", "delete", createdUdid], {
      encoding: "utf-8",
    });
    cleanedUp = delRes.status === 0;
  }

  if (testStep) {
    testStep.probe = {
      ...(testStep.probe || {}),
      simulatorCleanedUp: cleanedUp,
    };
    if (!cleanedUp) {
      testStep.probe.ok = false;
      testStep.probe.reason = "Failed to delete isolated simulator UDID after test run";
      testStep.status = "FAIL";
      testStep.exitCode = 1;
      testStep.probeFailed = true;
    }
  }
  return testStep;
}

function runCompositeRigsimCargoStep({ repoRoot, env, crates }) {
  const started = Date.now();
  const subCommands = [
    {
      name: "tools-rigsim-workspace",
      args: ["test", "--offline", "--locked", "--manifest-path", path.join("tools", "rigsim", "Cargo.toml"), "--workspace", "-j", "2"],
    },
    {
      name: `${crates.ble}-rigsim-transport`,
      args: ["test", "--offline", "--locked", "--manifest-path", path.join("native", "Cargo.toml"), "-p", crates.ble, "--lib", "rigsim_transport", "-j", "2"],
    },
    {
      name: `${crates.napi}-rigsim-tests`,
      args: ["test", "--offline", "--locked", "--manifest-path", path.join("native", "Cargo.toml"), "-p", crates.napi, "--lib", "rigsim_tests", "-j", "2"],
    },
  ];

  const subSuites = [];
  let totalPassed = 0;
  let totalFailed = 0;
  let allOk = true;
  let firstFailureCode = 0;
  const stdoutChunks = [];
  const stderrChunks = [];

  for (const sub of subCommands) {
    const res = spawnCrossPlatform("cargo", sub.args, {
      cwd: repoRoot,
      env,
      encoding: "utf-8",
      maxBuffer: 32 * 1024 * 1024,
    });
    const rc = res.error ? 1 : res.status === null ? 1 : res.status;
    const out = res.stdout || "";
    const err = res.error ? `${res.stderr || ""}\n${res.error.message}`.trim() : res.stderr || "";
    const parsed = parseCargoPassedTests(out);
    const subOk = rc === 0 && parsed.ok;
    subSuites.push({
      name: sub.name,
      exitCode: rc,
      ok: subOk,
      totalPassed: parsed.totalPassed,
      totalFailed: parsed.totalFailed,
      reason: subOk ? undefined : parsed.reason || `cargo test exited with ${rc}`,
    });
    totalPassed += parsed.totalPassed;
    totalFailed += parsed.totalFailed;
    stdoutChunks.push(`--- ${sub.name} (exit=${rc}) ---\n${out.split(/\r?\n/).slice(-6).join("\n")}`);
    if (err.trim()) {
      stderrChunks.push(`--- ${sub.name} ---\n${err.split(/\r?\n/).slice(-6).join("\n")}`);
    }
    if (!subOk) {
      allOk = false;
      if (firstFailureCode === 0) firstFailureCode = rc === 0 ? 1 : rc;
    }
  }

  return {
    id: "rust-rigsim-workspace",
    status: allOk ? "PASS" : "FAIL",
    exitCode: allOk ? 0 : firstFailureCode || 1,
    rawExitCode: allOk ? 0 : firstFailureCode || 1,
    probeFailed: !allOk && firstFailureCode === 1,
    durationMs: Date.now() - started,
    command: ["cargo", "test", "--offline", "--locked", "(rigsim workspace + ble rigsim_transport + napi rigsim_tests)"],
    cwd: ".",
    probe: {
      ok: allOk,
      reason: allOk ? undefined : "One or more Rust rigsim test suites failed or executed 0 tests",
      totalPassed,
      totalFailed,
      subSuites,
    },
    stdoutTail: stdoutChunks.join("\n"),
    stderrTail: stderrChunks.join("\n"),
  };
}

function cmdCiOffline(repoRoot, { target, reportPath, addonPath = null }) {
  const validTargets = new Set(VALID_CI_OFFLINE_TARGETS);
  if (!validTargets.has(target)) {
    const errReport = {
      command: "ci-offline",
      target,
      host: { platform: process.platform, arch: process.arch },
      verdict: "FAIL",
      error: `Unknown ci-offline target: ${target}`,
      passedSteps: 0,
      failedSteps: 1,
      skippedSteps: 0,
      steps: [],
    };
    if (reportPath) {
      fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
      fs.writeFileSync(path.resolve(reportPath), JSON.stringify(errReport, null, 2) + "\n", "utf-8");
    }
    console.error(`Unknown ci-offline target: ${target} (valid: ${VALID_CI_OFFLINE_TARGETS.join(", ")})`);
    return 1;
  }

  const pyInfo = resolvePythonCmd();
  const pyBin = pyInfo ? pyInfo.cmd[0] : "python3.12";
  const pyPrefix = pyInfo ? pyInfo.cmd.slice(1) : [];
  const npmCmd = resolveNpmCmd();
  const env = offlineEnv();
  const crates = detectNativeCrates(repoRoot);
  const steps = [];
  const tempWorkDirs = [];
  let rigsimStepRef = null;
  let rigsimDetailRef = null;

  const mkTmp = (prefix) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempWorkDirs.push(dir);
    return dir;
  };

  try {
    if (target === "all" || target === "audit") {
      const selfTestScript = resolveCompanionTool(repoRoot, "ci-self-test.mjs");
      const auditScript = resolveCompanionTool(repoRoot, "public-audit.mjs");
      steps.push(
        runStep({
          id: "ci-self-test",
          cmd: process.execPath,
          args: ["--test", "--test-reporter=tap", selfTestScript],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ stdout }) => {
            const count = (label) => Number(stdout.match(new RegExp("^# " + label + " ([0-9]+)\\s*$", "m"))?.[1]);
            const passed = count("pass");
            const failedCount = count("fail");
            const ok = passed > 0 && failedCount === 0 && count("tests") === passed;
            return {
              ok,
              reason: ok ? undefined : `ci-self-test reported pass=${passed}, fail=${failedCount}`,
              passed,
              failed: failedCount,
            };
          },
        })
      );
      steps.push(
        runStep({
          id: "public-audit",
          cmd: process.execPath,
          args: [auditScript, "--root", repoRoot, "--mode", "all", "--json"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ stdout }) => {
            try {
              const j = JSON.parse(stdout);
              const ok = j.verdict === "PASS" && j.findingCount === 0;
              return {
                ok,
                reason: ok ? undefined : `public-audit verdict=${j.verdict}, findings=${j.findingCount}`,
                verdict: j.verdict,
                findingCount: j.findingCount,
                checked: j.checked,
              };
            } catch {
              return { ok: false, reason: "Failed to parse public-audit JSON output" };
            }
          },
        })
      );
    }

    if (target === "all" || target === "packctl") {
      const packctlEnv = offlineEnv({
        PYTHONPATH: `${path.join("tools", "packctl", "src")}${path.delimiter}${path.join("tools", "packctl")}`,
      });
      steps.push(
        runStep({
          id: "packctl-unit-tests",
          cmd: pyBin,
          args: [...pyPrefix, "-m", "unittest", "discover", "-s", path.join("tools", "packctl", "tests"), "-v"],
          cwd: repoRoot,
          repoRoot,
          env: packctlEnv,
          probeFn: ({ stderr, stdout }) => parseUnittestSummary(stderr, stdout),
        })
      );
    }

    if (target === "all" || target === "packs") {
      const packctlOnlyEnv = offlineEnv({ PYTHONPATH: path.join("tools", "packctl", "src") });
      const packOut = mkTmp("cyclestop-packs-ci-");
      const requiredPacks = [
        "content/demo/scene/short-climb",
        "content/demo/rider/basic",
        "content/demo/skin/slate",
        "content/demo/hud/minimal",
      ];
      const optionalPacks = ["content/demo/scene/hairpins"];
      const packRels = [
        requiredPacks[0],
        ...optionalPacks.filter((rel) => fs.existsSync(path.join(repoRoot, rel))),
        ...requiredPacks.slice(1),
      ];

      for (const rel of packRels) {
        const slug = rel.replace(/[\\/]/g, "-");
        const valJson = path.join(packOut, `val-${slug}.json`);
        const prevHtml = path.join(packOut, `prev-${slug}.html`);
        const prevJson = path.join(packOut, `prev-${slug}.json`);
        steps.push(
          runStep({
            id: `validate-${slug}`,
            cmd: pyBin,
            args: [...pyPrefix, "-m", "packctl", "validate", rel, "--profile", "community", "--report", valJson],
            cwd: repoRoot,
            repoRoot,
            env: packctlOnlyEnv,
            probeFn: ({ stdout }) => {
              const digest = (stdout.match(/digest=(sha256:[0-9a-f]{64})/) || [null, null])[1];
              const ok = Boolean(digest) && fs.existsSync(valJson);
              return {
                ok,
                reason: ok ? undefined : "Missing validated sha256 digest or report JSON",
                digest,
              };
            },
          })
        );
        steps.push(
          runStep({
            id: `preview-${slug}`,
            cmd: pyBin,
            args: [
              ...pyPrefix,
              "-m",
              "packctl",
              "preview",
              rel,
              "--demo-root",
              path.join("content", "demo"),
              "--html-out",
              prevHtml,
              "--output",
              prevJson,
            ],
            cwd: repoRoot,
            repoRoot,
            env: packctlOnlyEnv,
            probeFn: () => {
              const htmlSize = fs.existsSync(prevHtml) ? fs.statSync(prevHtml).size : 0;
              let status = null;
              if (fs.existsSync(prevJson)) {
                try {
                  status = JSON.parse(fs.readFileSync(prevJson, "utf-8")).status || null;
                } catch {
                  status = null;
                }
              }
              const ok = htmlSize > 1024 && status === "offline-preview-ready";
              return {
                ok,
                reason: ok ? undefined : `Preview probe failed (htmlSize=${htmlSize}, status=${status})`,
                htmlExists: htmlSize > 0,
                htmlSize,
                previewStatus: status,
              };
            },
          })
        );
      }

      const stageOut = mkTmp("cyclestop-prepare-ci-");
      steps.push(
        runStep({
          id: "prepare-demo-packs",
          cmd: pyBin,
          args: [...pyPrefix, path.join("scripts", "prepare_demo_packs.py"), "--out", stageOut, "--root", path.join("content", "demo")],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: () => {
            const idxPath = path.join(stageOut, "index.json");
            const noticesPath = path.join(stageOut, "THIRD_PARTY_NOTICES.generated.txt");
            let packCount = 0;
            if (fs.existsSync(idxPath)) {
              try {
                const idx = JSON.parse(fs.readFileSync(idxPath, "utf-8"));
                packCount = Array.isArray(idx.packs) ? idx.packs.length : 0;
              } catch {
                packCount = 0;
              }
            }
            const noticesBytes = fs.existsSync(noticesPath) ? fs.statSync(noticesPath).size : 0;
            const ok = packCount >= 4 && noticesBytes > 10000;
            return {
              ok,
              reason: ok ? undefined : `Prepared demo packs incomplete (packs=${packCount}, noticesBytes=${noticesBytes})`,
              packCount,
              noticesBytes,
            };
          },
        })
      );
      steps.push(
        runStep({
          id: "scripts-demo-pack-tests",
          cmd: pyBin,
          args: [...pyPrefix, "-m", "unittest", path.join("scripts", "tests", "test_demo_packs.py"), "-v"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ stderr, stdout }) => parseUnittestSummary(stderr, stdout),
        })
      );
    }

    if (target === "all" || target === "rust") {
      steps.push(
        runStep({
          id: "rust-check-zero-os-deps",
          cmd: process.execPath,
          args: [path.join("scripts", "build-native.mjs"), "--check-zero-os-deps"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ exitCode }) => ({ ok: exitCode === 0 }),
        })
      );
      steps.push(
        runStep({
          id: "rust-core-default",
          cmd: "cargo",
          args: ["test", "--offline", "--locked", "--manifest-path", path.join("native", "Cargo.toml"), "-p", crates.core, "-j", "2"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ stdout }) => parseCargoPassedTests(stdout),
        })
      );
      steps.push(
        runStep({
          id: "rust-core-fake-adapter",
          cmd: "cargo",
          args: ["test", "--offline", "--locked", "--manifest-path", path.join("native", "Cargo.toml"), "-p", crates.core, "--features", "fake-adapter", "-j", "2"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ stdout }) => parseCargoPassedTests(stdout),
        })
      );
      steps.push(
        runStep({
          id: "rust-mobile",
          cmd: "cargo",
          args: ["test", "--offline", "--locked", "--manifest-path", path.join("native", "Cargo.toml"), "-p", crates.mobile, "-j", "2"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ stdout }) => parseCargoPassedTests(stdout),
        })
      );
    }

    if (target === "all" || target === "rigsim") {
      steps.push(runCompositeRigsimCargoStep({ repoRoot, env, crates }));
    }

    if (target === "all" || target === "desktop") {
      steps.push(
        runStep({
          id: "desktop-build-native",
          cmd: process.execPath,
          args: [path.join("scripts", "build-native.mjs"), "--locked", "--no-default-features", "--smoke"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ exitCode }) => {
            const nativeDir = path.join(repoRoot, "dist", "native");
            const addonFile = resolveTargetSpec().artifactName;
            const ok = exitCode === 0 && fs.existsSync(path.join(nativeDir, addonFile));
            return {
              ok,
              reason: ok ? undefined : "Expected native build and smoke check for " + addonFile,
              addonFile: addonFile || null,
            };
          },
        })
      );
      steps.push(
        runStep({
          id: "desktop-typecheck",
          cmd: npmCmd,
          args: ["--prefix", path.join("apps", "desktop"), "run", "typecheck"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ exitCode }) => ({ ok: exitCode === 0 }),
        })
      );
      steps.push(
        runStep({
          id: "desktop-unit-tests",
          cmd: npmCmd,
          args: ["--prefix", path.join("apps", "desktop"), "test"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: ({ stdout, stderr }) => parseVitestSummary(stdout, stderr),
        })
      );
      steps.push(
        runStep({
          id: "desktop-build",
          cmd: npmCmd,
          args: ["--prefix", path.join("apps", "desktop"), "run", "build"],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: () => {
            const mainJs = path.join(repoRoot, "apps", "desktop", "out", "main", "index.js");
            const rendererHtml = path.join(repoRoot, "apps", "desktop", "out", "renderer", "index.html");
            const ok = fs.existsSync(mainJs) && fs.existsSync(rendererHtml);
            return {
              ok,
              reason: ok ? undefined : "Missing apps/desktop/out/main/index.js or out/renderer/index.html",
              mainJsExists: fs.existsSync(mainJs),
              rendererHtmlExists: fs.existsSync(rendererHtml),
            };
          },
        })
      );
    }

    if (target === "all" || target === "rigsim-e2e") {
      const probeScript = resolveCompanionTool(repoRoot, "rigsim-e2e-probe.mjs");
      const probeOut = path.join(mkTmp("cyclestop-rigsim-e2e-report-"), "rigsim-e2e.json");
      const probeArgs = [probeScript, "--root", repoRoot, "--report", probeOut, "--json"];
      if (addonPath) {
        probeArgs.push("--addon", path.resolve(addonPath));
      }
      const step = runStep({
        id: "rigsim-e2e-fit-and-network-probe",
        cmd: process.execPath,
        args: probeArgs,
        cwd: repoRoot,
        repoRoot,
        env,
        probeFn: () => {
          if (!fs.existsSync(probeOut)) {
            return { ok: false, reason: "rigsim-e2e-probe did not write report JSON" };
          }
          try {
            const r = JSON.parse(fs.readFileSync(probeOut, "utf-8"));
            rigsimDetailRef = r;
            const fit = r.fitSummary || null;
            const fitOk =
              Boolean(fit) &&
              fit.signature === ".FIT" &&
              fit.sessionTotalDistanceMeters >= 1500.0 &&
              fit.maxRecordDistanceMeters >= 1500.0 &&
              fit.recordCount >= 50 &&
              fit.sessionElapsedSeconds >= 50.0 &&
              fit.validGpsRecordCount === 0 &&
              fit.zeroZeroGpsCount === 0 &&
              fit.peripheralSerialCount === 0 &&
              fit.ephemeralInstanceSerialMatched === true;
            const netOk =
              r.networkObserver?.active === true &&
              Number.isInteger(r.networkObserver?.outboundAttempts) &&
              r.networkObserver.outboundAttempts === 0;
            const ok = r.verdict === "PASS" && r.stageCount >= 11 && fitOk && netOk;
            return {
              ok,
              reason: ok
                ? undefined
                : r.error || (!fitOk ? "FIT 1500m/privacy/serial assertion failed" : "Network observer assertion failed"),
              stageCount: r.stageCount,
              probeMethod: r.probeMethod || NODE_API_EGRESS_PROBE_METHOD,
              outboundAttempts:
                r.networkObserver?.active === true && Number.isInteger(r.networkObserver?.outboundAttempts)
                  ? r.networkObserver.outboundAttempts
                  : null,
              blockedAttempts: Array.isArray(r.networkObserver?.blockedAttempts)
                ? scrubHostPathsFromValue(r.networkObserver.blockedAttempts, repoRoot)
                : [],
              fitSummary: fit ? scrubHostPathsFromValue(fit, repoRoot) : null,
              stages: Array.isArray(r.stages) ? scrubHostPathsFromValue(r.stages, repoRoot) : [],
            };
          } catch (err) {
            return { ok: false, reason: `Invalid rigsim-e2e JSON: ${err.message}` };
          }
        },
      });
      rigsimStepRef = step;
      steps.push(step);
    }

    if (target === "all" || target === "mobile-3d") {
      const m3dOut = mkTmp("cyclestop-mobile3d-ci-");
      steps.push(
        runStep({
          id: "desktop-build-mobile-3d",
          cmd: npmCmd,
          args: ["--prefix", path.join("apps", "desktop"), "run", "build:mobile-3d", "--", "--outDir", m3dOut],
          cwd: repoRoot,
          repoRoot,
          env,
          probeFn: () => probeMobile3dOutput(m3dOut),
        })
      );
    }

    if (target === "all" || target === "android") {
      const hasJava = probeCommand("java", ["-version"]).available;
      const hasSdk = Boolean(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT);
      const hasNdk = detectAndroidNdk().meetsR27;
      const hasCargoNdk = probeCommand("cargo", ["ndk", "--version"]).available;
      if (target === "android" || (hasJava && hasSdk && hasNdk && hasCargoNdk)) {
        const androidDir = path.join(repoRoot, "apps", "android");
        const isolatedAndroidHome =
          process.env.ANDROID_USER_HOME || mkTmp("cyclestop-android-user-home-");
        const androidEnv = offlineEnv({
          ANDROID_USER_HOME: isolatedAndroidHome,
          CARGO_INCREMENTAL: process.env.CARGO_INCREMENTAL || "0",
        });
        const cargoTargetDir = androidEnv.CARGO_TARGET_DIR
          ? path.resolve(repoRoot, androidEnv.CARGO_TARGET_DIR)
          : path.join(repoRoot, "native", "target");
        const hostNativeLibDir = path.join(cargoTargetDir, "debug");

        // Step 1: Build arm64-v8a .so + generate fresh CycleKit UniFFI Kotlin bindings + ensure host cdylib for real JVM+JNA test.
        const nativeStarted = Date.now();
        const mobileBuildRes = spawnCrossPlatform(
          process.execPath,
          [path.join("scripts", "build-mobile-native.mjs"), "--locked", "--abi", "arm64-v8a"],
          {
            cwd: repoRoot,
            env: androidEnv,
            encoding: "utf-8",
            maxBuffer: 32 * 1024 * 1024,
          }
        );
        let nativeRawRc = mobileBuildRes.error ? 1 : mobileBuildRes.status === null ? 1 : mobileBuildRes.status;
        let nativeStdout = mobileBuildRes.stdout || "";
        let nativeStderr = mobileBuildRes.error
          ? `${mobileBuildRes.stderr || ""}\n${mobileBuildRes.error.message}`.trim()
          : mobileBuildRes.stderr || "";

        if (nativeRawRc === 0) {
          const hostBuildRes = spawnCrossPlatform(
            "cargo",
            [
              "build",
              "--offline",
              "--locked",
              "--manifest-path",
              path.join("native", "Cargo.toml"),
              "-p",
              crates.mobile,
              "-j",
              "2",
            ],
            {
              cwd: repoRoot,
              env: androidEnv,
              encoding: "utf-8",
              maxBuffer: 32 * 1024 * 1024,
            }
          );
          nativeRawRc = hostBuildRes.error ? 1 : hostBuildRes.status === null ? 1 : hostBuildRes.status;
          nativeStdout = `${nativeStdout}\n${hostBuildRes.stdout || ""}`.trim();
          nativeStderr = `${nativeStderr}\n${
            hostBuildRes.error
              ? `${hostBuildRes.stderr || ""}\n${hostBuildRes.error.message}`.trim()
              : hostBuildRes.stderr || ""
          }`.trim();
        }

        const nativeProbe = probeAndroidNativeArtifacts({
          androidDir,
          hostNativeLibDir,
          mobileCrateName: crates.mobile,
          platform: process.platform,
        });
        const nativeOutcome = evaluateStepOutcome({
          rawExitCode: nativeRawRc,
          spawnError: null,
          probe: nativeProbe,
        });
        const nativeStep = {
          id: "android-build-mobile-native",
          status: nativeOutcome.status,
          exitCode: nativeOutcome.exitCode,
          rawExitCode: nativeRawRc,
          probeFailed: nativeOutcome.probeFailed,
          durationMs: Date.now() - nativeStarted,
          command: [
            "build-mobile-native.mjs",
            "--locked",
            "--abi",
            "arm64-v8a",
            "&&",
            "cargo",
            "build",
            "--offline",
            "--locked",
            "-p",
            crates.mobile,
          ],
          cwd: ".",
          probe: nativeProbe,
          stdoutTail: diagnosticTail(nativeStdout, repoRoot),
          stderrTail: diagnosticTail(nativeStderr, repoRoot),
        };
        steps.push(nativeStep);

        // Step 2: STRICT ORDERING — only run Gradle after UniFFI Kotlin bindings, arm64 .so, and host cdylib exist.
        if (nativeStep.status !== "PASS") {
          steps.push({
            id: "android-gradle-debug-and-tests",
            status: "FAIL",
            exitCode: 1,
            rawExitCode: 1,
            probeFailed: true,
            durationMs: 0,
            command: [path.basename(resolveGradlewCmd(androidDir)), "(blocked-by-native-build)"],
            cwd: "apps/android",
            probe: {
              ok: false,
              reason: `Blocked: android-build-mobile-native failed (${nativeProbe.reason || "native build exited non-zero"})`,
            },
            stdoutTail: "",
            stderrTail: "",
          });
        } else {
          steps.push(
            runStep({
              id: "android-gradle-debug-and-tests",
              cmd: resolveGradlewCmd(androidDir),
              args: buildAndroidCiOfflineGradleArgs({ hostNativeLibDir }),
              cwd: androidDir,
              repoRoot,
              env: androidEnv,
              probeFn: ({ stdout }) => {
                const apkPath = path.join(androidDir, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
                const apkBytes = fs.existsSync(apkPath) ? fs.statSync(apkPath).size : 0;
                const junit = parseJunitXmlDir(
                  path.join(androidDir, "app", "build", "test-results", "testDebugUnitTest"),
                  { requireJnaIntegration: true }
                );
                const apkCheck = verifyAndroidDebugApkIntegrity({
                  pyBin,
                  pyPrefix,
                  repoRoot,
                  androidDir,
                  apkPath,
                });
                const built = stdout.includes("BUILD SUCCESSFUL");
                return androidBuildVerdict({ built, apkBytes, junit, apkCheck });
              },
            })
          );
        }
      } else {
        steps.push({
          id: "android-suite",
          status: "SKIPPED_HOST_UNSUPPORTED",
          exitCode: 0,
          rawExitCode: 0,
          probeFailed: false,
          durationMs: 0,
          probe: {
            ok: false,
            reason: `Android toolchain unavailable on this host (java=${hasJava}, sdk=${hasSdk}, ndkR27=${hasNdk}, cargoNdk=${hasCargoNdk})`,
          },
        });
      }
    }

    if (target === "all" || target === "ipad") {
      if (process.platform === "darwin") {
        const m3dOut = mkTmp("cyclestop-ipad-m3d-");
        steps.push(
          runStep({
            id: "ipad-build-ios-native",
            cmd: process.execPath,
            args: [path.join("scripts", "build-ios-native.mjs"), "--locked"],
            cwd: repoRoot,
            repoRoot,
            env,
            probeFn: () => {
              const fwDir = path.join(repoRoot, "apps", "ios", "Frameworks");
              const xcf = fs.existsSync(fwDir)
                ? fs.readdirSync(fwDir).find((f) => f.endsWith("MobileFFI.xcframework"))
                : null;
              const ok = Boolean(xcf);
              return {
                ok,
                reason: ok ? undefined : "Missing *MobileFFI.xcframework under apps/ios/Frameworks",
                xcframework: xcf || null,
              };
            },
          })
        );
        steps.push(
          runStep({
            id: "ipad-build-mobile-3d",
            cmd: npmCmd,
            args: ["--prefix", path.join("apps", "desktop"), "run", "build:mobile-3d", "--", "--outDir", m3dOut],
            cwd: repoRoot,
            repoRoot,
            env,
            probeFn: () => probeMobile3dOutput(m3dOut),
          })
        );
        const syncEnv = offlineEnv({
          CYCLEKIT_3D_DIST_DIR: m3dOut,
          ...(pyPrefix.length === 0 ? { PYTHON312_BIN: pyBin } : {}),
        });
        steps.push(
          runStep({
            id: "ipad-sync-assets",
            cmd: process.execPath,
            args: [path.join("scripts", "sync-ios-assets.mjs")],
            cwd: repoRoot,
            repoRoot,
            env: syncEnv,
            probeFn: () => {
              const stampPath = path.join(repoRoot, "apps", "ios", "CycleStop", "Resources", ".sync-stamp.json");
              const openIndex = path.join(repoRoot, "apps", "ios", "CycleStop", "Resources", "open-packs", "index.json");
              const ok = fs.existsSync(stampPath) && fs.existsSync(openIndex);
              return {
                ok,
                reason: ok ? undefined : "Missing .sync-stamp.json or open-packs/index.json after sync-ios-assets",
                stampExists: fs.existsSync(stampPath),
                openPacksIndexExists: fs.existsSync(openIndex),
              };
            },
          })
        );
        steps.push(
          runStep({
            id: "ipad-swiftpm-tests",
            cmd: "swift",
            args: ["test", "--jobs", "2"],
            cwd: path.join(repoRoot, "apps", "ios", "Packages", "CycleStopCore"),
            repoRoot,
            env,
            probeFn: ({ stdout, stderr }) => parseXcodeOrSwiftTestCounts(stdout, stderr),
          })
        );
        steps.push(
          runStep({
            id: "ipad-xcodegen",
            cmd: "xcodegen",
            args: ["generate"],
            cwd: path.join(repoRoot, "apps", "ios"),
            repoRoot,
            env,
            probeFn: () => {
              const pbx = path.join(repoRoot, "apps", "ios", "CycleStop.xcodeproj", "project.pbxproj");
              const ok = fs.existsSync(pbx);
              return { ok, reason: ok ? undefined : "CycleStop.xcodeproj/project.pbxproj not generated" };
            },
          })
        );
        steps.push(runIpadIsolatedSimulatorTests({ repoRoot, env, mkTmp }));
      } else if (target === "ipad") {
        steps.push({
          id: "ipad-suite",
          status: "FAIL",
          exitCode: 1,
          rawExitCode: 1,
          probeFailed: false,
          durationMs: 0,
          stderrTail: "iPad target requires macOS",
        });
      } else {
        steps.push({
          id: "ipad-suite",
          status: "SKIPPED_HOST_UNSUPPORTED",
          exitCode: 0,
          rawExitCode: 0,
          probeFailed: false,
          durationMs: 0,
          probe: { ok: false, reason: "iPad target requires macOS host" },
        });
      }
    }
  } finally {
    for (const d of tempWorkDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }

  const summaryVerdict = computeCiOfflineVerdict(steps);
  const offlineEgressProbe = buildOfflineEgressProbe({
    rigsimStep: rigsimStepRef,
    rigsimDetail: rigsimDetailRef,
    sourceTreeDigest: process.env.CYCLESTOP_SOURCE_TREE_DIGEST,
    repoRoot,
  });

  const report = {
    command: "ci-offline",
    target,
    host: { platform: process.platform, arch: process.arch },
    verdict: summaryVerdict.verdict,
    totalSteps: summaryVerdict.totalSteps,
    passedSteps: summaryVerdict.passedSteps,
    failedSteps: summaryVerdict.failedSteps,
    skippedSteps: summaryVerdict.skippedSteps,
    offlineEgressProbe,
    steps,
  };

  if (reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
    fs.writeFileSync(path.resolve(reportPath), JSON.stringify(report, null, 2) + "\n", "utf-8");
  }
  for (const s of steps) {
    logStep(s, repoRoot);
  }
  console.log(
    `verdict=${summaryVerdict.verdict} passed=${summaryVerdict.passedSteps} failed=${summaryVerdict.failedSteps} skipped=${summaryVerdict.skippedSteps}`
  );
  return summaryVerdict.exitCode;
}

// ---------------------------------------------------------------------------
// 6. demo --target desktop|android-emulator|ipad-simulator
// ---------------------------------------------------------------------------

function cmdDemo(repoRoot, { target, dryRun }) {
  const npmCmd = resolveNpmCmd();
  const plans = {
    desktop: [
      {
        desc: "Build native N-API addon (offline, rigsim-capable)",
        cmd: process.execPath,
        args: [path.join("scripts", "build-native.mjs"), "--locked", "--no-default-features"],
      },
      {
        desc: "Launch CycleStop Desktop in demo + offline + rigsim mode",
        cmd: npmCmd,
        args: ["--prefix", path.join("apps", "desktop"), "run", "dev"],
      },
    ],
    "android-emulator": [
      {
        desc: "Build Android Rust UniFFI library (x86_64 emulator ABI)",
        cmd: process.execPath,
        args: [path.join("scripts", "build-mobile-native.mjs"), "--locked", "--abi", "x86_64"],
      },
      {
        desc: "Assemble anonymous debug APK (demo + offline + rigsim)",
        cmd: resolveGradlewCmd(path.join(repoRoot, "apps", "android")),
        args: [":app:assembleDebug", "-PcycleStopPackMode=demo", "--max-workers=2"],
        cwd: path.join(repoRoot, "apps", "android"),
      },
    ],
    "ipad-simulator": [
      {
        desc: "Build CycleKitMobileFFI.xcframework & Swift bindings",
        cmd: process.execPath,
        args: [path.join("scripts", "build-ios-native.mjs"), "--locked"],
      },
      {
        desc: "Sync open demo packs & mobile-3d bundle",
        cmd: process.execPath,
        args: [path.join("scripts", "sync-ios-assets.mjs")],
      },
      {
        desc: "Generate unsigned Xcode project for iPad Simulator",
        cmd: "xcodegen",
        args: ["generate"],
        cwd: path.join(repoRoot, "apps", "ios"),
      },
    ],
  };

  const plan = plans[target];
  if (!plan) {
    console.error(
      "Usage: node tools/dev.mjs demo --target desktop|android-emulator|ipad-simulator [--dry-run]"
    );
    return 1;
  }
  if (target === "ipad-simulator" && process.platform !== "darwin" && !dryRun) {
    console.error("ipad-simulator requires a macOS host with Xcode");
    return 1;
  }

  const demoEnv = offlineEnv({ CYCLESTOP_RUNTIME_ADAPTER: "rigsim" });
  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          command: "demo",
          target,
          mode: "demo+offline+rigsim",
          dryRun: true,
          steps: plan.map((s) => ({ desc: s.desc, command: [path.basename(s.cmd), ...s.args] })),
        },
        null,
        2
      )
    );
    return 0;
  }

  for (const step of plan) {
    console.log(`==> ${step.desc}`);
    const res = spawnCrossPlatform(step.cmd, step.args, {
      cwd: step.cwd || repoRoot,
      env: demoEnv,
      stdio: "inherit",
    });
    if (res.status !== 0) {
      return res.status === null ? 1 : res.status;
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------
// CLI dispatcher
// ---------------------------------------------------------------------------

function printUsage() {
  console.log(`CycleStop Zero-Secret Developer Entrypoint (tools/dev.mjs)

Commands:
  node tools/dev.mjs doctor [--json] [--root <dir>]
  node tools/dev.mjs matrix [--json]
  node tools/dev.mjs fetch-deps --target all|rust|desktop|android|ipad [--json] [--root <dir>]
  node tools/dev.mjs supply-chain-verify [--json] [--root <dir>]
  node tools/dev.mjs ci-offline --target all|audit|packctl|packs|rust|rigsim|desktop|rigsim-e2e|mobile-3d|android|ipad [--report <path>] [--root <dir>]
  node tools/dev.mjs demo --target desktop|android-emulator|ipad-simulator [--dry-run] [--root <dir>]
`);
}

function parseCli(argv) {
  const cmd = argv[0] || "";
  const opts = {
    cmd,
    target: "all",
    json: false,
    dryRun: false,
    help: cmd === "--help" || cmd === "-h",
    reportPath: null,
    root: null,
    addonPath: null,
  };
  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--target" && argv[i + 1]) opts.target = argv[++i];
    else if (a === "--report" && argv[i + 1]) opts.reportPath = argv[++i];
    else if (a === "--root" && argv[i + 1]) opts.root = argv[++i];
    else if (a === "--addon" && argv[i + 1]) opts.addonPath = argv[++i];
    else if (a === "--json") opts.json = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--help" || a === "-h") opts.help = true;
  }
  return opts;
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help || !opts.cmd) {
    printUsage();
    process.exit(opts.help ? 0 : 1);
  }
  const repoRoot = resolveRepoRoot(opts.root);
  let code = 1;
  switch (opts.cmd) {
    case "doctor":
      code = cmdDoctor(repoRoot, opts);
      break;
    case "matrix":
      code = cmdMatrix(opts);
      break;
    case "fetch-deps":
      code = await cmdFetchDeps(repoRoot, opts);
      break;
    case "supply-chain-verify":
      code = cmdSupplyChainVerify(repoRoot, opts);
      break;
    case "ci-offline":
      code = cmdCiOffline(repoRoot, opts);
      break;
    case "demo":
      code = cmdDemo(repoRoot, opts);
      break;
    default:
      console.error(`Unknown command: ${opts.cmd}`);
      printUsage();
      code = 1;
      break;
  }
  process.exit(code);
}

if (import.meta.main ?? (process.argv[1] && fs.existsSync(process.argv[1]) &&
    fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename))) {
  await main();
}

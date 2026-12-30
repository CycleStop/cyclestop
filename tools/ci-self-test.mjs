#!/usr/bin/env node
/**
 * Neutral public unit tests for .github/workflows/public-ci.yml, tools/public-audit.mjs,
 * tools/dev.mjs, and tools/rigsim-e2e-probe.mjs.
 * Pure Node.js 22 built-in node:test (zero external dependencies, zero private wordlists).
 */

import { resolveTargetSpec } from "../scripts/build-native.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ANDROID_AAPT2_VERSION,
  ANDROID_FORBIDDEN_FETCH_DEPS_TASKS,
  ANDROID_REQUIRED_PREFETCH_CONFIGS,
  androidBuildVerdict,
  buildAndroidCiOfflineGradleArgs,
  buildAndroidFetchDepsArgs,
  buildCrossPlatformSpawn,
  buildGradleOfflinePrefetchInitScript,
  buildOfflineEgressProbe,
  CANONICAL_CI_MATRIX,
  computeCiOfflineVerdict,
  evaluateStepOutcome,
  diagnosticTail,
  inspectIpadBundle,
  parseJunitXmlDir,
  parseXcodeOrSwiftTestCounts,
  probeAndroidFetchDepsOutput,
  probeAndroidNativeArtifacts,
  probeMobile3dOutput,
  quoteWinCmdArg,
  resolveAapt2Classifier,
  selectBestIosSimulatorSpec,
} from "./dev.mjs";
import { auditDemoPacks, auditSupplyChain, auditTextHygiene, auditWorkflowText } from "./public-audit.mjs";
import {
  installObservableNetworkGuard,
  parseFitBinaryForPrivacyAndTelemetry,
} from "./rigsim-e2e-probe.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test("community settings only admit reviewed declarations at their original path", () => {
  const policy = JSON.parse(fs.readFileSync(path.join(__dirname, "community-pins.json"), "utf8"));
  assert.equal(Object.keys(policy).length, 6);
  for (const [source, hashes] of Object.entries(policy)) {
    const original = fs.readFileSync(path.resolve(__dirname, "..", source), "utf8");
    assert.deepEqual(auditTextHygiene(source, original), []);
    const isWire = source.includes("WorkoutWire.");
    assert.equal(hashes.length, isWire ? 1 : 5);
    const misplaced = auditTextHygiene("components/unrelated.txt", original);
    assert.ok(misplaced.length >= hashes.length, source);
    assert.ok(auditTextHygiene(source, original + "\n" + original).length > 0);
    assert.ok(auditTextHygiene(source, original.replaceAll(" = ", " =  "))
      .some(f => f.ruleId === "COMMUNITY_DECLARATION_DRIFT"));
  }
});

function locateWorkflowFile() {
  const publicPath = path.resolve(__dirname, "..", ".github", "workflows", "public-ci.yml");
  if (fs.existsSync(publicPath)) return publicPath;
  const templatePath = path.join(__dirname, "public-ci.yml");
  if (fs.existsSync(templatePath)) return templatePath;
  throw new Error("Unable to locate public-ci.yml");
}

function locateDevScript() {
  const sibling = path.join(__dirname, "dev.mjs");
  if (fs.existsSync(sibling)) return sibling;
  return path.resolve(__dirname, "dev.mjs");
}

function buildSyntheticFitBuffer({
  lat = 0x7fffffff,
  lon = 0x7fffffff,
  power = 210,
  hr = 140,
  cadence = 88,
  distanceCm = 152000,
  sessionElapsedMs = 240000,
  fileIdSerial = 12345678,
  creatorSerial = 12345678,
  peripheralSerial = 0,
}) {
  // FileId (global 0) with field 3 (serial_number, uint32z, 4B)
  const defFileId = Buffer.from([0x40, 0x00, 0x00, 0, 0, 1, 3, 4, 0x8c]);
  const dataFileId = Buffer.alloc(5);
  dataFileId.writeUInt8(0x00, 0);
  dataFileId.writeUInt32LE(fileIdSerial, 1);

  // DeviceInfo (global 23) with field 0 (device_index, 1B) + field 3 (serial_number, 4B)
  const defDev = Buffer.from([0x41, 0x00, 0x00, 23, 0, 2, 0, 1, 0x02, 3, 4, 0x8c]);
  const dataDevCreator = Buffer.alloc(6);
  dataDevCreator.writeUInt8(0x01, 0);
  dataDevCreator.writeUInt8(0, 1);
  dataDevCreator.writeUInt32LE(creatorSerial, 2);

  const dataDevPeriph = Buffer.alloc(6);
  dataDevPeriph.writeUInt8(0x01, 0);
  dataDevPeriph.writeUInt8(1, 1);
  dataDevPeriph.writeUInt32LE(peripheralSerial, 2);

  // Record (global 20)
  const defRec = Buffer.from([
    0x42, 0x00, 0x00, 20, 0, 6,
    0, 4, 0x85, // position_lat
    1, 4, 0x85, // position_long
    3, 1, 0x02, // heart_rate
    4, 1, 0x02, // cadence
    5, 4, 0x86, // distance
    7, 2, 0x84, // power
  ]);
  const dataRec = Buffer.alloc(1 + 4 + 4 + 1 + 1 + 4 + 2);
  let off = 0;
  dataRec.writeUInt8(0x02, off); off += 1;
  dataRec.writeInt32LE(lat, off); off += 4;
  dataRec.writeInt32LE(lon, off); off += 4;
  dataRec.writeUInt8(hr, off); off += 1;
  dataRec.writeUInt8(cadence, off); off += 1;
  dataRec.writeUInt32LE(distanceCm, off); off += 4;
  dataRec.writeUInt16LE(power, off); off += 2;

  // Session (global 18): field 7 (total_elapsed_time, ms) + field 9 (total_distance, cm)
  const defSess = Buffer.from([0x43, 0x00, 0x00, 18, 0, 2, 7, 4, 0x86, 9, 4, 0x86]);
  const dataSess = Buffer.alloc(9);
  dataSess.writeUInt8(0x03, 0);
  dataSess.writeUInt32LE(sessionElapsedMs, 1);
  dataSess.writeUInt32LE(distanceCm, 5);

  const payload = Buffer.concat([defFileId, dataFileId, defDev, dataDevCreator, dataDevPeriph, defRec, dataRec, defSess, dataSess]);
  const header = Buffer.alloc(14);
  header.writeUInt8(14, 0);
  header.writeUInt8(0x20, 1);
  header.writeUInt16LE(2100, 2);
  header.writeUInt32LE(payload.length, 4);
  header.write(".FIT", 8, "ascii");
  header.writeUInt16LE(0, 12);
  const crc = Buffer.alloc(2);
  return Buffer.concat([header, payload, crc]);
}

test("pack audit leaves a clean Python source tree untouched", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pack-audit-readonly-"));
  try {
    const mod = path.join(root, "tools", "packctl", "src", "packctl");
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, "__init__.py"), "");
    fs.writeFileSync(path.join(mod, "__main__.py"), "import sys\nassert sys.dont_write_bytecode\n");
    for (const pack of ["scene/short-climb", "scene/hairpins", "rider/basic", "skin/slate", "hud/minimal"]) {
      fs.mkdirSync(path.join(root, "content", "demo", pack), { recursive: true });
    }
    const before = fs.readdirSync(root, { recursive: true }).sort();
    assert.deepEqual(auditDemoPacks(root), []);
    assert.deepEqual(fs.readdirSync(root, { recursive: true }).sort(), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("public-ci.yml passes all workflow security & hosted-runner gates", () => {
  const wfPath = locateWorkflowFile();
  const text = fs.readFileSync(wfPath, "utf-8");
  const findings = auditWorkflowText(".github/workflows/public-ci.yml", text);
  assert.deepEqual(findings, [], `Expected 0 findings in public-ci.yml, got: ${JSON.stringify(findings)}`);
  assert.match(text, /ubuntu-24\.04/);
  assert.match(text, /windows-2022/);
  assert.match(text, /macos-15/);
  assert.match(text, /rigsim-e2e/);
  assert.match(text, /libdbus-1-dev/);
  assert.match(text, /rust-toolchain\.toml/);
});

test("workflow auditor rejects unpinned action, write permission, non-hosted runner, secrets, and pull_request_target", () => {
  const badWorkflow = [
    "name: Bad CI",
    "on:",
    "  pull_request_target:",
    "permissions:",
    "  contents: write",
    "jobs:",
    "  bad:",
    "    runs-on: custom-private-box",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - run: echo ${{ secrets.DEMO_TOKEN }}",
  ].join("\n");

  const findings = auditWorkflowText(".github/workflows/public-ci.yml", badWorkflow);
  const rules = new Set(findings.map((f) => f.ruleId));
  assert.ok(rules.has("CI_PRIVILEGED_TRIGGER_FORBIDDEN"));
  assert.ok(rules.has("CI_SECRETS_FORBIDDEN"));
  assert.ok(rules.has("CI_WRITE_PERMISSION_FORBIDDEN"));
  assert.ok(rules.has("CI_UNAPPROVED_RUNNER"));
  assert.ok(rules.has("CI_UNPINNED_ACTION_SHA"));
  assert.ok(rules.has("CI_MISSING_CONTENTS_READ"));
  assert.ok(rules.has("CI_CHECKOUT_PERSIST_CREDENTIALS"));
});

test("text hygiene auditor catches synthetic private key header, synthetic token, and personal home paths", () => {
  const syntheticKeyHeader = `${"-----"}BEGIN RSA PRIVATE KEY${"-----"}`;
  const syntheticToken = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2"}`;
  const syntheticHome = `${"/" + "Users"}/alice/project/secret.txt`;
  const sample = [syntheticKeyHeader, `TOKEN=${syntheticToken}`, `PATH=${syntheticHome}`].join("\n");

  const findings = auditTextHygiene("synthetic-sample.txt", sample);
  const rules = new Set(findings.map((f) => f.ruleId));
  assert.ok(rules.has("SECRET_PRIVATE_KEY"));
  assert.ok(rules.has("SECRET_TOKEN_PATTERN"));
  assert.ok(rules.has("PII_LOCAL_HOME_PATH"));
});

test("supply-chain auditor rejects empty SBOM, placeholder notices, and bundled font binaries", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cyclestop-supply-test-"));
  try {
    fs.writeFileSync(path.join(tmp, "LICENSE"), "not apache 2.0\n");
    fs.writeFileSync(path.join(tmp, "NOTICE"), "CycleStop\n");
    fs.writeFileSync(path.join(tmp, "THIRD_PARTY_NOTICES.generated.txt"), "PRE_STAGED_AWAITING_FINAL_REFRESH\n");
    fs.writeFileSync(
      path.join(tmp, "sbom-public.cdx.json"),
      JSON.stringify({ bomFormat: "CycloneDX", specVersion: "1.5", components: [] })
    );
    fs.mkdirSync(path.join(tmp, "assets"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "assets", "sample.ttf"), Buffer.from([0, 1, 0, 0]));

    const findings = auditSupplyChain(tmp);
    const rules = new Set(findings.map((f) => f.ruleId));
    assert.ok(rules.has("SUPPLY_LICENSE_MISMATCH"));
    assert.ok(rules.has("SUPPLY_PLACEHOLDER_NOT_REFRESHED"));
    assert.ok(rules.has("SUPPLY_SBOM_EMPTY_COMPONENTS"));
    assert.ok(rules.has("SUPPLY_BUNDLED_FONT_FORBIDDEN"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mobile-3d probe requires real index.html + non-empty JS asset and evaluateStepOutcome fails closed on probe=false", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cyclestop-m3d-probe-"));
  try {
    // Only legacy mobile-3d.html without index.html MUST fail
    fs.writeFileSync(path.join(tmp, "mobile-3d.html"), "<html></html>");
    const bad1 = probeMobile3dOutput(tmp);
    assert.equal(bad1.ok, false);
    const outcome1 = evaluateStepOutcome({ rawExitCode: 0, spawnError: null, probe: bad1 });
    assert.equal(outcome1.status, "FAIL");
    assert.equal(outcome1.exitCode, 1);
    assert.equal(outcome1.probeFailed, true);

    // index.html present but no JS asset MUST fail
    fs.writeFileSync(path.join(tmp, "index.html"), "<!doctype html><div id='app'></div>");
    const bad2 = probeMobile3dOutput(tmp);
    assert.equal(bad2.ok, false);

    // Real index.html + non-empty assets/*.js MUST pass
    fs.mkdirSync(path.join(tmp, "assets"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "assets", "index-abc123.js"), "console.log('ok');\n");
    const good = probeMobile3dOutput(tmp);
    assert.equal(good.ok, true);
    assert.equal(good.indexHtmlExists, true);
    assert.equal(good.jsAssetCount, 1);
    const outcomeGood = evaluateStepOutcome({ rawExitCode: 0, spawnError: null, probe: good });
    assert.equal(outcomeGood.status, "PASS");
    assert.equal(outcomeGood.exitCode, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Windows .cmd/.bat cross-platform spawn wraps batch files safely via cmd.exe without shell injection", () => {
  const npmWin = buildCrossPlatformSpawn("npm.cmd", ["--prefix", "apps\\my desktop", "run", "build"], "win32");
  assert.equal(npmWin.command, "cmd.exe");
  assert.deepEqual(npmWin.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(npmWin.options.shell, false);
  assert.equal(npmWin.options.windowsVerbatimArguments, true);
  assert.match(npmWin.args[3], /"apps\\my desktop"/);

  const gradlewWin = buildCrossPlatformSpawn("C:\\work dir\\gradlew.bat", ["--offline", ":app:assembleDebug"], "win32");
  assert.equal(gradlewWin.command, "cmd.exe");
  assert.match(gradlewWin.args[3], /"C:\\work dir\\gradlew\.bat"/);

  const cargoWin = buildCrossPlatformSpawn("cargo", ["test", "--offline"], "win32");
  assert.equal(cargoWin.command, "cargo");
  assert.equal(cargoWin.options.shell, false);

  const npmUnix = buildCrossPlatformSpawn("npm", ["run", "build"], "linux");
  assert.equal(npmUnix.command, "npm");
  assert.equal(npmUnix.options.shell, false);

  assert.throws(() => quoteWinCmdArg("bad\narg"), /Control character forbidden/);
});

test("CLI entrypoints run through a linked parent directory and propagate failures", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cli-link-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const linked = path.join(root, "tools");
  fs.symlinkSync(__dirname, linked, process.platform === "win32" ? "junction" : "dir");
  for (const name of ["dev.mjs", "public-audit.mjs", "rigsim-e2e-probe.mjs"]) {
    const run = spawnSync(process.execPath, [path.join(linked, name), "--help"], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes(name), name + " silently skipped");
  }
  const bad = spawnSync(process.execPath, [path.join(linked, "dev.mjs"), "invalid-command"]);
  assert.equal(bad.status, 1);
});

test("Passing JUnit cannot override a missing APK, failed bundle check or failed Gradle build", () => {
  const input = { built: true, apkBytes: 4096, junit: { ok: true }, apkCheck: { ok: true } };
  assert.equal(androidBuildVerdict(input).ok, true);
  for (const issue of [{ built: false }, { apkBytes: 0 }, { apkCheck: { ok: false } }, { junit: { ok: false } }]) {
    assert.equal(androidBuildVerdict({ ...input, ...issue }).ok, false);
  }
});

test("Swift counts use the final suite total and reject empty, failed or warning runs", () => {
  const results = "Executed 5 tests, with 0 failures (0 unexpected)\n".repeat(3);
  assert.equal(parseXcodeOrSwiftTestCounts(results).executed, 5);
  const swift = "Executed 0 tests, with 0 failures\nTest run with 30 tests in 4 suites passed";
  assert.equal(parseXcodeOrSwiftTestCounts(swift).executed, 30);
  const xcode16 = "Executed 0 tests, with 0 failures\n✔ Test run with 33 tests passed after 0.075 seconds.";
  assert.equal(parseXcodeOrSwiftTestCounts(xcode16).executed, 33);
  assert.equal(parseXcodeOrSwiftTestCounts(xcode16, "Test.swift:12:9: warning: optional value").ok, false);
  assert.equal(parseXcodeOrSwiftTestCounts("Test run with 2 tests failed").ok, false);
  assert.equal(parseXcodeOrSwiftTestCounts("").ok, false);
  assert.equal(parseXcodeOrSwiftTestCounts("Executed 1 test, with 1 failure").ok, false);
  assert.equal(parseXcodeOrSwiftTestCounts(results, "Example.swift:10:7: warning: unused value").ok, false);
});

test("Release iPad app requires matching licenses and system fonts only", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bundle-check-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "CycleStop.app");
  const dir = path.join(app, "licenses");
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.generated.txt"]) {
    fs.writeFileSync(path.join(root, name), name);
    fs.writeFileSync(path.join(dir, name), name);
  }
  const result = inspectIpadBundle(root, app);
  assert.equal(result.ok, true);
  assert.equal(Object.keys(result.licenses).length, 3);
  const font = path.join(dir, "sample.WOFF2");
  fs.writeFileSync(font, "sample");
  assert.equal(inspectIpadBundle(root, app).ok, false);
  fs.unlinkSync(font);
  fs.writeFileSync(path.join(dir, "NOTICE"), "different");
  assert.equal(inspectIpadBundle(root, app).ok, false);
  fs.unlinkSync(path.join(dir, "NOTICE"));
  assert.equal(inspectIpadBundle(root, app).ok, false);
});

test("dynamic iOS simulator selector picks latest available iOS runtime & compatible iPad device, and fails closed when unavailable", () => {
  const runtimes = {
    runtimes: [
      {
        name: "iOS 17.5",
        identifier: "com.apple.CoreSimulator.SimRuntime.iOS-17-5",
        version: "17.5",
        isAvailable: true,
      },
      {
        name: "iOS 18.2",
        identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-2",
        version: "18.2",
        isAvailable: true,
        supportedDeviceTypes: [
          { identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB" },
          { identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-mini-6th-generation" },
        ],
      },
      {
        name: "iOS 19.0",
        identifier: "com.apple.CoreSimulator.SimRuntime.iOS-19-0",
        version: "19.0",
        isAvailable: false,
      },
    ],
  };
  const deviceTypes = {
    devicetypes: [
      { name: "iPhone 16 Pro", identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro" },
      { name: "iPad mini (6th generation)", identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-mini-6th-generation" },
      { name: "iPad Pro 13-inch (M4)", identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB" },
    ],
  };

  const picked = selectBestIosSimulatorSpec(runtimes, deviceTypes);
  assert.equal(picked.ok, true);
  assert.equal(picked.runtimeId, "com.apple.CoreSimulator.SimRuntime.iOS-18-2");
  assert.equal(picked.deviceTypeId, "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M4-8GB");

  const empty = selectBestIosSimulatorSpec({ runtimes: [] }, deviceTypes);
  assert.equal(empty.ok, false);
});

test("ci-offline verdict engine rejects 0 steps, any failed step, or any skipped platform under --target all", () => {
  const empty = computeCiOfflineVerdict([]);
  assert.equal(empty.verdict, "FAIL");
  assert.equal(empty.exitCode, 1);

  const partialSkipped = computeCiOfflineVerdict([
    { id: "rust-core-default", status: "PASS", exitCode: 0 },
    { id: "android-suite", status: "SKIPPED_HOST_UNSUPPORTED", exitCode: 0 },
  ]);
  assert.equal(partialSkipped.verdict, "INCOMPLETE_MATRIX");
  assert.equal(partialSkipped.exitCode, 1);
  assert.equal(partialSkipped.skippedSteps, 1);

  const failedStep = computeCiOfflineVerdict([
    { id: "desktop-build-mobile-3d", status: "FAIL", exitCode: 1 },
  ]);
  assert.equal(failedStep.verdict, "FAIL");
  assert.equal(failedStep.exitCode, 1);

  const allPassed = computeCiOfflineVerdict([
    { id: "desktop-build-mobile-3d", status: "PASS", exitCode: 0 },
  ]);
  assert.equal(allPassed.verdict, "PASS");
  assert.equal(allPassed.exitCode, 0);
});

test("observable 0-outbound-network guard actively intercepts and counts non-loopback requests", async () => {
  const guard = installObservableNetworkGuard();
  try {
    assert.throws(
      () => http.request("http://example.invalid/forbidden"),
      /OFFLINE_OUTBOUND_NETWORK_BLOCKED/
    );
    await assert.rejects(
      () => globalThis.fetch("https://example.invalid/ping"),
      /OFFLINE_OUTBOUND_NETWORK_BLOCKED/
    );
    const snap = guard.getSnapshot();
    assert.equal(snap.active, true);
    assert.equal(snap.outboundAttempts, 2);
    assert.equal(snap.blockedAttempts[0].api, "http.request");
    assert.equal(snap.blockedAttempts[1].api, "fetch");
  } finally {
    guard.uninstall();
  }
});

test("FIT binary privacy parser verifies 1500m distance, elapsed time, serial hygiene, and catches (0, 0) & peripheral serial leaks", () => {
  const cleanFit = buildSyntheticFitBuffer({ lat: 0x7fffffff, lon: 0x7fffffff, power: 215, hr: 142, distanceCm: 152500, sessionElapsedMs: 241000 });
  const cleanStats = parseFitBinaryForPrivacyAndTelemetry(cleanFit);
  assert.equal(cleanStats.signature, ".FIT");
  assert.equal(cleanStats.recordCount, 1);
  assert.equal(cleanStats.validGpsRecordCount, 0);
  assert.equal(cleanStats.zeroZeroGpsCount, 0);
  assert.equal(cleanStats.maxRecordDistanceMeters, 1525);
  assert.equal(cleanStats.sessionTotalDistanceMeters, 1525);
  assert.equal(cleanStats.sessionElapsedSeconds, 241);
  assert.equal(cleanStats.ephemeralInstanceSerialMatched, true);
  assert.equal(cleanStats.peripheralSerialCount, 0);

  // Zero-degree (0, 0) MUST be flagged as a valid GPS leak, NOT ignored!
  const zeroGpsFit = buildSyntheticFitBuffer({ lat: 0, lon: 0, peripheralSerial: 98765 });
  const zeroStats = parseFitBinaryForPrivacyAndTelemetry(zeroGpsFit);
  assert.equal(zeroStats.validGpsRecordCount, 1);
  assert.equal(zeroStats.zeroZeroGpsCount, 2);
  assert.equal(zeroStats.peripheralSerialCount, 1);
});

test("buildOfflineEgressProbe derives verdict strictly from observation, passes through canonicalTreeDigest, and never fabricates 0", () => {
  // Unrun probe -> null (never fabricated)
  assert.equal(
    buildOfflineEgressProbe({ rigsimStep: null, rigsimDetail: null, sourceTreeDigest: "sha256:abc" }),
    null
  );

  // Failed/missing observer -> FAIL and externalEgressAttempts: null (NEVER 0!)
  const missingObs = buildOfflineEgressProbe({
    rigsimStep: { status: "FAIL", exitCode: 1, probe: { reason: "crashed" } },
    rigsimDetail: null,
    sourceTreeDigest: "sha256:abc",
  });
  assert.equal(missingObs.verdict, "FAIL");
  assert.equal(missingObs.externalEgressAttempts, null);
  assert.equal(missingObs.canonicalTreeDigest, "sha256:abc");

  // Observed egress > 0 -> FAIL with exact attempt count
  const leaked = buildOfflineEgressProbe({
    rigsimStep: { status: "FAIL", exitCode: 1 },
    rigsimDetail: {
      verdict: "FAIL",
      networkObserver: { active: true, outboundAttempts: 2, blockedAttempts: [{ api: "fetch", target: "example.invalid" }] },
    },
    sourceTreeDigest: "sha256:abc",
  });
  assert.equal(leaked.verdict, "FAIL");
  assert.equal(leaked.externalEgressAttempts, 2);

  // Clean passing probe with exact digest passthrough and persisted FIT + stage evidence
  const clean = buildOfflineEgressProbe({
    rigsimStep: { status: "PASS", exitCode: 0 },
    rigsimDetail: {
      verdict: "PASS",
      networkObserver: { active: true, outboundAttempts: 0, blockedAttempts: [] },
      fitSummary: { sessionTotalDistanceMeters: 1786.7, validGpsRecordCount: 0 },
      stages: [{ id: "observable-zero-outbound-network", ok: true }],
    },
    sourceTreeDigest: "sha256:deadbeef",
  });
  assert.equal(clean.verdict, "PASS");
  assert.equal(clean.externalEgressAttempts, 0);
  assert.equal(clean.probeMethod, "node-runtime-api-hooks(net,tls,http,https,dns,dgram,fetch)");
  assert.equal(clean.canonicalTreeDigest, "sha256:deadbeef");
  assert.equal(clean.fitSummary.sessionTotalDistanceMeters, 1786.7);
  assert.equal(clean.stages.length, 1);

  // Unset env digest -> canonicalTreeDigest: null (never fabricated!)
  const noDigest = buildOfflineEgressProbe({
    rigsimStep: { status: "PASS", exitCode: 0 },
    rigsimDetail: { verdict: "PASS", networkObserver: { active: true, outboundAttempts: 0, blockedAttempts: [] } },
    sourceTreeDigest: undefined,
  });
  assert.equal(noDigest.canonicalTreeDigest, null);
});

test("CANONICAL_CI_MATRIX keeps exact 34 required step IDs aligned with cold-build orchestrator", () => {
  const allStepIds = CANONICAL_CI_MATRIX.targets.flatMap((t) => t.steps.map((s) => s.id));
  assert.equal(allStepIds.length, 34);
  assert.equal(new Set(allStepIds).size, 34);
  assert.ok(allStepIds.includes("rigsim-e2e-fit-and-network-probe"));
  assert.ok(allStepIds.includes("rust-rigsim-workspace"));
});

test("dev.mjs doctor, matrix, unknown target rejection, and demo --dry-run work cleanly", () => {
  const devScript = locateDevScript();
  const repoRoot = fs.existsSync(path.resolve(__dirname, "..", "native", "Cargo.toml"))
    ? path.resolve(__dirname, "..")
    : path.resolve(__dirname, "..", "..", "..", "..");

  const docRes = spawnSync(process.execPath, [devScript, "doctor", "--json", "--root", repoRoot], {
    encoding: "utf-8",
  });
  assert.equal(docRes.status, 0, docRes.stderr);
  const doc = JSON.parse(docRes.stdout);
  assert.equal(doc.readiness.core, true);

  const matrixRes = spawnSync(process.execPath, [devScript, "matrix", "--json"], {
    encoding: "utf-8",
  });
  assert.equal(matrixRes.status, 0, matrixRes.stderr);
  const matrix = JSON.parse(matrixRes.stdout);
  assert.equal(matrix.schemaVersion, CANONICAL_CI_MATRIX.schemaVersion);
  const targetNames = matrix.targets.map((t) => t.target);
  assert.ok(targetNames.includes("rigsim-e2e"));
  assert.ok(targetNames.includes("mobile-3d"));
  assert.ok(targetNames.includes("android"));
  assert.ok(targetNames.includes("ipad"));

  // Unknown target MUST fail closed with exit 1
  const badTargetRes = spawnSync(
    process.execPath,
    [devScript, "ci-offline", "--target", "nonexistent-target", "--root", repoRoot],
    { encoding: "utf-8" }
  );
  assert.equal(badTargetRes.status, 1);

  for (const target of ["desktop", "android-emulator", "ipad-simulator"]) {
    const res = spawnSync(
      process.execPath,
      [devScript, "demo", "--target", target, "--dry-run", "--root", repoRoot],
      { encoding: "utf-8" }
    );
    assert.equal(res.status, 0, `${target}: ${res.stderr}`);
    const plan = JSON.parse(res.stdout);
    assert.equal(plan.target, target);
    assert.equal(plan.mode, "demo+offline+rigsim");
    assert.ok(Array.isArray(plan.steps) && plan.steps.length >= 2);
  }
});

test("Android fetch-deps prefetch script is strict (zero lenient/swallowed errors), resolves AAPT2 8.7.3-12006047, and never compiles or triggers preBuild", () => {
  assert.equal(ANDROID_AAPT2_VERSION, "8.7.3-12006047");
  assert.equal(resolveAapt2Classifier("darwin"), "osx");
  assert.equal(resolveAapt2Classifier("linux"), "linux");
  assert.equal(resolveAapt2Classifier("win32"), "windows");

  for (const [plat, expectedCls] of [
    ["darwin", "osx"],
    ["linux", "linux"],
    ["win32", "windows"],
  ]) {
    const script = buildGradleOfflinePrefetchInitScript(plat);
    assert.doesNotMatch(script, /lenient\s*=\s*true/, "Must NOT use lenient=true to swallow missing artifacts");
    assert.doesNotMatch(script, /catch\s*\(\s*Exception\s+ignored/, "Must NOT swallow resolution exceptions");
    assert.ok(script.includes(`com.android.tools.build:aapt2:8.7.3-12006047:${expectedCls}`));
    for (const cfg of ANDROID_REQUIRED_PREFETCH_CONFIGS) {
      assert.ok(script.includes(`"${cfg}"`), `Missing required prefetch config ${cfg}`);
    }
  }

  const fetchArgs = buildAndroidFetchDepsArgs("/tmp/prefetch-offline.gradle");
  assert.ok(fetchArgs.includes("resolveAllOfflineDependencies"));
  assert.ok(fetchArgs.includes("--no-daemon"));
  for (const forbidden of ANDROID_FORBIDDEN_FETCH_DEPS_TASKS) {
    assert.ok(!fetchArgs.includes(forbidden), `fetch-deps args must NEVER include ${forbidden}`);
  }

  // Positive prefetch probe
  const goodProbe = probeAndroidFetchDepsOutput(
    "> Task :app:resolveAllOfflineDependencies\nPREFETCH_OK: project=:app buildscriptFiles=12 configs=13 artifacts=180 aapt2=aapt2-8.7.3-12006047-osx.jar\nBUILD SUCCESSFUL in 4s\n"
  );
  assert.equal(goodProbe.ok, true);

  // Negative prefetch probes: triggering preBuild or compileDebugKotlin MUST fail closed
  const badPreBuild = probeAndroidFetchDepsOutput(
    "> Task :app:preBuild\n> Task :app:resolveAllOfflineDependencies\nPREFETCH_OK: project=:app\nBUILD SUCCESSFUL in 4s\n"
  );
  assert.equal(badPreBuild.ok, false);
  assert.ok(badPreBuild.forbiddenExecuted.includes(":app:preBuild"));

  const badCompile = probeAndroidFetchDepsOutput(
    "> Task :app:compileDebugKotlin\nPREFETCH_OK: project=:app\nBUILD SUCCESSFUL in 4s\n"
  );
  assert.equal(badCompile.ok, false);
  assert.ok(badCompile.forbiddenExecuted.includes(":app:compileDebugKotlin"));

  const missingMarker = probeAndroidFetchDepsOutput("BUILD SUCCESSFUL in 1s\n");
  assert.equal(missingMarker.ok, false);
});

test("Android ci-offline enforces native-before-Gradle ordering, passes -PcycleStopHostNativeLibDir, and rejects skipped or missing JVM+JNA tests", () => {
  const gradleArgs = buildAndroidCiOfflineGradleArgs({ hostNativeLibDir: "/tmp/host-native/debug" });
  assert.ok(gradleArgs.includes("--offline"));
  assert.ok(gradleArgs.includes(":app:testDebugUnitTest"));
  assert.ok(gradleArgs.includes(":app:mergeDebugAssets"));
  assert.ok(gradleArgs.includes(":app:assembleDebug"));
  assert.ok(gradleArgs.includes("-PcycleStopPackMode=demo"));
  assert.ok(gradleArgs.includes("-PcycleStopHostNativeLibDir=/tmp/host-native/debug"));

  // Native artifact ordering probe: missing UniFFI Kotlin binding or host cdylib MUST fail closed
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cyclestop-android-order-"));
  try {
    const androidDir = path.join(tmp, "apps", "android");
    const jniDir = path.join(androidDir, "app", "src", "main", "jniLibs", "arm64-v8a");
    const uniffiDir = path.join(androidDir, "app", "src", "main", "java", "cn", "cyclestop", "cyclekit", "mobile", "uniffi");
    const hostDir = path.join(tmp, "target", "debug");
    fs.mkdirSync(jniDir, { recursive: true });
    fs.mkdirSync(uniffiDir, { recursive: true });
    fs.mkdirSync(hostDir, { recursive: true });

    // Only .so exists (missing binding + host cdylib) -> FAIL
    fs.writeFileSync(path.join(jniDir, "libcyclekit_mobile.so"), Buffer.from("elf"));
    const missingBinding = probeAndroidNativeArtifacts({ androidDir, hostNativeLibDir: hostDir, platform: "darwin" });
    assert.equal(missingBinding.ok, false);
    assert.match(missingBinding.reason, /UniFFI Kotlin binding/);

    // Add binding, still missing host cdylib -> FAIL
    fs.writeFileSync(path.join(uniffiDir, "cyclekit_mobile.kt"), "package cn.cyclestop.cyclekit.mobile.uniffi\n");
    const missingHost = probeAndroidNativeArtifacts({ androidDir, hostNativeLibDir: hostDir, platform: "darwin" });
    assert.equal(missingHost.ok, false);
    assert.match(missingHost.reason, /libcyclekit_mobile\.dylib/);

    // Add host cdylib -> PASS
    fs.writeFileSync(path.join(hostDir, "libcyclekit_mobile.dylib"), Buffer.from("macho"));
    const completeNative = probeAndroidNativeArtifacts({ androidDir, hostNativeLibDir: hostDir, platform: "darwin" });
    assert.equal(completeNative.ok, true);
    assert.equal(completeNative.soFile, "libcyclekit_mobile.so");
    assert.equal(completeNative.bindingFile, "cyclekit_mobile.kt");
    assert.equal(completeNative.hostLibFile, "libcyclekit_mobile.dylib");

    // JUnit XML parser negative tests: skipped == 1 MUST NEVER PASS; missing JNA XML MUST FAIL
    const junitDir = path.join(tmp, "junit");
    fs.mkdirSync(junitDir, { recursive: true });
    fs.writeFileSync(
      path.join(junitDir, "TEST-cn.cyclestop.cyclekit.cloud.RigSimAndNoCloudContractTest.xml"),
      '<testsuite name="RigSimAndNoCloudContractTest" tests="6" skipped="0" failures="0" errors="0"/>\n'
    );
    const missingJna = parseJunitXmlDir(junitDir, { requireJnaIntegration: true });
    assert.equal(missingJna.ok, false);
    assert.equal(missingJna.jnaIntegrationOk, false);

    // Skipped JNA test -> FAIL CLOSED (never treat skipped as PASS)
    fs.writeFileSync(
      path.join(junitDir, "TEST-cn.cyclestop.cyclekit.cloud.RigSimNativeJnaIntegrationTest.xml"),
      '<testsuite name="RigSimNativeJnaIntegrationTest" tests="1" skipped="1" failures="0" errors="0"/>\n'
    );
    const skippedJna = parseJunitXmlDir(junitDir, { requireJnaIntegration: true });
    assert.equal(skippedJna.ok, false);
    assert.equal(skippedJna.skipped, 1);
    assert.equal(skippedJna.jnaIntegrationOk, false);

    // Executed JNA test with 0 skipped, 0 failures -> PASS
    fs.writeFileSync(
      path.join(junitDir, "TEST-cn.cyclestop.cyclekit.cloud.RigSimNativeJnaIntegrationTest.xml"),
      '<testsuite name="RigSimNativeJnaIntegrationTest" tests="1" skipped="0" failures="0" errors="0"/>\n'
    );
    const executedJna = parseJunitXmlDir(junitDir, { requireJnaIntegration: true });
    assert.equal(executedJna.ok, true);
    assert.equal(executedJna.totalTests, 7);
    assert.equal(executedJna.skipped, 0);
    assert.equal(executedJna.jnaIntegrationTests, 1);
    assert.equal(executedJna.jnaIntegrationOk, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Desktop probes use the builder's ABI-specific filenames", () => {
  for (const [platform, abi] of [["linux", "-gnu"], ["win32", "-msvc"], ["darwin", ""]]) {
    for (const arch of ["x64", "arm64"]) {
      assert.equal(resolveTargetSpec(null, platform, arch).artifactName,
        "cyclekit_napi." + platform + "-" + arch + abi + ".node");
    }
  }
});

test("diagnostics keep early failures and bound and sanitize the tail", () => {
  const report = diagnosticTail(["example.swift:9: error: missing symbol", ...Array(50).fill("noise"),
    "Authorization: Bearer placeholder", "https://example.invalid/?private=value", "::warning::test",
    path.join(os.homedir(), "example"), "token=placeholder", "x".repeat(900)].join("\n"), __dirname);
  assert.match(report, /missing symbol/);
  assert.ok(!report.includes(os.homedir()));
  assert.doesNotMatch(report, /placeholder|private=value|::warning|x{100}/);
  assert.ok(report.split("\n").length <= 32);
});

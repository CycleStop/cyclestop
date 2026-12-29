#!/usr/bin/env node
/**
 * CycleStop Public Repository Hygiene, Terminology, Supply-Chain, Workflow & 5-Pack Audit.
 *
 * Pure Node.js 22+ standard library (zero third-party dependencies, zero private tools).
 * Uses readable security rules plus a one-way SHA-256 terminology fingerprint table
 * (never embedding private plaintext names, emails, or IDs in public source).
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const CANONICAL_APACHE_2_0_SHA256 =
  "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

export const ALLOWED_HOSTED_RUNNERS = new Set([
  "ubuntu-24.04",
  "windows-2022",
  "macos-15",
]);

export const FORBIDDEN_BINARY_EXTENSIONS = new Set([
  ".exe", ".dll", ".dylib", ".so", ".node", ".a", ".lib", ".o", ".obj",
  ".class", ".jar", ".war", ".apk", ".aab", ".ipa", ".dmg", ".pkg",
  ".msi", ".msix", ".appx", ".ttf", ".otf", ".woff", ".woff2", ".eot",
  ".fit", ".gpx", ".tcx", ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".mp3", ".wav", ".hdr", ".exr", ".icns", ".ico", ".jks", ".keystore",
  ".p12", ".pfx", ".mobileprovision", ".cer", ".crt", ".der", ".pem",
  ".key", ".sqlite", ".db",
]);

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "out",
  "dist",
  "build",
  ".gradle",
  "__pycache__",
  ".venv",
  "DerivedData",
]);

// Third-party lockfiles & generated notice/SBOM files where upstream dependency names
// or author emails may collide with short acronyms; private IDs/secrets/paths/emails
// and Chinese marketing terms are still strictly checked on these files.
const LOCK_AND_NOTICE_FILES = new Set([
  "THIRD_PARTY_NOTICES.generated.txt",
  "sbom-public.cdx.json",
  "native/Cargo.lock",
  "tools/rigsim/Cargo.lock",
  "apps/desktop/package-lock.json",
]);

const ALLOWED_EXACT_EMAILS = new Set(["support@cyclestop.cn"]);
const ALLOWED_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "example.invalid",
  "users.noreply.github.com",
]);

// Readable generic credential / private-key / local-home-path patterns (zero private literals).
const PRIVATE_KEY_RE = new RegExp("-{5}BEGIN [A-Z0-9 ]*PRIVATE KEY-{5}");
const CLOUD_TOKEN_RE =
  /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/;
const PERSONAL_HOME_PATH_RE =
  /(?:\/(?:Users|home)\/[^/\s"'`<>]+\/|[A-Za-z]:\\Users\\[^\\\s"'`<>]+\\)/;
const WRITE_PERM_RE =
  /\b(?:contents|actions|packages|id-token|deployments|security-events|issues|pull-requests)\s*:\s*write\b/;
const ACTION_SHA_PIN_RE = /@[0-9a-f]{40}$/;
const UNLICENSED_RE = /(?:license\s*=\s*"UNLICENSED"|"license"\s*:\s*"UNLICENSED")/i;
const PLACEHOLDER_SUPPLY_MARKER = "PRE_STAGED_AWAITING_FINAL_REFRESH";

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const ALPHA_RUN_RE = /[A-Za-z]+/g;
const ALNUM_TOKEN_RE = /[A-Za-z0-9]+/g;
const COMPOUND_ID_RE = /[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)+/g;
const SLASH_SCOPE_RE = /@?[A-Za-z0-9-]+\//g;
const SLASH_PAIR_RE = /[A-Za-z0-9-]+\/[A-Za-z0-9-]+/g;
const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;
const MIXED_LATIN_CJK_RE = /[A-Za-z]+\s*[\u4e00-\u9fff]+/g;

// ---------------------------------------------------------------------------
// One-way SHA-256 Terminology & Private-Identifier Fingerprint Table
// Format: sha256("<kind>:<normalized-token>") -> { ruleId, skipLock, guidance }
// No plaintext private names, emails, world IDs, or reversible encodings exist here.
// ---------------------------------------------------------------------------

const EN_SUB_CI_LENGTHS = [5, 4];
const EN_SUB_CI_FINGERPRINTS = new Map([
  [
    "sha256:5f5093066555624f5235609eecf39764fe761f63b60cce8c961c14f42618a464",
    {
      ruleId: "REDLINE_INTERNAL_CODENAME",
      skipLock: true,
      guidance: "Use 'CycleStop' for brand text or 'cyclekit' for technical identifiers.",
    },
  ],
  [
    "sha256:f45c67aa02324fa61018d7fdaad7c9ed3eac4e219fcc2612b29d41a4846e6d68",
    {
      ruleId: "REDLINE_ASSISTANT_PERSONA",
      skipLock: true,
      guidance: "Remove private assistant persona codename from public source/docs.",
    },
  ],
]);

const EN_TOK_CS_FINGERPRINTS = new Map([
  [
    "sha256:6066e7107d023bffcf8885432da9bc45a9f24ee2b4b464843295d956f9d97f9b",
    {
      ruleId: "REDLINE_METRIC_ACRONYM",
      skipLock: true,
      guidance: "Use '训练负荷' (training load) instead of deprecated load acronym.",
    },
  ],
  [
    "sha256:db933b9a453c30156ff45b2f05e4e1eb7c28c026fadbada9dfd15068d08b7648",
    {
      ruleId: "REDLINE_METRIC_ACRONYM",
      skipLock: true,
      guidance: "Use 'trainingLoad' / '训练负荷' instead of deprecated load acronym.",
    },
  ],
  [
    "sha256:280c87ce4d15ee7bdd604cb2d4f91b72eae0f904e930ce363b7927624ebbc770",
    {
      ruleId: "REDLINE_METRIC_ACRONYM",
      skipLock: true,
      guidance: "Use 'TrainingLoad' / '训练负荷' instead of deprecated load acronym.",
    },
  ],
  [
    "sha256:a665028b970fd526c6ab2e86f75038e1a9ba59946070af6d793a87e99b82788f",
    {
      ruleId: "REDLINE_METRIC_ACRONYM",
      skipLock: true,
      guidance: "Use '标准功率 (SP)' / '训练负荷' instead of deprecated metric acronym.",
    },
  ],
  [
    "sha256:02fb2cf4d79150aa72a534f1d7ecc194a129191c98b4f8a7f6288aa058e1260a",
    {
      ruleId: "REDLINE_METRIC_ACRONYM",
      skipLock: true,
      guidance: "Use '标准功率 (SP)' instead of deprecated power acronym.",
    },
  ],
  [
    "sha256:5f78f0c9f4d191788aa33617e22c5a5e4e7ae942f98c3fda1354a9b692b784d6",
    {
      ruleId: "REDLINE_STATUS_ACRONYM",
      skipLock: true,
      guidance: "Use neutral fitness/fatigue/form terms instead of deprecated status acronym.",
    },
  ],
  [
    "sha256:d27d528f77a965f4a1bff48f655dc1c19f1234697448bd361203783398714f21",
    {
      ruleId: "REDLINE_STATUS_ACRONYM",
      skipLock: true,
      guidance: "Use neutral fitness/fatigue/form terms instead of deprecated status acronym.",
    },
  ],
  [
    "sha256:afa794e3622dbe2a009b65d1d3b3d493d28b52d89a038ff0ce124dab8f1c7f24",
    {
      ruleId: "REDLINE_STATUS_ACRONYM",
      skipLock: true,
      guidance: "Use neutral fitness/fatigue/form terms instead of deprecated status acronym.",
    },
  ],
]);

const EN_TOK_CI_FINGERPRINTS = new Map([
  [
    "sha256:a69a873c5f5ed1ff9ef58f6104922ccc392a05e2eba7ecb6d944d8be1f5d6f16",
    {
      ruleId: "REDLINE_INTERNAL_PROJECT_CODE",
      skipLock: true,
      guidance: "Remove internal project codename from public source/docs.",
    },
  ],
  [
    "sha256:0909f507b065ce7408ae86f32f92e6af5a6dfef97bf7753ad5a1e6befe5c176d",
    {
      ruleId: "PRIVATE_PLATFORM_ACCOUNT_ID",
      skipLock: false,
      guidance: "Remove private signing team identifier from public tree.",
    },
  ],
  [
    "sha256:d14d4917c0341d22e135535eb6d98662784f14a55e92a9c7a5fe7312b9e4c362",
    {
      ruleId: "PRIVATE_PLATFORM_ACCOUNT_ID",
      skipLock: false,
      guidance: "Remove private store identifier from public tree.",
    },
  ],
]);

const ID_CI_FINGERPRINTS = new Map([
  // Proprietary world identifiers (11 official worlds)
  [
    "sha256:5e910fd529952aa9b2d5c275705cf350cc1e436f4213dd55765960f4ed8157ad",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:ff88acc94d76e1be07d32edf012b64679babda5930e281897ba30e5631b8df83",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:49dc32b825fd6ccd374f0a5567ce9d637591962a2b0304cc272b0efefb65c296",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:b228a9cd2a7869cd61867f8b8693e0b5fd1240196ca2e730c027ac512d8924d3",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:2bfcebd5ff3741e009581d831ecb42fc5a6ccb9c636eda9a3b3c7f889aab198e",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:084bba2ad1bf66a1f406eeeb94d7705d8434217a81675b742e98b625109fc319",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:591d14c6f02fdfa9d687ae2991d6dc27f548f38971dd30fb66d907c2004e239c",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:fb2b0fa8e4a9a42a18a827ba7bf72835be21238e2abee8b4ac50ee35b158ecef",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:27b5df19458c356fc59e1c383474817f4332b93aa1668a422320a383df55e285",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:9e9143e155b8916f43519165fe776259a64e68a3ca820721529de6d6381ce90e",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  [
    "sha256:3a270466e11f1f8a1959382c877c790a04d5623a005606348e79ee09c46cde35",
    {
      ruleId: "PRIVATE_PROPRIETARY_WORLD_ID",
      skipLock: false,
      guidance: "Use open synthetic demo segment IDs (e.g. csp-synth-short-climb) instead of proprietary world IDs.",
    },
  ],
  // Private application / OAuth / runner / workflow / webfont / scratch identifiers
  [
    "sha256:5ac3803745e62d955a0cff3aac7aa689b2ba799523c56db41bdcaae5716c3d46",
    {
      ruleId: "PRIVATE_APP_IDENTIFIER",
      skipLock: false,
      guidance: "Use public package/bundle identifier 'cn.cyclestop.cyclekit'.",
    },
  ],
  [
    "sha256:6731960553028a3387adec1a9da850024918e47d58dc882e2c4a52938e639ef0",
    {
      ruleId: "PRIVATE_APP_IDENTIFIER",
      skipLock: false,
      guidance: "Use public package/bundle identifier 'cn.cyclestop.cyclekit'.",
    },
  ],
  [
    "sha256:27dca457bb9d4a5d12ba885fe34c0cfb95f1b487a839c37b2d6e7fba6bb4d385",
    {
      ruleId: "PRIVATE_APP_IDENTIFIER",
      skipLock: false,
      guidance: "Use public package/bundle identifier 'cn.cyclestop.cyclekit'.",
    },
  ],
  [
    "sha256:90ce83da6441e1e6474587b05edc584dcae948d39718e6162624236624a5c18d",
    {
      ruleId: "PRIVATE_APP_IDENTIFIER",
      skipLock: false,
      guidance: "Use public CycleStop/CycleKit identifier instead of private client ID.",
    },
  ],
  [
    "sha256:52a759ab49242c7a670ae39276e2167624c031194914e1a6758fc2966f5fcb88",
    {
      ruleId: "PRIVATE_APP_IDENTIFIER",
      skipLock: false,
      guidance: "Use public CycleStop/CycleKit identifier instead of private client ID.",
    },
  ],
  [
    "sha256:0f323c86f4326c3b56c1304599509091bb1540360d90c5aacf97117a07fa7382",
    {
      ruleId: "PRIVATE_RUNNER_REFERENCE",
      skipLock: false,
      guidance: "Use only fixed GitHub-hosted runners (ubuntu-24.04, windows-2022, macos-15).",
    },
  ],
  [
    "sha256:53610707b54816ad7907c3c4f85d2b5526f412621142bb8c44971fc0aae2f241",
    {
      ruleId: "PRIVATE_RUNNER_REFERENCE",
      skipLock: false,
      guidance: "Use only fixed GitHub-hosted runners (ubuntu-24.04, windows-2022, macos-15).",
    },
  ],
  [
    "sha256:505382d20f4a1efd08ba0214351a4447eb77d7b858522ddf6e5ba401d2c167e5",
    {
      ruleId: "PRIVATE_LEGACY_WORKFLOW",
      skipLock: false,
      guidance: "Reference only '.github/workflows/public-ci.yml' in public tree.",
    },
  ],
  [
    "sha256:7771f1b3f7d774dc23e27858548a44e42f66e90f4ec963531da8d9491f4caae3",
    {
      ruleId: "PRIVATE_LEGACY_WORKFLOW",
      skipLock: false,
      guidance: "Reference only '.github/workflows/public-ci.yml' in public tree.",
    },
  ],
  [
    "sha256:b61ad4e45baa6e9834ce38ba4e48a2863efb711a04f6fe9895ff20d3a351a5dd",
    {
      ruleId: "PRIVATE_LEGACY_WORKFLOW",
      skipLock: false,
      guidance: "Reference only '.github/workflows/public-ci.yml' in public tree.",
    },
  ],
  [
    "sha256:300ebf5b00ab99b51c7f479319203cd25821ea21b63919c8eb90134294e755f1",
    {
      ruleId: "PRIVATE_LEGACY_WORKFLOW",
      skipLock: false,
      guidance: "Reference only '.github/workflows/public-ci.yml' in public tree.",
    },
  ],
  [
    "sha256:198d844b0ee646a890912aeda37a5808b6adb9b24850258079f0ad47e7729e84",
    {
      ruleId: "PRIVATE_LEGACY_WORKFLOW",
      skipLock: false,
      guidance: "Reference only '.github/workflows/public-ci.yml' in public tree.",
    },
  ],
  [
    "sha256:80d95d4257aee86bc9e87141f72cea4bd50360eec382fda6c30416a3eedccd18",
    {
      ruleId: "PRIVATE_WEBFONT_DEPENDENCY",
      skipLock: false,
      guidance: "Public builds use system fonts only; remove bundled webfont package dependencies.",
    },
  ],
  [
    "sha256:b01c98fc247166958094e854e3aa47b33dd73e2a8db70a0a5725a7a1ad77681a",
    {
      ruleId: "PII_LOCAL_PRIVATE_PATH",
      skipLock: false,
      guidance: "Never reference local-private workspace paths in public files.",
    },
  ],
  [
    "sha256:c37f6e455491a89a46565d3dfda6af5d9c0293cab782f91f556024b7ab27889b",
    {
      ruleId: "PII_LOCAL_PRIVATE_PATH",
      skipLock: false,
      guidance: "Never reference private control-plane repository names in public files.",
    },
  ],
  [
    "sha256:4e420fbc1c6cd70e2c0900a1c060262b7c292cab246bb589a0846475a1e5477c",
    {
      ruleId: "PII_LOCAL_PRIVATE_PATH",
      skipLock: false,
      guidance: "Never reference local scratch paths in public files.",
    },
  ],
]);

const EMAIL_CI_FINGERPRINTS = new Map([
  [
    "sha256:cdd5bf56099c6757d2f5cb246ce54271a8e248bdd02be61237d26be756b1de8c",
    {
      ruleId: "REDLINE_DEPRECATED_SUPPORT_EMAIL",
      skipLock: false,
      guidance: "Use official public support email 'support@cyclestop.cn'.",
    },
  ],
]);

const ZH_CI_LENGTHS = [6, 5, 2];
const ZH_CI_FINGERPRINTS = new Map([
  [
    "sha256:82cde7082b77e66684d14fbb5e908eb3204d536491fcc47a1081ac593ff670ff",
    {
      ruleId: "REDLINE_ZH_POWER_TERM",
      skipLock: false,
      guidance: "Use '标准功率 (SP)' instead of deprecated Chinese power term.",
    },
  ],
  [
    "sha256:ff63f477109cebbe0221a36dee3f1fa5832bd5acdd51311d7b1967402b9dcee2",
    {
      ruleId: "REDLINE_ZH_SCENE_TERM",
      skipLock: false,
      guidance: "Use neutral open scene / synthetic 3D scene wording instead of deprecated marketing term.",
    },
  ],
  [
    "sha256:8fcdc270282e648aa73dc6075ac763de67a49c313a508413f6c80ffb1c850b25",
    {
      ruleId: "REDLINE_ZH_ASSISTANT_TERM",
      skipLock: false,
      guidance: "Remove deprecated assistant title from public UI/docs.",
    },
  ],
]);

// Memoization caches keep full-repo SHA-256 terminology scans well under 1 second.
const hashCache = new Map();
const alphaRunSubCache = new Map();
const cjkRunCache = new Map();

function tokenDigest(kind, value) {
  const key = `${kind}:${value}`;
  let cached = hashCache.get(key);
  if (cached === undefined) {
    cached = `sha256:${createHash("sha256").update(key, "utf-8").digest("hex")}`;
    hashCache.set(key, cached);
  }
  return cached;
}

function splitCamelSubTokens(token) {
  // Split fooBarBaz -> ["foo", "Bar", "Baz"], camelWord -> ["camel", "Word"], HTTPServer -> ["HTTP", "Server"].
  const parts = token.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
  return parts.length > 1 ? parts : [token];
}

function lookupAlphaRunSubHits(lowerAlpha) {
  let cached = alphaRunSubCache.get(lowerAlpha);
  if (cached !== undefined) return cached;
  const hits = [];
  if (lowerAlpha.length >= 4 && lowerAlpha.length <= 64) {
    for (const winLen of EN_SUB_CI_LENGTHS) {
      if (lowerAlpha.length < winLen) continue;
      for (let i = 0; i <= lowerAlpha.length - winLen; i += 1) {
        const sub = lowerAlpha.slice(i, i + winLen);
        const match = EN_SUB_CI_FINGERPRINTS.get(tokenDigest("en_sub_ci", sub));
        if (match && !hits.includes(match)) {
          hits.push(match);
        }
      }
    }
  }
  alphaRunSubCache.set(lowerAlpha, hits);
  return hits;
}

function lookupZhRunHits(normalizedStr) {
  let cached = cjkRunCache.get(normalizedStr);
  if (cached !== undefined) return cached;
  const hits = [];
  for (const winLen of ZH_CI_LENGTHS) {
    if (normalizedStr.length < winLen) continue;
    for (let i = 0; i <= normalizedStr.length - winLen; i += 1) {
      const sub = normalizedStr.slice(i, i + winLen);
      const match = ZH_CI_FINGERPRINTS.get(tokenDigest("zh_ci", sub));
      if (match && !hits.includes(match)) {
        hits.push(match);
      }
    }
  }
  cjkRunCache.set(normalizedStr, hits);
  return hits;
}

const PURE_DIGITS_RE = /^\d+$/;
const PURE_VERSION_RE = /^\d+(?:\.\d+)+$/;

function scanTerminologyInString(relPath, lineNo, text, { isLockOrNotice = false, checkEmails = true } = {}) {
  const findings = [];
  const emittedRules = new Set();
  const pushHit = (ruleId, detail) => {
    if (emittedRules.has(ruleId)) return;
    emittedRules.add(ruleId);
    findings.push({ ruleId, path: relPath, line: lineNo, detail });
  };

  // 1. Pure ASCII alphabetic runs (catches case-insensitive codenames including concatenated forms)
  if (!isLockOrNotice) {
    for (const m of text.matchAll(ALPHA_RUN_RE)) {
      const raw = m[0];
      if (raw.length < 4 || raw.length > 48) continue;
      const hits = lookupAlphaRunSubHits(raw.toLowerCase());
      for (const h of hits) {
        pushHit(h.ruleId, h.guidance);
      }
    }
  }

  // 2. Alphanumeric tokens + camelCase sub-tokens (catches case-sensitive acronyms & exact IDs)
  for (const m of text.matchAll(ALNUM_TOKEN_RE)) {
    const tok = m[0];
    if (tok.length < 2 || tok.length > 48 || PURE_DIGITS_RE.test(tok)) continue;
    if (tok.length <= 24) {
      const ciHit = EN_TOK_CI_FINGERPRINTS.get(tokenDigest("en_tok_ci", tok.toLowerCase()));
      if (ciHit && (!isLockOrNotice || !ciHit.skipLock)) {
        pushHit(ciHit.ruleId, ciHit.guidance);
      }
    }
    if (!isLockOrNotice) {
      if (tok.length <= 16) {
        const csDirect = EN_TOK_CS_FINGERPRINTS.get(tokenDigest("en_tok_cs", tok));
        if (csDirect) {
          pushHit(csDirect.ruleId, csDirect.guidance);
        }
      }
      const subParts = splitCamelSubTokens(tok);
      if (subParts.length > 1) {
        for (const sub of subParts) {
          if (sub.length < 2 || sub.length > 24 || PURE_DIGITS_RE.test(sub)) continue;
          if (sub.length <= 16) {
            const csSub = EN_TOK_CS_FINGERPRINTS.get(tokenDigest("en_tok_cs", sub));
            if (csSub) {
              pushHit(csSub.ruleId, csSub.guidance);
            }
          }
          const ciSub = EN_TOK_CI_FINGERPRINTS.get(tokenDigest("en_tok_ci", sub.toLowerCase()));
          if (ciSub) {
            pushHit(ciSub.ruleId, ciSub.guidance);
          }
        }
      }
    }
  }

  // 3. Compound identifiers (proprietary world IDs, private bundle/runner/workflow/webfont/workspace IDs)
  for (const re of [COMPOUND_ID_RE, SLASH_SCOPE_RE, SLASH_PAIR_RE]) {
    for (const m of text.matchAll(re)) {
      const tok = m[0];
      if (tok.length < 5 || tok.length > 48 || PURE_VERSION_RE.test(tok)) continue;
      const hit = ID_CI_FINGERPRINTS.get(tokenDigest("id_ci", tok.toLowerCase()));
      if (hit && (!isLockOrNotice || !hit.skipLock)) {
        pushHit(hit.ruleId, hit.guidance);
      }
    }
  }

  // 4. Emails (forbidden legacy support email everywhere; unapproved personal email outside lock/notice/LICENSE)
  if (checkEmails) {
    for (const m of text.matchAll(EMAIL_RE)) {
      const fullEmail = m[0].toLowerCase();
      const domain = m[1].toLowerCase();
      const emailHit = EMAIL_CI_FINGERPRINTS.get(tokenDigest("email_ci", fullEmail));
      if (emailHit) {
        pushHit(emailHit.ruleId, emailHit.guidance);
        continue;
      }
      if (!isLockOrNotice && relPath !== "LICENSE") {
        if (
          ALLOWED_EXACT_EMAILS.has(fullEmail) ||
          ALLOWED_EMAIL_DOMAINS.has(domain) ||
          domain.endsWith(".example") ||
          domain.endsWith(".invalid")
        ) {
          continue;
        }
        pushHit(
          "PII_PERSONAL_EMAIL",
          `Unapproved email domain '${domain}'; use 'support@cyclestop.cn' or RFC 2606 example domains.`
        );
      }
    }
  }

  // 5. Chinese & mixed Latin+CJK redline phrases
  for (const m of text.matchAll(CJK_RUN_RE)) {
    const hits = lookupZhRunHits(m[0]);
    for (const h of hits) {
      pushHit(h.ruleId, h.guidance);
    }
  }
  for (const m of text.matchAll(MIXED_LATIN_CJK_RE)) {
    const normalized = m[0].replace(/\s+/g, "").toLowerCase();
    const hits = lookupZhRunHits(normalized);
    for (const h of hits) {
      pushHit(h.ruleId, h.guidance);
    }
  }

  return findings;
}

export function auditFilePath(relPath) {
  const normalized = String(relPath || "").replace(/\\/g, "/");
  if (!normalized) return [];
  return scanTerminologyInString(normalized, 0, normalized, {
    isLockOrNotice: false,
    checkEmails: false,
  });
}

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function walkFiles(rootDir, relBase = "") {
  const results = [];
  const absDir = relBase ? path.join(rootDir, relBase) : rootDir;
  if (!fs.existsSync(absDir)) return results;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = path.join(rootDir, rel);
    if (entry.isSymbolicLink()) {
      results.push({ rel, full, isSymlink: true });
    } else if (entry.isDirectory()) {
      results.push(...walkFiles(rootDir, rel));
    } else if (entry.isFile()) {
      results.push({ rel, full, isSymlink: false });
    }
  }
  return results;
}

export function auditWorkflowText(relPath, text) {
  const findings = [];
  if (relPath !== ".github/workflows/public-ci.yml") {
    findings.push({
      ruleId: "CI_UNAPPROVED_WORKFLOW_FILE",
      path: relPath,
      line: 1,
      detail: "Only .github/workflows/public-ci.yml is allowed in public workflows",
    });
  }
  if (/\bpull_request_target\b/.test(text)) {
    findings.push({
      ruleId: "CI_PRIVILEGED_TRIGGER_FORBIDDEN",
      path: relPath,
      line: 1,
      detail: "pull_request_target trigger is forbidden in public CI",
    });
  }
  if (/\bsecrets\./.test(text)) {
    findings.push({
      ruleId: "CI_SECRETS_FORBIDDEN",
      path: relPath,
      line: 1,
      detail: "Public CI must not reference repository or environment secrets",
    });
  }

  let hasContentsRead = false;
  let hasCheckout = false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const stripped = lines[i].trim();
    if (!stripped || stripped.startsWith("#")) continue;

    if (WRITE_PERM_RE.test(stripped)) {
      findings.push({
        ruleId: "CI_WRITE_PERMISSION_FORBIDDEN",
        path: relPath,
        line: lineNo,
        detail: "Write permissions are forbidden in public CI",
      });
    }
    if (/\bcontents\s*:\s*read\b/.test(stripped)) {
      hasContentsRead = true;
    }

    const runnerMatch = stripped.match(/^runs-on\s*:\s*(.+)$/);
    if (runnerMatch) {
      const val = runnerMatch[1].trim().replace(/^["']|["']$/g, "");
      if (!ALLOWED_HOSTED_RUNNERS.has(val)) {
        findings.push({
          ruleId: "CI_UNAPPROVED_RUNNER",
          path: relPath,
          line: lineNo,
          detail: `Runner '${val}' is not in fixed GitHub-hosted allowlist (${[...ALLOWED_HOSTED_RUNNERS].join(", ")})`,
        });
      }
    }

    const usesMatch = stripped.match(/^-?\s*uses\s*:\s*([^\s#]+)/);
    if (usesMatch) {
      const ref = usesMatch[1].trim().replace(/^["']|["']$/g, "");
      if (ref.startsWith("actions/checkout@")) hasCheckout = true;
      if (!ref.startsWith("./") && !ACTION_SHA_PIN_RE.test(ref)) {
        findings.push({
          ruleId: "CI_UNPINNED_ACTION_SHA",
          path: relPath,
          line: lineNo,
          detail: `Action '${ref}' must be pinned to a full 40-hex commit SHA`,
        });
      }
    }
  }

  if (!hasContentsRead) {
    findings.push({
      ruleId: "CI_MISSING_CONTENTS_READ",
      path: relPath,
      line: 1,
      detail: "Workflow must explicitly declare permissions: contents: read",
    });
  }
  if (hasCheckout && !/persist-credentials\s*:\s*false/.test(text)) {
    findings.push({
      ruleId: "CI_CHECKOUT_PERSIST_CREDENTIALS",
      path: relPath,
      line: 1,
      detail: "actions/checkout must explicitly disable persist-credentials",
    });
  }
  return findings;
}

// Each digest pins one complete declaration in one source file. A relocated,
// repeated, extended or changed declaration is subject to normal policy.
const declarationPins = JSON.parse(fs.readFileSync(path.join(__dirname, "community-pins.json"), "utf8"));

export function auditTextHygiene(relPath, text, { isLockOrNotice = null, checkPath = true } = {}) {
  const normalizedPath = String(relPath || "").replace(/\\/g, "/");
  const lockFlag = isLockOrNotice !== null ? Boolean(isLockOrNotice) : LOCK_AND_NOTICE_FILES.has(normalizedPath);
  const findings = [];

  if (checkPath) {
    findings.push(...auditFilePath(normalizedPath));
  }

  const expected = new Set(Object.hasOwn(declarationPins, normalizedPath) ? declarationPins[normalizedPath] : []);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i];
    if (expected.size && expected.delete("sha256:" + createHash("sha256").update(line.trim()).digest("hex"))) continue;
    const check = normalizedPath === "README.md"
      ? line.replace(/\[官方签名版\]\(https:\/\/cyclestop\.cloud\/download\)/, "")
      : line;
    if (/cyclestop\.cloud|cyclestop-community-[a-z0-9_-]+/i.test(check)) {
      findings.push({ruleId: "COMMUNITY_LITERAL_OUTSIDE_DECLARATION", path: normalizedPath,
        line: lineNo, detail: "Endpoint or client ID outside its reviewed declaration"});
    }
    if (PRIVATE_KEY_RE.test(line)) {
      findings.push({
        ruleId: "SECRET_PRIVATE_KEY",
        path: normalizedPath,
        line: lineNo,
        detail: "Private key material detected",
      });
    }
    if (CLOUD_TOKEN_RE.test(line)) {
      findings.push({
        ruleId: "SECRET_TOKEN_PATTERN",
        path: normalizedPath,
        line: lineNo,
        detail: "High-confidence credential token pattern detected",
      });
    }
    if (PERSONAL_HOME_PATH_RE.test(line)) {
      findings.push({
        ruleId: "PII_LOCAL_HOME_PATH",
        path: normalizedPath,
        line: lineNo,
        detail: "Local personal filesystem path detected",
      });
    }
    findings.push(
      ...scanTerminologyInString(normalizedPath, lineNo, line, {
        isLockOrNotice: lockFlag,
        checkEmails: true,
      })
    );
  }
  if (expected.size) findings.push({ruleId: "COMMUNITY_DECLARATION_DRIFT", path: normalizedPath,
    line: 0, detail: "Missing or changed community contract declaration"});
  return findings;
}

export function auditSupplyChain(rootDir) {
  const findings = [];

  const licensePath = path.join(rootDir, "LICENSE");
  if (!fs.existsSync(licensePath)) {
    findings.push({ ruleId: "SUPPLY_LICENSE_MISSING", path: "LICENSE", line: 0, detail: "Root LICENSE missing" });
  } else {
    const actualSha = sha256File(licensePath);
    if (actualSha !== CANONICAL_APACHE_2_0_SHA256) {
      findings.push({
        ruleId: "SUPPLY_LICENSE_MISMATCH",
        path: "LICENSE",
        line: 0,
        detail: `LICENSE SHA-256 mismatch (expected canonical Apache-2.0 ${CANONICAL_APACHE_2_0_SHA256})`,
      });
    }
  }

  for (const reqFile of ["NOTICE", "THIRD_PARTY_NOTICES.generated.txt"]) {
    const full = path.join(rootDir, reqFile);
    if (!fs.existsSync(full)) {
      findings.push({ ruleId: "SUPPLY_FILE_MISSING", path: reqFile, line: 0, detail: `Required file missing: ${reqFile}` });
      continue;
    }
    const content = fs.readFileSync(full, "utf-8");
    if (!content.trim()) {
      findings.push({ ruleId: "SUPPLY_FILE_EMPTY", path: reqFile, line: 0, detail: `File is empty: ${reqFile}` });
    }
    if (content.includes(PLACEHOLDER_SUPPLY_MARKER)) {
      findings.push({
        ruleId: "SUPPLY_PLACEHOLDER_NOT_REFRESHED",
        path: reqFile,
        line: 1,
        detail: "Unrefreshed supply-chain placeholder detected",
      });
    }
  }

  const sbomPath = path.join(rootDir, "sbom-public.cdx.json");
  if (!fs.existsSync(sbomPath)) {
    findings.push({
      ruleId: "SUPPLY_SBOM_MISSING",
      path: "sbom-public.cdx.json",
      line: 0,
      detail: "Root sbom-public.cdx.json missing",
    });
  } else {
    const raw = fs.readFileSync(sbomPath, "utf-8");
    if (raw.includes(PLACEHOLDER_SUPPLY_MARKER)) {
      findings.push({
        ruleId: "SUPPLY_PLACEHOLDER_NOT_REFRESHED",
        path: "sbom-public.cdx.json",
        line: 1,
        detail: "Unrefreshed SBOM placeholder detected",
      });
    }
    try {
      const doc = JSON.parse(raw);
      if (doc.bomFormat !== "CycloneDX" || doc.specVersion !== "1.5") {
        findings.push({
          ruleId: "SUPPLY_SBOM_INVALID_FORMAT",
          path: "sbom-public.cdx.json",
          line: 1,
          detail: "SBOM must be CycloneDX 1.5",
        });
      }
      if (!Array.isArray(doc.components) || doc.components.length === 0) {
        findings.push({
          ruleId: "SUPPLY_SBOM_EMPTY_COMPONENTS",
          path: "sbom-public.cdx.json",
          line: 1,
          detail: "SBOM components array must be non-empty",
        });
      }
    } catch (err) {
      findings.push({
        ruleId: "SUPPLY_SBOM_INVALID_JSON",
        path: "sbom-public.cdx.json",
        line: 1,
        detail: `Invalid JSON: ${err.message}`,
      });
    }
  }

  // The default Cargo feature graph can omit binding-generation tools present in the locks.
  const python = resolvePythonBin();
  const inventory = python && spawnSync(python[0], [
    ...python.slice(1), "-I", "-B", path.join(__dirname, "check_cargo_inventory.py"), rootDir,
  ], { encoding: "utf8" });
  if (inventory?.status !== 0) {
    findings.push({
      ruleId: "SUPPLY_CARGO_INVENTORY",
      path: "sbom-public.cdx.json",
      line: 0,
      detail: "Cargo inventory check failed. Run Python 3.12 tools/check_cargo_inventory.py . for details.",
    });
  }

  // Verify no UNLICENSED manifests and no bundled font binaries
  for (const item of walkFiles(rootDir)) {
    if (item.isSymlink) continue;
    const ext = path.extname(item.rel).toLowerCase();
    if ([".ttf", ".otf", ".woff", ".woff2", ".eot"].includes(ext)) {
      findings.push({
        ruleId: "SUPPLY_BUNDLED_FONT_FORBIDDEN",
        path: item.rel,
        line: 0,
        detail: "Public builds use system fonts only; bundled font binaries are forbidden",
      });
    }
    if (item.rel.endsWith("Cargo.toml") || item.rel.endsWith("package.json")) {
      const text = fs.readFileSync(item.full, "utf-8");
      if (UNLICENSED_RE.test(text)) {
        findings.push({
          ruleId: "SUPPLY_UNLICENSED_MANIFEST",
          path: item.rel,
          line: 0,
          detail: "UNLICENSED manifest declaration is forbidden",
        });
      }
    }
  }

  return findings;
}

function resolvePythonBin() {
  const candidates =
    process.platform === "win32"
      ? [["python"], ["py", "-3.12"], ["python3"]]
      : [["python3.12"], ["python3"], ["python"]];
  for (const cmd of candidates) {
    const res = spawnSync(cmd[0], [...cmd.slice(1), "-c", "import sys; assert sys.version_info >= (3, 12)"], {
      stdio: "ignore",
    });
    if (res.status === 0) return cmd;
  }
  return null;
}

export function auditDemoPacks(rootDir) {
  const findings = [];
  const py = resolvePythonBin();
  if (!py) {
    findings.push({
      ruleId: "PACKS_PYTHON_MISSING",
      path: "content/demo",
      line: 0,
      detail: "Python 3.12+ is required to validate demo packs with packctl",
    });
    return findings;
  }
  const requiredPacks = [
    "content/demo/scene/short-climb",
    "content/demo/rider/basic",
    "content/demo/skin/slate",
    "content/demo/hud/minimal",
  ];
  const optionalPacks = ["content/demo/scene/hairpins"];
  const toCheck = [...requiredPacks];
  for (const opt of optionalPacks) {
    if (fs.existsSync(path.join(rootDir, opt))) toCheck.push(opt);
  }
  const packctlSrc = path.join(rootDir, "tools", "packctl", "src");
  // Auditing must leave the same input tree for the subsequent build.
  const env = { ...process.env, PYTHONPATH: packctlSrc, PYTHONDONTWRITEBYTECODE: "1" };

  for (const rel of toCheck) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) {
      findings.push({ ruleId: "PACKS_REQUIRED_MISSING", path: rel, line: 0, detail: `Missing required demo pack ${rel}` });
      continue;
    }
    const res = spawnSync(py[0], [...py.slice(1), "-B", "-m", "packctl", "validate", full, "--profile", "community"], {
      cwd: rootDir,
      env,
      encoding: "utf-8",
    });
    if (res.status !== 0) {
      findings.push({
        ruleId: "PACKS_VALIDATE_FAILED",
        path: rel,
        line: 0,
        detail: `packctl validate failed (exit=${res.status})`,
      });
    }
  }
  return findings;
}

export function runAudit({ rootDir, mode = "all" }) {
  if (!["all", "workflow", "secrets", "terminology", "supply-chain", "packs"].includes(mode)) {
    throw new Error("Unknown public audit mode");
  }
  const findings = [];
  const checked = { workflows: 0, textFiles: 0, binaries: 0, filePaths: 0 };

  if (mode === "all" || mode === "workflow") {
    const wfDir = path.join(rootDir, ".github", "workflows");
    if (!fs.existsSync(wfDir)) {
      findings.push({
        ruleId: "CI_WORKFLOW_DIR_MISSING",
        path: ".github/workflows",
        line: 0,
        detail: "Missing .github/workflows/public-ci.yml",
      });
    } else {
      const files = fs.readdirSync(wfDir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml")).sort();
      if (!files.includes("public-ci.yml")) {
        findings.push({
          ruleId: "CI_PUBLIC_WORKFLOW_MISSING",
          path: ".github/workflows/public-ci.yml",
          line: 0,
          detail: "Missing .github/workflows/public-ci.yml",
        });
      }
      for (const f of files) {
        const rel = `.github/workflows/${f}`;
        const text = fs.readFileSync(path.join(wfDir, f), "utf-8");
        checked.workflows += 1;
        findings.push(...auditWorkflowText(rel, text));
      }
    }
  }

  if (mode === "all" || mode === "secrets" || mode === "terminology") {
    for (const item of walkFiles(rootDir)) {
      if (item.isSymlink) {
        findings.push({ ruleId: "TREE_SYMLINK_FORBIDDEN", path: item.rel, line: 0, detail: "Symlink forbidden in public tree" });
        continue;
      }
      checked.filePaths += 1;
      findings.push(...auditFilePath(item.rel));

      const ext = path.extname(item.rel).toLowerCase();
      if (FORBIDDEN_BINARY_EXTENSIONS.has(ext)) {
        // fetch-deps installs this tool after the source-tree audit. Verify its
        // exact bytes again before offline compilation, including in local runs.
        if (
          item.rel === "apps/android/gradle/wrapper/gradle-wrapper.jar" &&
          sha256File(item.full) === "2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046"
        ) {
          checked.binaries += 1;
          continue;
        }
        findings.push({
          ruleId: "BINARY_EXTENSION_FORBIDDEN",
          path: item.rel,
          line: 0,
          detail: `Forbidden binary or credential extension '${ext}'`,
        });
        checked.binaries += 1;
        continue;
      }
      if ([".png", ".glb", ".zip"].includes(ext)) {
        checked.binaries += 1;
        continue;
      }
      const buf = fs.readFileSync(item.full);
      if (buf.includes(0)) {
        checked.binaries += 1;
        continue;
      }
      checked.textFiles += 1;
      findings.push(...auditTextHygiene(item.rel, buf.toString("utf-8"), { checkPath: false }));
    }
  }

  if (mode === "all" || mode === "supply-chain") {
    findings.push(...auditSupplyChain(rootDir));
  }

  if (mode === "all" || mode === "packs") {
    findings.push(...auditDemoPacks(rootDir));
  }

  return {
    verdict: findings.length === 0 ? "PASS" : "FAIL",
    mode,
    checked,
    findingCount: findings.length,
    findings,
  };
}

function parseArgs(argv) {
  const opts = {
    rootDir: path.resolve(__dirname, ".."),
    mode: "all",
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--root" && argv[i + 1]) {
      opts.rootDir = path.resolve(argv[++i]);
    } else if (a === "--mode" && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (a === "--json") {
      opts.json = true;
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node tools/public-audit.mjs [--mode all|workflow|secrets|terminology|supply-chain|packs] [--root <dir>] [--json]"
      );
      process.exit(0);
    }
  }
  return opts;
}

if (import.meta.main ?? (process.argv[1] && fs.existsSync(process.argv[1]) &&
    fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename))) {
  const opts = parseArgs(process.argv.slice(2));
  const report = runAudit(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`public-audit [${report.mode}] verdict=${report.verdict} findings=${report.findingCount}`);
    for (const f of report.findings.slice(0, 30)) {
      console.error(`  [${f.ruleId}] ${f.path}:${f.line} ${f.detail}`);
    }
  }
  process.exit(report.verdict === "PASS" ? 0 : 1);
}

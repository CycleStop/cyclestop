"""Trusted-host offline interactive HTML preview renderer for CycleStop Open Asset Packs v0.1.

Security invariants:
- Packs are strictly inert data: zero pack script, HTML, CSS, or executable payload is ever run.
- All pack strings are embedded as escaped JSON inside a non-executable <script type="application/json">
  block and rendered exclusively via textContent / safe DOM APIs (never innerHTML with pack strings).
- Strict Content-Security-Policy blocks all network requests, external images, fonts, and frames.
- Companion domains are validated through packctl before composition.
"""

from __future__ import annotations

import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .constants import EXIT_PASS
from .container import load_pack_container
from .engine import validate_pack
from .report import ValidationContext

_COMPANION_DEMO_PATHS: Dict[str, str] = {
    "scene": "scene/short-climb",
    "rider": "rider/basic",
    "skin": "skin/slate",
    "hud": "hud/minimal",
}

REPLAY_CLOCK_SCENARIOS: List[Dict[str, Any]] = [
    {
        "id": "live",
        "labelZh": "正常骑行",
        "labelEn": "Live Climb",
        "description": "正常 10Hz 只读遥测推流，踏频/坡度/功率连续更新。",
        "connectionState": "connected",
        "stale": False,
        "telemetry": {
            "powerW": 238,
            "heartRateBpm": 156,
            "cadenceRpm": 86,
            "speedKmh": 21.4,
            "gradePct": None,  # Derived live from active scene route sample
            "progress01": None,  # Derived live from replay clock distance
            "elapsedSec": None,  # Derived live from replay clock
        },
    },
    {
        "id": "zero",
        "labelZh": "零值 (0)",
        "labelEn": "Zero Values",
        "description": "功率/踏频/速度为 0 时必须显示 0，而非缺测占位（zeroValueDisplay=show-zero）。",
        "connectionState": "connected",
        "stale": False,
        "telemetry": {
            "powerW": 0,
            "heartRateBpm": 112,
            "cadenceRpm": 0,
            "speedKmh": 0.0,
            "gradePct": 0.0,
            "progress01": 0.0,
            "elapsedSec": 0,
        },
    },
    {
        "id": "missing",
        "labelZh": "缺值 (null)",
        "labelEn": "Missing Fields",
        "description": "传感器部分字段缺失时显示占位 --，elapsedSec 仍由宿主单调时钟驱动。",
        "connectionState": "connected",
        "stale": False,
        "telemetry": {
            "powerW": None,
            "heartRateBpm": None,
            "cadenceRpm": None,
            "speedKmh": None,
            "gradePct": None,
            "progress01": None,
            "elapsedSec": None,
        },
    },
    {
        "id": "stale",
        "labelZh": "过期 (Stale)",
        "labelEn": "Stale Telemetry",
        "description": "遥测超时过期时按 staleValuePolicy=show-missing-placeholder 显示占位且不破坏原始状态。",
        "connectionState": "stale",
        "stale": True,
        "telemetry": {
            "powerW": 245,
            "heartRateBpm": 161,
            "cadenceRpm": 84,
            "speedKmh": 19.8,
            "gradePct": 5.8,
            "progress01": 0.42,
            "elapsedSec": 215,
        },
    },
    {
        "id": "disconnected",
        "labelZh": "断连 (Offline)",
        "labelEn": "Disconnected",
        "description": "设备断连时宿主安全顶层保持可见与可急卸，HUD 投影为安全缺测占位。",
        "connectionState": "disconnected",
        "stale": True,
        "telemetry": {
            "powerW": None,
            "heartRateBpm": None,
            "cadenceRpm": None,
            "speedKmh": None,
            "gradePct": None,
            "progress01": None,
            "elapsedSec": None,
        },
    },
]


class CompanionDemoError(Exception):
    """Raised when a required companion demo pack is missing or fails validation."""

    def __init__(self, findings: List[Dict[str, Any]]) -> None:
        self.findings = findings
        summary = "; ".join(f"{f.get('ruleId', 'ERROR')}: {f.get('message', '')}" for f in findings[:3])
        super().__init__(summary or "Companion demo pack validation failed")


def resolve_demo_root(demo_root: Optional[Path] = None) -> Tuple[Optional[Path], str]:
    """Resolve companion demo packs root: explicit --demo-root > in-tree content/demo > wheel bundled packs."""
    if demo_root is not None:
        return demo_root, "explicit"
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "content" / "demo"
        if candidate.is_dir():
            return candidate, "repo-content-demo"
    bundled = here.parent / "_bundled_demo_packs"
    if bundled.is_dir():
        return bundled, "bundled-wheel"
    return None, "missing"


def load_validated_pack_snapshot(
    pack_path: Path,
    *,
    source_label: str,
    spec_dir: Optional[Path] = None,
) -> Tuple[int, Dict[str, Any], Optional[Dict[str, Any]]]:
    """Validate pack (dir or zip) and extract pure declarative JSON + validated thumbnail data URI."""
    exit_code, report = validate_pack(pack_path, profile="community", spec_dir=spec_dir)
    if exit_code != EXIT_PASS:
        return exit_code, report, None

    ctx = ValidationContext(profile="community", input_format="unknown")
    container = load_pack_container(pack_path, ctx)
    if container is None:
        return 1, report, None

    manifest = json.loads(container.files["manifest.json"].decode("utf-8"))
    entry_name = manifest["entry"]
    entry = json.loads(container.files[entry_name].decode("utf-8"))

    thumb_uri: Optional[str] = None
    preview_block = entry.get("preview")
    if isinstance(preview_block, dict):
        thumb_path = preview_block.get("thumbnailPath")
        if isinstance(thumb_path, str) and thumb_path in container.files:
            ext = Path(thumb_path).suffix.lower()
            mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(ext)
            if mime is not None:
                b64 = base64.b64encode(container.files[thumb_path]).decode("ascii")
                thumb_uri = f"data:{mime};base64,{b64}"

    snapshot = {
        "source": source_label,
        "packPath": pack_path.name,
        "inputFormat": container.input_format,
        "digest": report.get("packDigest"),
        "metrics": report.get("metrics", {}),
        "manifest": manifest,
        "entry": entry,
        "thumbnailDataUri": thumb_uri,
    }
    return EXIT_PASS, report, snapshot


def compose_four_domain_bundle(
    target_snapshot: Dict[str, Any],
    *,
    spec_dir: Optional[Path] = None,
    demo_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """Pair a single validated pack with real packctl-validated demo packs for the remaining 3 domains.

    Never synthesizes fake fallback digests: if any required companion demo pack is missing or
    fails validation, raises CompanionDemoError immediately.
    """
    target_type = target_snapshot["manifest"]["type"]
    resolved_demo_root, demo_root_source = resolve_demo_root(demo_root)
    if resolved_demo_root is None or not resolved_demo_root.is_dir():
        raise CompanionDemoError(
            [
                {
                    "ruleId": "PREVIEW_COMPANION_DEMO_ROOT_MISSING",
                    "stage": "preview",
                    "severity": "error",
                    "message": f"Companion demo packs directory not found ({demo_root_source}): {resolved_demo_root}",
                }
            ]
        )

    domains: Dict[str, Dict[str, Any]] = {target_type: target_snapshot}
    for domain, rel in _COMPANION_DEMO_PATHS.items():
        if domain == target_type:
            continue
        candidate = resolved_demo_root / rel
        if not candidate.exists():
            raise CompanionDemoError(
                [
                    {
                        "ruleId": "PREVIEW_COMPANION_DEMO_MISSING",
                        "stage": "preview",
                        "severity": "error",
                        "path": rel,
                        "message": f"Required companion demo pack for domain '{domain}' is missing at {rel}",
                    }
                ]
            )
        ec, rep, snap = load_validated_pack_snapshot(
            candidate,
            source_label="demo",
            spec_dir=spec_dir,
        )
        if ec != EXIT_PASS or snap is None or snap["manifest"].get("type") != domain:
            findings: List[Dict[str, Any]] = [
                {
                    "ruleId": "PREVIEW_COMPANION_DEMO_INVALID",
                    "stage": "preview",
                    "severity": "error",
                    "path": rel,
                    "message": f"Companion demo pack '{rel}' for domain '{domain}' failed validation (verdict={rep.get('verdict')})",
                }
            ]
            underlying = rep.get("findings")
            if isinstance(underlying, list):
                findings.extend(underlying[:5])
            raise CompanionDemoError(findings)
        domains[domain] = snap

    return {
        "previewVersion": "0.1.0",
        "targetDomain": target_type,
        "demoRootSource": demo_root_source,
        "domains": domains,
        "replayScenarios": REPLAY_CLOCK_SCENARIOS,
        "hostSandbox": {
            "mode": "isolated-declarative-read-only",
            "networkAccess": False,
            "bleWriteAccess": False,
            "scriptExecution": False,
            "safetyTopLayerProtected": True,
        },
    }


def _safe_embed_json(data: Dict[str, Any]) -> str:
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return raw.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def render_offline_preview_html(bundle: Dict[str, Any]) -> str:
    """Render a self-contained, strict-CSP, zero-network trusted-host offline preview HTML page."""
    embedded_json = _safe_embed_json(bundle)
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none';" />
  <title>CycleStop Open Asset Pack Offline Preview</title>
  <style>
    :root {{
      --win-bg: #0B111B;
      --surf-primary: #111827;
      --surf-secondary: #1E293B;
      --text-primary: #F1F5F9;
      --text-secondary: #CBD5E1;
      --accent-primary: #38BDF8;
      --border-subtle: #334155;
      --radius-sm: 6px;
      --radius-md: 10px;
      --radius-lg: 16px;
      --font-body: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Noto Sans CJK SC", sans-serif;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      background: var(--win-bg);
      color: var(--text-primary);
      font-family: var(--font-body);
      font-size: 14px;
      line-height: 1.45;
    }}
    .app-shell {{
      max-width: 1440px;
      margin: 0 auto;
      padding: 16px;
      display: grid;
      grid-template-columns: 1fr 380px;
      gap: 16px;
    }}
    @media (max-width: 1024px) {{
      .app-shell {{ grid-template-columns: 1fr; }}
    }}
    .topbar {{
      grid-column: 1 / -1;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: var(--surf-primary);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-md);
      padding: 12px 16px;
    }}
    .brand-block {{
      display: flex;
      align-items: center;
      gap: 10px;
    }}
    .brand-badge {{
      background: var(--accent-primary);
      color: #0B111B;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: var(--radius-sm);
      font-size: 12px;
    }}
    .toolbar-actions {{
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }}
    button {{
      font-family: inherit;
      font-size: 13px;
      min-height: 36px;
      padding: 6px 12px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-subtle);
      background: var(--surf-secondary);
      color: var(--text-primary);
      cursor: pointer;
    }}
    button:hover {{ border-color: var(--accent-primary); }}
    button.active {{
      background: var(--accent-primary);
      color: #0B111B;
      border-color: var(--accent-primary);
      font-weight: 600;
    }}
    .cockpit-card {{
      background: var(--surf-primary);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-lg);
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }}
    .viewport-stage {{
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      background: #0F172A;
      border-radius: var(--radius-md);
      overflow: hidden;
      border: 1px solid #334155;
    }}
    canvas#cockpit-canvas {{
      width: 100%;
      height: 100%;
      display: block;
    }}
    /* Zero-blur FPS capsule & top-right toolbar (strictly zero backdrop-filter / blur) */
    .top-right-host-bar {{
      position: absolute;
      top: 10px;
      right: 10px;
      display: flex;
      gap: 8px;
      align-items: center;
      z-index: 30;
    }}
    .fps-capsule {{
      background: rgba(15, 23, 42, 0.84);
      color: #F8FAFC;
      border: 1px solid #475569;
      border-radius: 999px;
      padding: 4px 10px;
      font-variant-numeric: tabular-nums;
      font-size: 12px;
      font-weight: 600;
      filter: none;
      backdrop-filter: none;
    }}
    .drawer-chip {{
      background: rgba(15, 23, 42, 0.84);
      color: #CBD5E1;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 11px;
    }}
    /* Declarative HUD overlay: read-only, zero blur, input passthrough, strictly above canvas & below safety top layer */
    .hud-layer {{
      position: absolute;
      left: 12px;
      right: 12px;
      top: 48px;
      pointer-events: none;
      z-index: 20;
    }}
    .hud-grid {{
      display: grid;
      gap: 8px;
      padding: 10px;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.35);
      filter: none;
      backdrop-filter: none;
      box-shadow: none;
    }}
    .hud-widget {{
      border: 1px solid rgba(148, 163, 184, 0.25);
      border-radius: 8px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      min-height: 48px;
      overflow: hidden;
    }}
    .hud-widget-label {{
      font-size: 11px;
      color: #CBD5E1;
      letter-spacing: 0.02em;
    }}
    .hud-widget-value {{
      font-variant-numeric: tabular-nums;
      font-size: 22px;
      font-weight: 700;
      line-height: 1.15;
    }}
    .hud-widget-text {{
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    .hud-bar-track {{
      width: 100%;
      height: 10px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.35);
      overflow: hidden;
      margin-top: 6px;
    }}
    .hud-bar-fill {{
      height: 100%;
      width: 0%;
      border-radius: 999px;
    }}
    .hud-ring-wrap {{
      display: flex;
      align-items: center;
      gap: 10px;
    }}
    /* Immutable Host Safety Top Layer: isolated colors, never styled by skin, highest z-index, >=16dp spacing, >=36px target */
    .safety-top-layer {{
      position: absolute;
      left: 12px;
      right: 12px;
      bottom: 12px;
      z-index: 50;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      background: rgba(11, 17, 27, 0.92);
      border: 1px solid #475569;
      border-radius: 10px;
      padding: 8px 12px;
      color: #F8FAFC;
    }}
    .safety-controls {{
      display: flex;
      align-items: center;
      gap: 16px;
    }}
    .btn-emergency {{
      background: #B91C1C !important;
      color: #FFFFFF !important;
      border: 1px solid #F87171 !important;
      font-weight: 700;
      min-height: 36px;
      padding: 6px 14px;
    }}
    .btn-pause {{
      background: #1E293B !important;
      color: #F8FAFC !important;
      border: 1px solid #94A3B8 !important;
      min-height: 36px;
      padding: 6px 14px;
    }}
    .btn-end {{
      background: #334155 !important;
      color: #F8FAFC !important;
      border: 1px solid #CBD5E1 !important;
      min-height: 36px;
      padding: 6px 14px;
    }}
    .safety-status {{
      font-size: 12px;
      font-weight: 600;
      color: #F8FAFC;
      font-variant-numeric: tabular-nums;
    }}
    .safety-status.warn {{ color: #FBBF24; }}
    .safety-status.danger {{ color: #F87171; }}
    .replay-panel {{
      background: var(--surf-secondary);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-md);
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }}
    .replay-row {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }}
    .replay-row input[type="range"] {{
      flex: 1;
      min-width: 140px;
    }}
    .sidebar {{
      display: flex;
      flex-direction: column;
      gap: 12px;
    }}
    .panel {{
      background: var(--surf-primary);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-md);
      padding: 12px;
    }}
    .panel h3 {{
      margin: 0 0 8px 0;
      font-size: 14px;
    }}
    .domain-cards {{
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }}
    .domain-card {{
      background: var(--surf-secondary);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-sm);
      padding: 8px;
    }}
    .domain-card.target {{
      border-color: var(--accent-primary);
    }}
    .domain-card .tag {{
      font-size: 11px;
      color: var(--text-secondary);
    }}
    .domain-card .title {{
      font-weight: 700;
      font-size: 13px;
      margin: 2px 0;
    }}
    .domain-card .meta {{
      font-size: 11px;
      color: var(--text-secondary);
    }}
    .thumb-img {{
      width: 100%;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border-subtle);
      display: block;
      margin-top: 6px;
    }}
    .swatches {{
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }}
    .swatch {{
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      padding: 3px 6px;
      border-radius: 4px;
      background: var(--surf-secondary);
      border: 1px solid var(--border-subtle);
    }}
    .swatch-dot {{
      width: 12px;
      height: 12px;
      border-radius: 3px;
      border: 1px solid rgba(128,128,128,0.4);
    }}
    .kv-list {{
      font-size: 12px;
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 4px 10px;
      word-break: break-all;
    }}
    .kv-k {{ color: var(--text-secondary); }}
    .tab-row {{
      display: flex;
      gap: 6px;
      margin-bottom: 8px;
    }}
    .tint-row {{
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      font-size: 12px;
    }}
  </style>
</head>
<body>
  <script type="application/json" id="pack-preview-data">{embedded_json}</script>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand-block">
        <span class="brand-badge">CycleStop</span>
        <div>
          <div style="font-weight:700" id="header-title">开放资产包离线预览</div>
          <div style="font-size:12px;color:var(--text-secondary)" id="header-subtitle">纯受信宿主渲染 · 零网络 · 零包代码执行 · 仅只读遥测投影</div>
        </div>
      </div>
      <div class="toolbar-actions">
        <button id="btn-mode-dark" class="active" type="button">深色 Skin</button>
        <button id="btn-mode-light" type="button">浅色 Skin</button>
        <select id="weather-select" aria-label="天气预设" style="min-height:36px;padding:4px 8px;border-radius:6px;background:var(--surf-secondary);color:var(--text-primary);border:1px solid var(--border-subtle)"></select>
      </div>
    </header>

    <main class="cockpit-card">
      <div class="viewport-stage">
        <canvas id="cockpit-canvas" width="960" height="540"></canvas>
        <div class="top-right-host-bar">
          <span class="drawer-chip">设置抽屉 A2+A1</span>
          <span class="fps-capsule" id="fps-capsule">-- FPS · HUD &lt;=10 Hz</span>
        </div>
        <div class="hud-layer">
          <div class="hud-grid" id="hud-grid"></div>
        </div>
        <div class="safety-top-layer" id="safety-top-layer">
          <div class="safety-status" id="safety-status">安全顶层锁定 · 设备已连接 · ERG / FreeRide 就绪</div>
          <div class="safety-controls">
            <button type="button" class="btn-emergency" id="btn-emergency">急卸</button>
            <button type="button" class="btn-pause" id="btn-pause">暂停</button>
            <button type="button" class="btn-end" id="btn-end">长按结束</button>
          </div>
        </div>
      </div>

      <section class="replay-panel" aria-label="回放时钟与遥测状态控制">
        <div class="replay-row">
          <strong style="font-size:13px">回放时钟场景：</strong>
          <div id="scenario-buttons" style="display:flex;flex-wrap:wrap;gap:6px"></div>
        </div>
        <div class="replay-row">
          <button type="button" id="btn-play-toggle">暂停回放</button>
          <label for="timeline-slider" style="font-size:12px">进度：</label>
          <input id="timeline-slider" type="range" min="0" max="1000" value="240" />
          <span id="clock-readout" style="font-variant-numeric:tabular-nums;font-size:12px;min-width:130px;text-align:right">00:00 · 0 m</span>
        </div>
        <div class="replay-row tint-row">
          <span>车手换色：</span>
          <label>骑行服 <input type="color" id="tint-jersey" value="#0EA5E9" /></label>
          <label>头盔 <input type="color" id="tint-helmet" value="#F8FAFC" /></label>
          <label>车架 <input type="color" id="tint-frame" value="#64748B" /></label>
          <label>配速兔子 <input type="color" id="tint-pacer" value="#22D3EE" /></label>
          <span id="scenario-desc" style="color:var(--text-secondary)"></span>
        </div>
      </section>
    </main>

    <aside class="sidebar">
      <section class="panel">
        <h3>四域组合（单包自动配齐其余三域 Demo）</h3>
        <div class="domain-cards" id="domain-cards"></div>
      </section>

      <section class="panel">
        <div class="tab-row">
          <button type="button" class="active" id="tab-detail">包详情与署名</button>
          <button type="button" id="tab-about">关于 / 致谢</button>
        </div>
        <div id="inspector-body"></div>
      </section>
    </aside>
  </div>

  <script>
    (function () {{
      "use strict";
      const dataEl = document.getElementById("pack-preview-data");
      const bundle = JSON.parse(dataEl.textContent || "{{}}");
      const domains = bundle.domains || {{}};
      const targetDomain = bundle.targetDomain || "scene";
      const scenarios = bundle.replayScenarios || [];

      const scenePack = domains.scene || {{}};
      const riderPack = domains.rider || {{}};
      const skinPack = domains.skin || {{}};
      const hudPack = domains.hud || {{}};

      const sceneEntry = scenePack.entry || {{}};
      const riderEntry = riderPack.entry || {{}};
      const skinEntry = skinPack.entry || {{}};
      const hudEntry = hudPack.entry || {{}};
      const activeSegment = (sceneEntry.segments && sceneEntry.segments[0]) || {{
        id: "csp-synth-short-climb",
        endDistanceMm: 1500000,
        totalAscentMm: 87000,
        samples: [
          {{ distanceMm: 0, elevationMm: 0, headingUrad: 0, gradeBps: 580 }},
          {{ distanceMm: 1500000, elevationMm: 87000, headingUrad: 0, gradeBps: 580 }}
        ]
      }};

      const state = {{
        skinMode: "dark",
        weatherId: (sceneEntry.world && sceneEntry.world.defaultWeatherId) || "clear-morning",
        scenarioId: "live",
        playing: true,
        progress01: 0.24,
        elapsedSec: 184,
        emergencyUnloaded: false,
        pausedByUser: false,
        inspectorTab: "detail",
        tints: {{
          jersey: "#0EA5E9",
          helmet: "#F8FAFC",
          frame: "#64748B",
          pacer: "#22D3EE"
        }},
        lastHudPaintMs: 0,
        lastTickMs: performance.now(),
        crankPhaseRad: 0,
        frameTimestamps: [],
        firstFrameMs: null,
        measuredFps: null
      }};

      function locName(obj, fallback) {{
        if (!obj || typeof obj !== "object") return fallback || "";
        return obj["zh-CN"] || obj["en"] || fallback || "";
      }}

      function clearNode(el) {{
        while (el.firstChild) el.removeChild(el.firstChild);
      }}

      function el(tag, className, text) {{
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
      }}

      function applySkin(mode) {{
        state.skinMode = mode;
        const modes = skinEntry.modes || {{}};
        const tokens = modes[mode] || modes.dark || modes.light || {{}};
        const root = document.documentElement.style;
        const map = {{
          "window.background": "--win-bg",
          "surface.primary": "--surf-primary",
          "surface.secondary": "--surf-secondary",
          "text.primary": "--text-primary",
          "text.secondary": "--text-secondary",
          "accent.primary": "--accent-primary",
          "border.subtle": "--border-subtle"
        }};
        for (const [k, cssVar] of Object.entries(map)) {{
          if (typeof tokens[k] === "string") root.setProperty(cssVar, tokens[k]);
        }}
        const metrics = skinEntry.metrics || {{}};
        if (typeof metrics.radiusSmPx === "number") root.setProperty("--radius-sm", metrics.radiusSmPx + "px");
        if (typeof metrics.radiusMdPx === "number") root.setProperty("--radius-md", metrics.radiusMdPx + "px");
        if (typeof metrics.radiusLgPx === "number") root.setProperty("--radius-lg", metrics.radiusLgPx + "px");
        document.getElementById("btn-mode-dark").classList.toggle("active", mode === "dark");
        document.getElementById("btn-mode-light").classList.toggle("active", mode === "light");
      }}

      function sampleRouteAt(p01) {{
        const samples = activeSegment.samples || [];
        if (samples.length === 0) return {{ distanceMm: 0, elevationMm: 0, headingUrad: 0, gradeBps: 0, turnRate: 0 }};
        const endDist = activeSegment.endDistanceMm || samples[samples.length - 1].distanceMm || 1;
        const targetDist = Math.max(0, Math.min(1, p01)) * endDist;
        let idx = 0;
        for (let i = 0; i < samples.length - 1; i++) {{
          if (samples[i + 1].distanceMm >= targetDist) {{
            idx = i;
            break;
          }}
          idx = i;
        }}
        const a = samples[idx];
        const b = samples[Math.min(samples.length - 1, idx + 1)];
        const prev = samples[Math.max(0, idx - 1)];
        let dHeading = (b.headingUrad - prev.headingUrad) / 1000000;
        while (dHeading > Math.PI) dHeading -= Math.PI * 2;
        while (dHeading < -Math.PI) dHeading += Math.PI * 2;
        return {{
          distanceMm: Math.round(targetDist),
          elevationMm: a.elevationMm,
          headingUrad: a.headingUrad,
          gradeBps: a.gradeBps,
          turnRate: Math.max(-1, Math.min(1, dHeading * 1.15))
        }};
      }}

      function computeReadOnlyTelemetry() {{
        const sc = scenarios.find((s) => s.id === state.scenarioId) || scenarios[0];
        const sample = sampleRouteAt(state.progress01);
        const raw = Object.assign({{}}, sc.telemetry || {{}});
        if (raw.gradePct === null && sc.id === "live") raw.gradePct = Number((sample.gradeBps / 100).toFixed(1));
        if (raw.progress01 === null && sc.id === "live") raw.progress01 = state.progress01;
        if (raw.elapsedSec === null) raw.elapsedSec = Math.floor(state.elapsedSec);

        // Enforce stale/disconnected policy on immutable projection without mutating raw scenario
        const isUnavailable = Boolean(sc.stale) || sc.connectionState === "disconnected";
        const projected = {{
          connectionState: sc.connectionState,
          stale: Boolean(sc.stale),
          powerW: isUnavailable ? null : raw.powerW,
          heartRateBpm: isUnavailable ? null : raw.heartRateBpm,
          cadenceRpm: isUnavailable ? null : raw.cadenceRpm,
          speedKmh: isUnavailable ? null : raw.speedKmh,
          gradePct: isUnavailable ? null : raw.gradePct,
          progress01: isUnavailable ? null : raw.progress01,
          elapsedSec: sc.connectionState === "disconnected" ? Math.floor(state.elapsedSec) : (raw.elapsedSec ?? Math.floor(state.elapsedSec))
        }};
        if (state.emergencyUnloaded && projected.powerW !== null) {{
          projected.powerW = 0;
        }}
        return Object.freeze(projected);
      }}

      function formatTelemetryValue(bind, value) {{
        if (value === null || value === undefined || Number.isNaN(value)) return "--";
        if (bind === "powerW") return Math.round(value) + " W";
        if (bind === "heartRateBpm") return Math.round(value) + " bpm";
        if (bind === "cadenceRpm") return Math.round(value) + " rpm";
        if (bind === "speedKmh") return Number(value).toFixed(1) + " km/h";
        if (bind === "gradePct") return Number(value).toFixed(1) + " %";
        if (bind === "progress01") return Math.round(Math.max(0, Math.min(1, value)) * 100) + "%";
        if (bind === "elapsedSec") {{
          const total = Math.max(0, Math.floor(value));
          const mm = String(Math.floor(total / 60)).padStart(2, "0");
          const ss = String(total % 60).padStart(2, "0");
          return mm + ":" + ss;
        }}
        return String(value);
      }}

      function fieldCaption(bind) {{
        const names = {{
          powerW: "功率 · 标准功率 SP",
          heartRateBpm: "心率",
          cadenceRpm: "踏频",
          speedKmh: "速度",
          gradePct: "坡度",
          progress01: "赛段进度",
          elapsedSec: "骑行用时"
        }};
        return names[bind] || bind || "";
      }}

      function hexToRgba(hex, alpha) {{
        const clean = (hex || "#0F172A").replace("#", "");
        const r = parseInt(clean.slice(0, 2), 16) || 15;
        const g = parseInt(clean.slice(2, 4), 16) || 23;
        const b = parseInt(clean.slice(4, 6), 16) || 42;
        return "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
      }}

      function renderHud(telemetry) {{
        const gridEl = document.getElementById("hud-grid");
        const layout = hudEntry.layout || {{ columns: 12, rows: 3 }};
        const scrim = hudEntry.scrim || {{ color: "#0F172A", opacity: 0.80 }};
        const typo = hudEntry.typography || {{ textColor: "#F8FAFC", accentColor: "#38BDF8", trackColor: "#94A3B8" }};
        gridEl.style.gridTemplateColumns = "repeat(" + layout.columns + ", minmax(0, 1fr))";
        gridEl.style.background = hexToRgba(scrim.color, scrim.opacity);
        gridEl.style.color = typo.textColor;
        clearNode(gridEl);

        const widgets = hudEntry.widgets || [];
        for (const w of widgets) {{
          const box = el("div", "hud-widget");
          box.style.gridColumn = (w.grid.col + 1) + " / span " + w.grid.colSpan;
          box.style.gridRow = (w.grid.row + 1) + " / span " + w.grid.rowSpan;
          const fg = w.foregroundColor || typo.textColor;

          if (w.kind === "label") {{
            box.appendChild(el("div", "hud-widget-label", "状态标签"));
            const textVal = (typeof w.text === "string" && w.text.trim()) ? w.text : (w.emptyFallback || "--");
            const lbl = el("div", "hud-widget-text", textVal);
            lbl.style.color = fg;
            box.appendChild(lbl);
          }} else if (w.kind === "bar") {{
            const rawVal = telemetry[w.bind];
            const ratio = (rawVal === null || rawVal === undefined) ? 0 : Math.max(0, Math.min(1, Number(rawVal)));
            box.appendChild(el("div", "hud-widget-label", fieldCaption(w.bind) + " (" + formatTelemetryValue(w.bind, rawVal) + ")"));
            const track = el("div", "hud-bar-track");
            const fill = el("div", "hud-bar-fill");
            fill.style.width = (ratio * 100).toFixed(1) + "%";
            fill.style.background = fg || typo.accentColor;
            track.appendChild(fill);
            box.appendChild(track);
          }} else if (w.kind === "ring") {{
            const rawVal = telemetry[w.bind];
            const ratio = (rawVal === null || rawVal === undefined) ? 0 : Math.max(0, Math.min(1, Number(rawVal) / 400));
            box.appendChild(el("div", "hud-widget-label", fieldCaption(w.bind)));
            const wrap = el("div", "hud-ring-wrap");
            const ringCanvas = document.createElement("canvas");
            ringCanvas.width = 56;
            ringCanvas.height = 56;
            const rctx = ringCanvas.getContext("2d");
            rctx.lineWidth = 6;
            rctx.strokeStyle = typo.trackColor || "#94A3B8";
            rctx.beginPath();
            rctx.arc(28, 28, 22, 0, Math.PI * 2);
            rctx.stroke();
            if (rawVal !== null && rawVal !== undefined) {{
              rctx.strokeStyle = fg || typo.accentColor;
              rctx.beginPath();
              rctx.arc(28, 28, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
              rctx.stroke();
            }}
            wrap.appendChild(ringCanvas);
            const valEl = el("div", "hud-widget-value", formatTelemetryValue(w.bind, rawVal));
            valEl.style.color = fg;
            wrap.appendChild(valEl);
            box.appendChild(wrap);
          }} else {{
            box.appendChild(el("div", "hud-widget-label", fieldCaption(w.bind)));
            const valEl = el("div", "hud-widget-value", formatTelemetryValue(w.bind, telemetry[w.bind]));
            valEl.style.color = fg;
            box.appendChild(valEl);
          }}
          gridEl.appendChild(box);
        }}

        // Update Safety Top Layer status banner
        const statusEl = document.getElementById("safety-status");
        statusEl.className = "safety-status";
        if (state.emergencyUnloaded) {{
          statusEl.textContent = "急卸已触发 · 阻力释放 0 W · 安全顶层锁定";
          statusEl.classList.add("danger");
        }} else if (telemetry.connectionState === "disconnected") {{
          statusEl.textContent = "设备断连 · 等待安全重连 · HUD 占位保护";
          statusEl.classList.add("danger");
        }} else if (telemetry.stale) {{
          statusEl.textContent = "遥测过期 (STALE) · 按规范显示占位 -- · 安全顶层锁定";
          statusEl.classList.add("warn");
        }} else if (state.pausedByUser) {{
          statusEl.textContent = "已暂停 · 释放至 FreeRide · 长按结束安全间距 >=16dp";
          statusEl.classList.add("warn");
        }} else {{
          statusEl.textContent = "安全顶层锁定 · 训练负荷监测中 · ERG / FreeRide 就绪";
        }}
      }}

      function renderCockpitCanvas(telemetry) {{
        const canvas = document.getElementById("cockpit-canvas");
        const ctx = canvas.getContext("2d");
        const W = canvas.width;
        const H = canvas.height;
        const horizon = Math.round(H * 0.44);
        const sample = sampleRouteAt(state.progress01);

        // Weather palette (visual-only, modifiesPhysics: false)
        const weatherList = sceneEntry.weatherVariants || [];
        const weather = weatherList.find((w) => w.id === state.weatherId) || weatherList[0] || {{ preset: "clear-day" }};
        const skyPalettes = {{
          "clear-day": ["#1D4E89", "#7CC6FE", "#355E4B"],
          "overcast": ["#334155", "#94A3B8", "#3B4A44"],
          "mist": ["#475569", "#CBD5E1", "#4B5563"],
          "golden-hour": ["#7C2D12", "#F59E0B", "#4A4338"]
        }};
        const pal = skyPalettes[weather.preset] || skyPalettes["clear-day"];

        const grad = ctx.createLinearGradient(0, 0, 0, horizon);
        grad.addColorStop(0, pal[0]);
        grad.addColorStop(1, pal[1]);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, horizon);

        ctx.fillStyle = pal[2];
        ctx.fillRect(0, horizon, W, H - horizon);

        // Geometric horizon ridge
        ctx.fillStyle = "rgba(30, 41, 59, 0.45)";
        ctx.beginPath();
        ctx.moveTo(0, horizon);
        for (let x = 0; x <= W; x += 40) {{
          const ridgeY = horizon - 24 - Math.sin(x * 0.012 + state.progress01 * 5) * 26 - Math.cos(x * 0.025) * 14;
          ctx.lineTo(x, ridgeY);
        }}
        ctx.lineTo(W, horizon);
        ctx.closePath();
        ctx.fill();

        // Perspective curved road driven by route heading turnRate (smooth quadratic curve for hairpins)
        const curveShift = sample.turnRate * 230;
        const midCurveX = W * 0.5 + curveShift * 0.28;
        const midY = horizon + (H - horizon) * 0.52;
        ctx.fillStyle = "#334155";
        ctx.beginPath();
        ctx.moveTo(W * 0.5 + curveShift - 18, horizon);
        ctx.lineTo(W * 0.5 + curveShift + 18, horizon);
        ctx.quadraticCurveTo(midCurveX + 120, midY, W * 0.78, H);
        ctx.lineTo(W * 0.22, H);
        ctx.quadraticCurveTo(midCurveX - 120, midY, W * 0.5 + curveShift - 18, horizon);
        ctx.closePath();
        ctx.fill();

        // Road shoulder edge lines
        ctx.strokeStyle = "#E2E8F0";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(W * 0.5 + curveShift - 15, horizon);
        ctx.quadraticCurveTo(midCurveX - 114, midY, W * 0.24, H);
        ctx.moveTo(W * 0.5 + curveShift + 15, horizon);
        ctx.quadraticCurveTo(midCurveX + 114, midY, W * 0.76, H);
        ctx.stroke();

        // Outer-edge hairpin chevron signs when actively turning
        if (Math.abs(sample.turnRate) > 0.22) {{
          const outerSide = sample.turnRate > 0 ? -1 : 1;
          for (let c = 0; c < 3; c++) {{
            const ct = 0.22 + c * 0.2;
            const cy = horizon + Math.pow(ct, 1.45) * (H - horizon);
            const roadCenter = W * 0.5 + curveShift * Math.pow(1 - ct, 1.3);
            const roadHalf = 22 + Math.pow(ct, 1.4) * 245;
            const cx = roadCenter + outerSide * (roadHalf + 18);
            ctx.fillStyle = "#F59E0B";
            ctx.fillRect(cx - 12, cy - 18, 24, 14);
            ctx.fillStyle = "#0F172A";
            ctx.beginPath();
            const dir = sample.turnRate > 0 ? 1 : -1;
            ctx.moveTo(cx - 4 * dir, cy - 15);
            ctx.lineTo(cx + 5 * dir, cy - 11);
            ctx.lineTo(cx - 4 * dir, cy - 7);
            ctx.closePath();
            ctx.fill();
          }}
        }}

        // Dashed center line scrolling with distance
        ctx.strokeStyle = "#EAB308";
        ctx.lineWidth = 3;
        const dashPhase = (state.progress01 * 40) % 1;
        for (let k = 0; k < 8; k++) {{
          const t0 = (k + dashPhase) / 8;
          const t1 = Math.min(1, t0 + 0.06);
          const y0 = horizon + Math.pow(t0, 1.7) * (H - horizon);
          const y1 = horizon + Math.pow(t1, 1.7) * (H - horizon);
          const cx0 = W * 0.5 + curveShift * Math.pow(1 - t0, 1.35);
          const cx1 = W * 0.5 + curveShift * Math.pow(1 - t1, 1.35);
          ctx.beginPath();
          ctx.moveTo(cx0, y0);
          ctx.lineTo(cx1, y1);
          ctx.stroke();
        }}

        // Procedural roadside conifer trees scrolling with progress
        for (let i = 0; i < 8; i++) {{
          const t = ((i / 8) + (state.progress01 * 18) % 1) % 1;
          const py = horizon + Math.pow(t, 1.65) * (H - horizon);
          const side = i % 2 === 0 ? -1 : 1;
          const roadHalf = 18 + Math.pow(t, 1.45) * 260;
          const px = W * 0.5 + curveShift * (1 - t) + side * (roadHalf + 30 + t * 80);
          const th = 18 + t * 90;
          ctx.fillStyle = "#1E4D3B";
          ctx.beginPath();
          ctx.moveTo(px, py - th);
          ctx.lineTo(px - th * 0.34, py);
          ctx.lineTo(px + th * 0.34, py);
          ctx.closePath();
          ctx.fill();
        }}

        // Pacer rabbit silhouette riding ahead on right lane
        const pacerT = 0.54;
        const pacerX = W * 0.5 + curveShift * (1 - pacerT) + 54;
        const pacerY = horizon + Math.pow(pacerT, 1.6) * (H - horizon);
        ctx.save();
        ctx.translate(pacerX, pacerY);
        ctx.fillStyle = state.tints.pacer;
        ctx.globalAlpha = 0.85;
        ctx.fillRect(-10, -44, 20, 28);
        ctx.beginPath();
        ctx.arc(0, -52, 8, 0, Math.PI * 2);
        ctx.fill();
        // Rabbit ear motif
        ctx.fillRect(-5, -70, 3, 14);
        ctx.fillRect(2, -70, 3, 14);
        ctx.restore();

        // Geometric Rider Avatar with cadence pedaling & hairpin lean
        const riderX = W * 0.5;
        const riderY = H - 92;
        const leanAngle = sample.turnRate * 0.16;
        const pedalL = Math.sin(state.crankPhaseRad) * 14;
        const pedalR = Math.sin(state.crankPhaseRad + Math.PI) * 14;
        ctx.save();
        ctx.translate(riderX, riderY);
        ctx.rotate(leanAngle);
        // Rear wheel
        ctx.strokeStyle = "#0F172A";
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(0, -28);
        ctx.lineTo(0, 12);
        ctx.stroke();
        // Bike frame
        ctx.strokeStyle = state.tints.frame;
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(0, -14);
        ctx.lineTo(0, -56);
        ctx.stroke();
        // Legs articulated by cadence
        ctx.strokeStyle = "#1E293B";
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(-12, -52);
        ctx.lineTo(-14, -18 + pedalL);
        ctx.moveTo(12, -52);
        ctx.lineTo(14, -18 + pedalR);
        ctx.stroke();
        // Tintable jersey torso
        ctx.fillStyle = state.tints.jersey;
        ctx.beginPath();
        ctx.roundRect(-20, -96, 40, 48, 10);
        ctx.fill();
        // Tintable helmet
        ctx.fillStyle = state.tints.helmet;
        ctx.beginPath();
        ctx.arc(0, -108, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Mini geometric elevation & route profile in bottom-left above safety bar
        const mapW = 210;
        const mapH = 62;
        const mapX = 16;
        const mapY = H - 144;
        ctx.fillStyle = "rgba(15, 23, 42, 0.80)";
        ctx.fillRect(mapX, mapY, mapW, mapH);
        ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
        ctx.lineWidth = 1;
        ctx.strokeRect(mapX, mapY, mapW, mapH);
        const samples = activeSegment.samples || [];
        if (samples.length >= 2) {{
          const maxE = Math.max(1, ...samples.map((s) => s.elevationMm));
          ctx.beginPath();
          ctx.moveTo(mapX + 6, mapY + mapH - 8);
          for (let i = 0; i < samples.length; i++) {{
            const sx = mapX + 6 + (i / (samples.length - 1)) * (mapW - 12);
            const sy = mapY + mapH - 8 - (samples[i].elevationMm / maxE) * (mapH - 22);
            ctx.lineTo(sx, sy);
          }}
          ctx.strokeStyle = "#38BDF8";
          ctx.lineWidth = 2;
          ctx.stroke();
          const curX = mapX + 6 + state.progress01 * (mapW - 12);
          ctx.fillStyle = "#FBBF24";
          ctx.beginPath();
          ctx.arc(curX, mapY + mapH - 8 - (sample.elevationMm / maxE) * (mapH - 22), 4, 0, Math.PI * 2);
          ctx.fill();
        }}
      }}

      function renderDomainCards() {{
        const container = document.getElementById("domain-cards");
        clearNode(container);
        const order = ["scene", "rider", "skin", "hud"];
        const labels = {{ scene: "场景 Scene", rider: "车手 Rider", skin: "皮肤 Skin", hud: "仪表 HUD" }};
        for (const d of order) {{
          const p = domains[d] || {{}};
          const m = p.manifest || {{}};
          const card = el("div", "domain-card" + (d === targetDomain ? " target" : ""));
          const badgeText = labels[d] + " · " + (d === targetDomain ? "当前预览目标" : (p.source || "demo"));
          card.appendChild(el("div", "tag", badgeText));
          card.appendChild(el("div", "title", locName(m.name, m.id || d)));
          const authorName = (m.author && m.author.name) || "Unknown";
          const extra = Array.isArray(m.contributors) && m.contributors.length > 0 ? (" +" + m.contributors.length) : "";
          card.appendChild(el("div", "meta", "作者: " + authorName + extra));
          card.appendChild(el("div", "meta", "许可: " + (m.license || "")));
          if (p.thumbnailDataUri) {{
            const img = document.createElement("img");
            img.className = "thumb-img";
            img.src = p.thumbnailDataUri;
            img.alt = locName(m.name, d);
            card.appendChild(img);
          }}
          container.appendChild(card);
        }}
      }}

      function renderInspector() {{
        const body = document.getElementById("inspector-body");
        clearNode(body);
        document.getElementById("tab-detail").classList.toggle("active", state.inspectorTab === "detail");
        document.getElementById("tab-about").classList.toggle("active", state.inspectorTab === "about");

        if (state.inspectorTab === "detail") {{
          const target = domains[targetDomain] || {{}};
          const m = target.manifest || {{}};
          const kv = el("div", "kv-list");
          const rows = [
            ["ID", m.id || ""],
            ["类型 / 版本", (m.type || "") + " @ " + (m.version || "")],
            ["来源", (target.source || "target") + " (" + (target.inputFormat || "dir") + ")"],
            ["包摘要", target.digest || ""],
            ["作者", (m.author && m.author.name) || ""],
            ["许可", m.license || ""],
            ["主页", m.homepage || "-"],
            ["仓库", m.repository || "-"],
            ["贡献说明", m.contributionNote || "-"],
            ["权利条目", String((m.rights || []).length)]
          ];
          for (const [k, v] of rows) {{
            kv.appendChild(el("div", "kv-k", k));
            kv.appendChild(el("div", "", v));
          }}
          body.appendChild(kv);

          // Show skin token swatches
          const tokens = (skinEntry.modes && skinEntry.modes[state.skinMode]) || {{}};
          const sw = el("div", "swatches");
          for (const [tk, tv] of Object.entries(tokens).slice(0, 10)) {{
            const chip = el("span", "swatch");
            const dot = el("span", "swatch-dot");
            dot.style.background = tv;
            chip.appendChild(dot);
            chip.appendChild(el("span", "", tk));
            sw.appendChild(chip);
          }}
          body.appendChild(sw);
        }} else {{
          const intro = el("div", "", "以下署名与权利条目均直接读取自各已校验资产包的 manifest.json，原样保留不覆盖：");
          intro.style.fontSize = "12px";
          intro.style.marginBottom = "8px";
          body.appendChild(intro);
          for (const d of ["scene", "rider", "skin", "hud"]) {{
            const p = domains[d] || {{}};
            const m = p.manifest || {{}};
            const block = el("div", "domain-card");
            block.style.marginBottom = "8px";
            block.appendChild(el("div", "title", locName(m.name, m.id || d) + " (" + (m.license || "") + ")"));
            block.appendChild(el("div", "meta", "Author: " + ((m.author && m.author.name) || "")));
            if (m.contributionNote) block.appendChild(el("div", "meta", m.contributionNote));
            for (const r of (m.rights || [])) {{
              block.appendChild(el("div", "meta", "Rights: " + (r.attributionText || (r.holder + " · " + r.license))));
            }}
            body.appendChild(block);
          }}
        }}
      }}

      function setupControls() {{
        const target = domains[targetDomain] || {{}};
        const tm = target.manifest || {{}};
        document.getElementById("header-title").textContent =
          "CycleStop 离线预览 · " + locName(tm.name, tm.id || targetDomain) + " [" + targetDomain + "]";

        const weatherSel = document.getElementById("weather-select");
        clearNode(weatherSel);
        for (const w of (sceneEntry.weatherVariants || [{{ id: "clear-morning", preset: "clear-day" }}])) {{
          const opt = document.createElement("option");
          opt.value = w.id;
          opt.textContent = "天气: " + w.id + " (" + w.preset + ")";
          weatherSel.appendChild(opt);
        }}
        weatherSel.value = state.weatherId;
        weatherSel.addEventListener("change", () => {{
          state.weatherId = weatherSel.value;
          paintNow();
        }});

        const scenWrap = document.getElementById("scenario-buttons");
        clearNode(scenWrap);
        for (const sc of scenarios) {{
          const btn = el("button", sc.id === state.scenarioId ? "active" : "", sc.labelZh);
          btn.type = "button";
          btn.dataset.scenario = sc.id;
          btn.addEventListener("click", () => {{
            state.scenarioId = sc.id;
            for (const b of scenWrap.querySelectorAll("button")) {{
              b.classList.toggle("active", b.dataset.scenario === sc.id);
            }}
            document.getElementById("scenario-desc").textContent = sc.description;
            paintNow();
          }});
          scenWrap.appendChild(btn);
        }}
        if (scenarios[0]) document.getElementById("scenario-desc").textContent = scenarios[0].description;

        document.getElementById("btn-mode-dark").addEventListener("click", () => {{ applySkin("dark"); renderInspector(); }});
        document.getElementById("btn-mode-light").addEventListener("click", () => {{ applySkin("light"); renderInspector(); }});
        document.getElementById("btn-play-toggle").addEventListener("click", () => {{
          state.playing = !state.playing;
          document.getElementById("btn-play-toggle").textContent = state.playing ? "暂停回放" : "继续回放";
        }});
        document.getElementById("timeline-slider").addEventListener("input", (ev) => {{
          state.progress01 = Number(ev.target.value) / 1000;
          paintNow();
        }});
        document.getElementById("btn-emergency").addEventListener("click", () => {{
          state.emergencyUnloaded = !state.emergencyUnloaded;
          paintNow();
        }});
        document.getElementById("btn-pause").addEventListener("click", () => {{
          state.pausedByUser = !state.pausedByUser;
          state.playing = !state.pausedByUser;
          paintNow();
        }});
        document.getElementById("btn-end").addEventListener("click", () => {{
          state.pausedByUser = true;
          state.playing = false;
          paintNow();
        }});
        document.getElementById("tab-detail").addEventListener("click", () => {{ state.inspectorTab = "detail"; renderInspector(); }});
        document.getElementById("tab-about").addEventListener("click", () => {{ state.inspectorTab = "about"; renderInspector(); }});

        for (const [id, key] of [["tint-jersey", "jersey"], ["tint-helmet", "helmet"], ["tint-frame", "frame"], ["tint-pacer", "pacer"]]) {{
          document.getElementById(id).addEventListener("input", (ev) => {{
            state.tints[key] = ev.target.value;
            paintNow();
          }});
        }}
      }}

      function hudRefreshCapHz() {{
        return Math.min(10, Math.max(1, Number((hudEntry.performance && hudEntry.performance.refreshHz) || 10)));
      }}

      function updateFpsCapsule(now) {{
        if (state.firstFrameMs === null) state.firstFrameMs = now;
        state.frameTimestamps.push(now);
        const cutoff = now - 1000;
        while (state.frameTimestamps.length > 0 && state.frameTimestamps[0] < cutoff) {{
          state.frameTimestamps.shift();
        }}
        const capLabel = "HUD <=" + hudRefreshCapHz() + " Hz";
        const warmupElapsed = now - state.firstFrameMs;
        if (warmupElapsed < 350 || state.frameTimestamps.length < 5) {{
          state.measuredFps = null;
          document.getElementById("fps-capsule").textContent = "-- FPS · " + capLabel;
          return;
        }}
        const spanMs = state.frameTimestamps[state.frameTimestamps.length - 1] - state.frameTimestamps[0];
        if (spanMs <= 0) {{
          document.getElementById("fps-capsule").textContent = "-- FPS · " + capLabel;
          return;
        }}
        const fps = Math.round(((state.frameTimestamps.length - 1) * 1000) / spanMs);
        state.measuredFps = fps;
        document.getElementById("fps-capsule").textContent = fps + " FPS · " + capLabel;
      }}

      function paintNow() {{
        const tel = computeReadOnlyTelemetry();
        renderCockpitCanvas(tel);
        renderHud(tel);
        const distM = Math.round(((activeSegment.endDistanceMm || 1500000) / 1000) * state.progress01);
        document.getElementById("clock-readout").textContent =
          formatTelemetryValue("elapsedSec", tel.elapsedSec) + " · " + distM + " m";
      }}

      function tick(now) {{
        const dt = Math.min(0.1, (now - state.lastTickMs) / 1000);
        state.lastTickMs = now;
        updateFpsCapsule(now);
        const tel = computeReadOnlyTelemetry();
        if (state.playing && state.scenarioId === "live") {{
          state.elapsedSec += dt;
          state.progress01 = (state.progress01 + dt * 0.015) % 1.0;
          document.getElementById("timeline-slider").value = String(Math.round(state.progress01 * 1000));
        }}
        const cad = typeof tel.cadenceRpm === "number" ? tel.cadenceRpm : 0;
        state.crankPhaseRad += (cad / 60) * Math.PI * 2 * dt;
        renderCockpitCanvas(tel);

        // Enforce HUD <= refreshHz throttle (default 10Hz = 100ms)
        const intervalMs = 1000 / hudRefreshCapHz();
        if (now - state.lastHudPaintMs >= intervalMs) {{
          state.lastHudPaintMs = now;
          renderHud(tel);
          const distM = Math.round(((activeSegment.endDistanceMm || 1500000) / 1000) * state.progress01);
          document.getElementById("clock-readout").textContent =
            formatTelemetryValue("elapsedSec", tel.elapsedSec) + " · " + distM + " m";
        }}
        requestAnimationFrame(tick);
      }}

      setupControls();
      applySkin("dark");
      renderDomainCards();
      renderInspector();
      document.getElementById("fps-capsule").textContent = "-- FPS · HUD <=" + hudRefreshCapHz() + " Hz";
      paintNow();
      requestAnimationFrame(tick);
    }})();
  </script>
</body>
</html>
"""


def serve_offline_preview(html_content: str, *, host: str = "127.0.0.1", port: int = 8765) -> None:
    """Serve the offline preview page locally with strict zero-network security headers."""
    payload = html_content.encode("utf-8")

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path not in ("/", "/index.html"):
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none';",
            )
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    server = ThreadingHTTPServer((host, port), _Handler)
    actual_port = server.server_address[1]
    print(f"packctl offline preview serving at http://{host}:{actual_port}/ (Ctrl+C to stop)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

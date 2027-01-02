"""Shared constants, objective budgets, whitelists, and rule IDs for packctl."""

from __future__ import annotations

from typing import Dict, FrozenSet, Tuple

MIB = 1024 * 1024

SUPPORTED_HOST_ENGINE_API: Tuple[int, int, int] = (1, 0, 0)
SUPPORTED_HOST_ENGINE_API_STR = "1.0.0"

EXIT_PASS = 0
EXIT_REJECT = 1
EXIT_MISSING_EVIDENCE = 2

# Single-pack compressed / uncompressed size caps in bytes (MiB = 2^20 B)
PACK_SIZE_LIMITS_BYTES: Dict[str, Tuple[int, int]] = {
    "scene": (20 * MIB, 64 * MIB),
    "rider": (8 * MIB, 24 * MIB),
    "skin": (int(0.25 * MIB), 1 * MIB),
    "hud": (int(0.25 * MIB), 1 * MIB),
}

# Hard preflight ceiling before manifest type is known (scene cap + safety margin)
MAX_ARCHIVE_COMPRESSED_BYTES = 20 * MIB
MAX_ARCHIVE_UNCOMPRESSED_BYTES = 64 * MIB
MAX_ARCHIVE_FILES = 1024
MAX_COMPRESSION_RATIO = 100.0

# Domain entry filenames & allowed capabilities
TYPE_ENTRY_MAP: Dict[str, str] = {
    "scene": "scene.json",
    "rider": "rider.json",
    "skin": "skin.json",
    "hud": "hud.json",
}

TYPE_CAPABILITIES_WHITELIST: Dict[str, FrozenSet[str]] = {
    "scene": frozenset({"scene.render.v1", "scene.route.v1"}),
    "rider": frozenset({"rider.render.v1", "rider.avatar.v1"}),
    "skin": frozenset({"skin.tokens.v1"}),
    "hud": frozenset({"hud.read.v1"}),
}

TYPE_CAPABILITIES_WHITELIST_V2: Dict[str, FrozenSet[str]] = {
    "scene": frozenset({"scene.render.v1", "scene.route.v1"}),
    "rider": frozenset({"rider.render.v1", "rider.avatar.v1"}),
    "skin": frozenset({"skin.tokens.v1", "skin.artwork.v2"}),
    "hud": frozenset({"hud.read.v1", "hud.primitives.v2"}),
}

ALLOWED_EXTENSIONS_BY_MEDIA_TYPE: Dict[str, FrozenSet[str]] = {
    "application/json": frozenset({".json"}),
    "image/png": frozenset({".png"}),
    "image/jpeg": frozenset({".jpg", ".jpeg"}),
    "image/webp": frozenset({".webp"}),
    "image/ktx2": frozenset({".ktx2"}),
    "model/gltf-binary": frozenset({".glb"}),
    "text/plain": frozenset({".txt", ".md"}),
    "audio/ogg": frozenset({".ogg"}),
    "audio/wav": frozenset({".wav"}),
}

FORBIDDEN_ARCHIVE_EXTENSIONS: FrozenSet[str] = frozenset(
    {
        ".zip",
        ".tar",
        ".gz",
        ".tgz",
        ".bz2",
        ".xz",
        ".7z",
        ".rar",
        ".zst",
        ".cab",
        ".jar",
        ".apk",
        ".aar",
        ".ipa",
        ".dmg",
        ".iso",
    }
)

FORBIDDEN_EXECUTABLE_OR_FONT_EXTENSIONS: FrozenSet[str] = frozenset(
    {
        ".js",
        ".mjs",
        ".cjs",
        ".ts",
        ".html",
        ".htm",
        ".css",
        ".svg",
        ".wasm",
        ".sh",
        ".bash",
        ".zsh",
        ".py",
        ".rb",
        ".pl",
        ".ps1",
        ".bat",
        ".cmd",
        ".exe",
        ".dll",
        ".so",
        ".dylib",
        ".node",
        ".glsl",
        ".wgsl",
        ".hlsl",
        ".metal",
        ".spv",
        ".ttf",
        ".otf",
        ".woff",
        ".woff2",
        ".eot",
        ".fit",
        ".gpx",
        ".kml",
        ".kmz",
        ".geojson",
        ".shp",
    }
)

# Audited glTF 2.0 extensions whitelist (strictly read-only geometry/material transforms)
AUDITED_GLTF_EXTENSIONS: FrozenSet[str] = frozenset(
    {
        "KHR_mesh_quantization",
        "KHR_materials_unlit",
        "KHR_texture_transform",
    }
)

# Scene limits
SCENE_MAX_TEXTURE_EDGE_PX = 2048
SCENE_MAX_MOBILE_DRAW_CALLS = 200
SCENE_MAX_DECODED_VRAM_BYTES = 128 * MIB
SCENE_TRIANGLE_LIMITS: Dict[str, int] = {
    "mobile-standard": 150_000,
    "mobile-high": 250_000,
}

# Rider limits
RIDER_MAX_DRAW_CALLS = 20
RIDER_MAX_TEXTURE_EDGE_PX = 2048
RIDER_BONE_LIMITS: Dict[str, int] = {
    "standard": 80,
    "high": 120,
}
RIDER_REQUIRED_BONES: FrozenSet[str] = frozenset(
    {
        "pelvis",
        "spine",
        "head",
        "leftArm",
        "leftHand",
        "rightArm",
        "rightHand",
        "leftLeg",
        "leftFoot",
        "rightLeg",
        "rightFoot",
    }
)

# Skin limits
SKIN_MAX_SEMANTIC_KEYS = 128
SKIN_MIN_DESKTOP_TARGET_PX = 36.0
SKIN_MIN_IPADOS_TARGET_PT = 44.0
SKIN_MIN_ANDROID_TARGET_DP = 48.0
SKIN_MIN_PAUSE_END_SPACING_DP = 12.0
SKIN_MIN_TEXT_CONTRAST = 4.5
SKIN_MIN_NONTEXT_CONTRAST = 3.0
SKIN_V2_HERO_ARTWORK_MAX_EDGE_PX = 2048
SKIN_V2_HERO_ARTWORK_MAX_BYTES = int(1.5 * MIB)
SKIN_V2_HERO_MEDIA_TYPES: FrozenSet[str] = frozenset({"image/webp", "image/jpeg"})
SKIN_V2_WITH_ARTWORK_SIZE_LIMITS: Tuple[int, int] = (2 * MIB, 3 * MIB)
SKIN_V2_SCRIM_MIN_STOPS = 2
SKIN_V2_SCRIM_MAX_STOPS = 6

SKIN_PROTECTED_PREFIXES: Tuple[str, ...] = (
    "emergency",
    "unload",
    "safety",
    "pause",
    "longpressend",
    "legal",
    "privacy",
    "terms",
    "brand",
    "logo",
    "login",
    "consent",
    "payment",
    "billing",
    "permission",
    "alert",
    "hud",
    "ble",
)

# HUD limits
HUD_MAX_WIDGETS = 16
HUD_MAX_REFRESH_HZ = 10.0
HUD_MAX_MAIN_THREAD_P95_MS = 1.0
HUD_MAX_LABEL_LENGTH = 32
HUD_MIN_TEXT_CONTRAST = 4.5
HUD_MIN_NONTEXT_CONTRAST = 3.0
HUD_ALLOWED_TELEMETRY_FIELDS: FrozenSet[str] = frozenset(
    {
        "elapsedSec",
        "powerW",
        "heartRateBpm",
        "cadenceRpm",
        "gradePct",
        "progress01",
        "speedKmh",
    }
)
HUD_REQUIRED_TELEMETRY_FIELD = "elapsedSec"

# HUD v0.2 closed primitive whitelists & constraints
HUD_V1_WIDGET_KINDS: FrozenSet[str] = frozenset({"number", "ring", "bar", "label"})
HUD_V2_WIDGET_KINDS: FrozenSet[str] = frozenset(
    {
        "display-number",
        "arc-gauge",
        "diagonal-bar",
        "inclinometer",
        "sparkline",
    }
)
HUD_V2_FALLBACK_KINDS: Dict[str, FrozenSet[str]] = {
    "display-number": frozenset({"number"}),
    "arc-gauge": frozenset({"ring"}),
    "diagonal-bar": frozenset({"bar"}),
    "inclinometer": frozenset({"number"}),
    "sparkline": frozenset({"bar", "number"}),
}
HUD_V2_ALLOWED_BINDS: Dict[str, FrozenSet[str]] = {
    "display-number": HUD_ALLOWED_TELEMETRY_FIELDS,
    "arc-gauge": frozenset({"powerW", "cadenceRpm", "speedKmh"}),
    "diagonal-bar": frozenset({"speedKmh", "powerW", "cadenceRpm", "progress01"}),
    "inclinometer": frozenset({"gradePct"}),
    "sparkline": frozenset({"heartRateBpm", "powerW", "speedKmh"}),
}
HUD_V2_ARC_SWEEP_DEGREES: FrozenSet[int] = frozenset({180, 224, 243, 270})
HUD_V2_ARC_MAX_TICKS = 91
HUD_V2_DIAGONAL_SKEW_RANGE: Tuple[float, float] = (-24.0, 0.0)
HUD_V2_DIAGONAL_SEGMENTS_RANGE: Tuple[int, int] = (8, 32)
HUD_V2_SPARKLINE_SAMPLES_RANGE: Tuple[int, int] = (8, 32)
HUD_V2_SPARKLINE_WINDOW_RANGE: Tuple[float, float] = (30.0, 120.0)
HUD_V2_SPARKLINE_STROKE_RANGE: Tuple[float, float] = (1.5, 3.0)
HUD_V2_SPARKLINE_FILL_ALPHA_RANGE: Tuple[float, float] = (0.0, 0.35)
HUD_V2_DISPLAY_KEYLINE_RANGE: Tuple[float, float] = (0.0, 3.0)

# Four-platform real-device benchmark gates
REQUIRED_OFFICIAL_PLATFORMS: Tuple[str, ...] = ("macos", "windows", "ipados", "android")
DESKTOP_PLATFORMS: FrozenSet[str] = frozenset({"macos", "windows"})
TABLET_PLATFORMS: FrozenSet[str] = frozenset({"ipados", "android"})
DESKTOP_MAX_P95_FRAME_MS = 16.7
TABLET_STEADY_MAX_P95_FRAME_MS = 33.3
TABLET_AUTO_MAX_P95_FRAME_MS = 16.7
MIN_WARMUP_SEC = 60.0
MIN_ROUTE_RUNS = 3

REQUIRED_OFFICIAL_REVIEWS: Tuple[str, ...] = ("geo", "rights", "safety", "design")
TRUSTED_EVIDENCE_ORIGINS: FrozenSet[str] = frozenset(
    {
        "official-curation-registry",
        "hardware-lab-attestation",
        "maintainer-release-ledger",
    }
)

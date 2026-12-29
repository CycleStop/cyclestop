#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RIGSIM_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APPLE_DIR="${RIGSIM_DIR}/apple"

PROFILE="debug"
TARGET_OVERRIDE=""
PLATFORM_MODE="macos"

usage() {
  cat <<'EOF'
Usage: build-core-apple.sh [--debug|--release] [--ios|--ios-sim] [--target <rust-triple>]

Builds librigsim_core.a (+ librigsim_core.dylib on macOS) for Apple targets, runs UniFFI
Swift binding generation on macOS host builds, and populates tools/rigsim/apple/.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release)
      PROFILE="release"
      shift
      ;;
    --debug)
      PROFILE="debug"
      shift
      ;;
    --ios)
      PLATFORM_MODE="ios"
      TARGET_OVERRIDE="aarch64-apple-ios"
      shift
      ;;
    --ios-sim)
      PLATFORM_MODE="ios"
      TARGET_OVERRIDE="aarch64-apple-ios-sim"
      shift
      ;;
    --target)
      if [[ $# -lt 2 ]]; then
        echo "error: --target requires a Rust target triple" >&2
        exit 2
      fi
      TARGET_OVERRIDE="$2"
      if [[ "${TARGET_OVERRIDE}" == *"-apple-ios"* ]]; then
        PLATFORM_MODE="ios"
      fi
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown argument '$1'" >&2
      usage >&2
      exit 2
      ;;
  esac
done

ARCH="$(uname -m)"
case "${ARCH}" in
  arm64|aarch64)
    HOST_TARGET="aarch64-apple-darwin"
    ;;
  x86_64)
    HOST_TARGET="x86_64-apple-darwin"
    ;;
  *)
    echo "error: unsupported macOS architecture '${ARCH}'" >&2
    exit 1
    ;;
esac

RUST_TARGET="${TARGET_OVERRIDE:-${HOST_TARGET}}"
RUSTC_HOST="$(rustc -vV | awk '/^host:/ { print $2 }')"

echo "[rigsim] Building rigsim-core (${PROFILE}, target=${RUST_TARGET})..."
pushd "${RIGSIM_DIR}" >/dev/null

if [[ "${RUST_TARGET}" == "${RUSTC_HOST}" && -z "${TARGET_OVERRIDE}" ]]; then
  if [[ "${PROFILE}" == "release" ]]; then
    cargo build -p rigsim-core --release
  else
    cargo build -p rigsim-core
  fi
  ARTIFACT_DIR="${RIGSIM_DIR}/target/${PROFILE}"
else
  if [[ "${PROFILE}" == "release" ]]; then
    cargo build -p rigsim-core --target "${RUST_TARGET}" --release
  else
    cargo build -p rigsim-core --target "${RUST_TARGET}"
  fi
  ARTIFACT_DIR="${RIGSIM_DIR}/target/${RUST_TARGET}/${PROFILE}"
fi

STATIC_LIB="${ARTIFACT_DIR}/librigsim_core.a"
DYLIB_LIB="${ARTIFACT_DIR}/librigsim_core.dylib"

if [[ ! -f "${STATIC_LIB}" ]]; then
  echo "error: expected static library not found at ${STATIC_LIB}" >&2
  exit 1
fi

if [[ "${PLATFORM_MODE}" == "ios" ]]; then
  popd >/dev/null
  LIBS_DIR="${APPLE_DIR}/Libs/ios"
  mkdir -p "${LIBS_DIR}"
  cp "${STATIC_LIB}" "${LIBS_DIR}/librigsim_core.a"
  printf '%s\n' "${PROFILE}" > "${LIBS_DIR}/.build-profile"
  echo "[rigsim] Done (iOS):"
  echo "  - Static library: ${LIBS_DIR}/librigsim_core.a (${PROFILE})"
  exit 0
fi

if [[ ! -f "${DYLIB_LIB}" ]]; then
  echo "error: expected dynamic library not found at ${DYLIB_LIB}" >&2
  exit 1
fi

GENERATED_DIR="${APPLE_DIR}/Generated"
FFI_INCLUDE_DIR="${APPLE_DIR}/Sources/RigSimCoreFFI/include"
SWIFT_GEN_DIR="${APPLE_DIR}/Sources/RigSimCoreSwift"
LIBS_DIR="${APPLE_DIR}/Libs/macos"

mkdir -p "${GENERATED_DIR}" "${FFI_INCLUDE_DIR}" "${SWIFT_GEN_DIR}" "${LIBS_DIR}"

echo "[rigsim] Generating Swift UniFFI bindings into ${GENERATED_DIR}..."
cargo run -p rigsim-core --features bindgen-cli --bin uniffi-bindgen -- \
  generate \
  --library "${DYLIB_LIB}" \
  --language swift \
  --out-dir "${GENERATED_DIR}"

popd >/dev/null

echo "[rigsim] Installing generated FFI headers, Swift bindings, and static library..."
cp "${GENERATED_DIR}/rigsim_coreFFI.h" "${FFI_INCLUDE_DIR}/rigsim_coreFFI.h"
cp "${GENERATED_DIR}/rigsim_coreFFI.modulemap" "${FFI_INCLUDE_DIR}/module.modulemap"
cp "${GENERATED_DIR}/rigsim_core.swift" "${SWIFT_GEN_DIR}/rigsim_core.swift"
cp "${STATIC_LIB}" "${LIBS_DIR}/librigsim_core.a"
printf '%s\n' "${PROFILE}" > "${LIBS_DIR}/.build-profile"

echo "[rigsim] Done:"
echo "  - Static library: ${LIBS_DIR}/librigsim_core.a (${PROFILE})"
echo "  - C FFI headers:  ${FFI_INCLUDE_DIR}/rigsim_coreFFI.h + module.modulemap"
echo "  - Swift bindings: ${SWIFT_GEN_DIR}/rigsim_core.swift"

#!/usr/bin/env bash
# Reproducible public Gradle 8.10.2 wrapper bootstrapper for apps/android.
# Binary gradle-wrapper.jar is intentionally excluded from the public git tree.
# Generates gradle/wrapper/gradle-wrapper.jar via locally installed `gradle` (>= 8.10.2)
# and verifies the resulting wrapper JAR integrity.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WRAPPER_JAR="$ANDROID_DIR/gradle/wrapper/gradle-wrapper.jar"
GRADLE_VERSION="8.10.2"
EXPECTED_SHA256="2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046"

verify_sha256() {
  local file="$1"
  local actual=""
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  else
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  fi
  echo "gradle-wrapper.jar SHA-256: $actual (Gradle $GRADLE_VERSION reference: $EXPECTED_SHA256)"
  if [ "$actual" != "$EXPECTED_SHA256" ]; then
    echo "ERROR: Refusing unverified Gradle wrapper. Expected SHA-256 $EXPECTED_SHA256." >&2
    exit 1
  fi
}

mkdir -p "$(dirname "$WRAPPER_JAR")"

if [ -f "$WRAPPER_JAR" ]; then
  verify_sha256 "$WRAPPER_JAR"
  exit 0
fi

if ! command -v gradle >/dev/null 2>&1; then
  echo "ERROR: 'gradle' CLI not found. Install Gradle $GRADLE_VERSION or see apps/android/README.md for SHA-256 verified wrapper bootstrap." >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
printf '%s\n' 'rootProject.name = "wrapper-bootstrap"' > "$tmp/settings.gradle"
(cd "$tmp" && gradle --no-daemon wrapper --gradle-version "$GRADLE_VERSION" --distribution-type bin)
candidate="$tmp/gradle/wrapper/gradle-wrapper.jar"
verify_sha256 "$candidate"
cp "$candidate" "$WRAPPER_JAR"

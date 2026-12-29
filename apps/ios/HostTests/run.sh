#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
swift build --package-path Packages/CycleStopCore --scratch-path "$scratch" -j 2
set -- HostTests/SessionProbe.swift
if [ -f HostTests/Upgrade.swift ]; then
    set -- "$@" HostTests/Upgrade.swift -DUPGRADE_PROBE
fi
swiftc -swift-version 6 -parse-as-library -I "$scratch/debug" -L "$scratch/debug" -lCycleStopCore \
    CycleStop/Auth/OAuthSessionManager.swift CycleStop/Data/PendingFitUploadStore.swift \
    CycleStop/Data/CycleKitPreferencesStore.swift CycleStop/Data/OfflineCatalogRepository.swift \
    "$@" -o "$scratch/session-probe"
"$scratch/session-probe"

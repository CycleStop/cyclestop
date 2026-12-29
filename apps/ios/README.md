# CycleStop iPadOS Client

Zero-secret, offline-first SwiftUI + Rust (`CycleKitMobileFFI.xcframework`) iPadOS client supporting the 4-domain Open Asset Pack registries (`SceneRegistry`, `RiderRegistry`, `ThemeRegistry`, `HudRegistry`), system fonts only, and in-process `tools/rigsim/core` virtual FTMS/HR simulation.

## Prerequisites (macOS)

- Xcode 16+ with iOS Simulator runtime
- `xcodegen`
- Rust toolchain (`aarch64-apple-ios-sim` / `aarch64-apple-ios`)
- Node.js 22+ and Python 3.12+

## Zero-Secret Local Build & Simulator Tests

No Apple Team ID, signing certificate, provisioning profile, cloud account, or physical BLE hardware is required.

```bash
# 1. Build Rust CycleKitMobileFFI.xcframework & UniFFI Swift bindings
node scripts/build-ios-native.mjs --locked

# 2. Build demo mobile-3d bundle into an isolated output directory
MOBILE_3D_OUT="$(mktemp -d)"
CYCLESTOP_PACK_MODE=demo npm --prefix apps/desktop run build:mobile-3d -- --outDir "$MOBILE_3D_OUT"

# 3. Sync licenses, validated 4-domain demo packs, and mobile-3d assets
CYCLEKIT_3D_DIST_DIR="$MOBILE_3D_OUT" node scripts/sync-ios-assets.mjs

# 4. Run SwiftPM core tests
(cd apps/ios/Packages/CycleStopCore && swift test --jobs 2)

# 5. Generate Xcode project and run Release iPad Simulator tests (unsigned)
(cd apps/ios && xcodegen generate)
xcodebuild test \
  -project apps/ios/CycleStop.xcodeproj \
  -scheme CycleStop \
  -configuration Release \
  -destination "platform=iOS Simulator,name=iPad Pro 13-inch (M4)" \
  -jobs 2 -parallel-testing-enabled NO \
  ENABLE_TESTABILITY=YES CODE_SIGNING_ALLOWED=NO
```

## 离线访客与社区登录

公开版首次启动使用离线访客和 RigSim。点击登录后由系统授权浏览器发起 PKCE 登录，准入通过才启用云端日程与课程。手动上传 FIT 须明确授权。退出登录清除本机会话并尝试撤销刷新令牌。登录不会切换训练台或加载其他发行版资源。

默认构建使用生产环境。仅开发构建可通过 Swift 编译条件 `COMMUNITY_DEV` 切换环境，例如为上方 xcodebuild 命令追加 `SWIFT_ACTIVE_COMPILATION_CONDITIONS='$(inherited) COMMUNITY_DEV'`，并确认 CycleStopCore 编译命令包含该条件。不要在运行时传入授权端点。

在 macOS 的 `apps/ios` 目录执行 `sh HostTests/run.sh`，通过内存凭据库与 URLProtocol 模拟授权、刷新、撤销、跨账号上传拒绝和限流。测试不需要登录或连接设备。

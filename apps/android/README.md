# CycleStop Android (Open-Source Demo / Offline / RigSim Build)

## Defaults (Zero Secrets, Zero Keystore, Zero Physical BLE Required)

- **Pack mode**: `demo` (4 asset domains / 5 open packs staged via `scripts/prepare_demo_packs.py`, pure Android system fonts, zero bundled `.ttf`/`.otf` fonts)
- **Cloud mode**: `offline` (`NoCloud` guest mode, 0 outbound network requests, explicit browser login enables community sync; FIT upload requires a separate user action)
- **Runtime adapter**: `rigsim` (in-process Rust `tools/rigsim/core` virtual FTMS trainer `rigsim:ftms-trainer-01` + HR strap `rigsim:hr-strap-01`; never falls back to physical BLE)
- **Signing**: Anonymous AGP ephemeral debug keystore inside `GRADLE_USER_HOME` / `ANDROID_USER_HOME`; no personal keystore or signing secrets are required or read.
- **Repositories**: Public Maven repositories only (`google()`, `mavenCentral()`, `gradlePluginPortal()`).
- **Bundled Legal Notices**: `LICENSE`, `NOTICE`, and `THIRD_PARTY_NOTICES.generated.txt` are copied byte-for-byte into APK `assets/licenses/`.

## 社区登录与构建隔离

首次启动使用本地访客和 RigSim。点击登录后打开系统浏览器，使用静态公共客户端与 S256 PKCE。
授权成功后按账号隔离偏好、计划和骑行记录。退出时清除本地凭据并尝试撤销刷新令牌。
`-PcycleStopCommunityDev=true` 仅在构建时选择开发环境，应用 ID 增加 `.dev` 后缀。
两个环境使用同一回调，测试时只安装其中一种。登录不改变资产包、运行时适配器或设备权限。

社区构建无需外部资源目录。可选发行目录在 Gradle 配置前经仓库校验工具验证，
校验失败或模式不一致即停止。请勿启用 Gradle 配置缓存。
私有构建可用 `-PcycleStopOfficialVersionCode=<整数>` 显式提高基线版本号，
或通过 `-PcycleStopMobile3dDir=<目录>` 使用受信任的预构建资源。后者由调用方保证来源。

## Reproducible Gradle Wrapper Bootstrap

Binary `gradle/wrapper/gradle-wrapper.jar` is excluded from the public Git tree. Before running `./gradlew`, bootstrap the Gradle 8.10.2 wrapper using either:

1. Local Gradle CLI:
   ```sh
   ./apps/android/scripts/bootstrap-gradle-wrapper.sh
   ```
2. Official Apache-2.0 Gradle 8.10.2 wrapper JAR pinned by SHA-256:
   - Source: `https://raw.githubusercontent.com/gradle/gradle/v8.10.2/gradle/wrapper/gradle-wrapper.jar`
   - Expected SHA-256: `2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046`

## Build & Test Commands

```sh
# 1. Build Android Rust native library and UniFFI Kotlin bindings
node scripts/build-mobile-native.mjs --locked --abi arm64-v8a

# 2. Run pure JVM unit tests and asset isolation verification (zero emulator, zero physical BLE)
cd apps/android && ./gradlew :app:testDebugUnitTest :app:mergeDebugAssets --max-workers=2

# 3. Assemble anonymous debug APK (zero keystore / zero login)
cd apps/android && ./gradlew :app:assembleDebug --max-workers=2
```

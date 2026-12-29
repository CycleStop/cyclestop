# CycleStop RigSim Apple Host & SwiftUI Console (macOS + iOS/iPadOS)

本目录包含 `CycleStop RigSim` 的 Apple SwiftPM 工程与 iOS/iPadOS XcodeGen 脚手架，通过 UniFFI 静态链接纯 Rust 核心 `rigsim-core`，提供：

- `RigSimCoreFFI`：由构建脚本生成的 C FFI 头文件与 `module.modulemap`
- `RigSimCoreSwift`：由 UniFFI 生成的 Swift 绑定层（静态链接 `librigsim_core.a`）
- `RigSimAppleHost`：可复用的 CoreBluetooth `CBPeripheralManager` 宿主库、`RigSimAppController` 与本地回环 HTTP 控制桥
- `RigSimSharedUI`：macOS 13+ 与 iOS/iPadOS 16+ 共用的极简单屏三段式工程控制台 SwiftUI 视图
- `rigsim-macos-app`：macOS 原生桌面 GUI App（含主窗口与顶部菜单栏 `MenuBarExtra` 快捷广播开关）
- `rigsim-macos-cli`：macOS 真无线 BLE 外设模拟器命令行入口（兼容 M0 全部参数与交互命令）
- `iOSApp/`：基于 XcodeGen 的 iOS / iPadOS 真机工程脚手架（支持前台常亮锁、OLED 暗屏省电遮罩与后台降级提示）
- `RigSimAppleHostTests`：基于 Swift Testing 的 UniFFI 桥接、GATT 过滤、背压队列、本地 HTTP 控制与离线控制台状态测试

## 1. 构建 Rust 核心与 SwiftPM 包

`Generated/`、`Libs/`、`dist/`、`Sources/RigSimCoreFFI/include/` 与 `Sources/RigSimCoreSwift/rigsim_core.swift` 均由构建脚本生成且不提交大体积产物。首次构建或更新 Rust 核心后请先执行：

```bash
# 1. 编译 macOS librigsim_core.a 并生成 Swift UniFFI 绑定（可选 --release）
tools/rigsim/scripts/build-core-apple.sh

# 2. 编译全部 Apple SwiftPM 目标（含 rigsim-macos-app 与 rigsim-macos-cli）
cd tools/rigsim/apple
swift build

# 3. 运行 Swift Testing 单元测试
# 完整 Xcode 环境：
swift test
# 仅安装 CommandLineTools（无完整 Xcode.app）的环境：
swift test -Xswiftc -F -Xswiftc /Library/Developer/CommandLineTools/Library/Developer/Frameworks
```

## 2. 运行 macOS 极简单屏 GUI 与打包 `.app`

```bash
# 方式 A：打包为标准 macOS .app（含 Info.plist 蓝牙权限声明与 ad-hoc 签名，推荐！）
tools/rigsim/scripts/package-macos-app.sh
open "tools/rigsim/apple/dist/CycleStop RigSim.app"

# 方式 B：打包 Release 版本
tools/rigsim/scripts/package-macos-app.sh --release
open "tools/rigsim/apple/dist/CycleStop RigSim.app"

# 方式 C：开发态直接运行 SwiftPM 可执行文件
cd tools/rigsim/apple && swift run rigsim-macos-app
```

> 提示：推荐使用打包后的 `CycleStop RigSim.app` 启动，可稳定绑定独立的 macOS 蓝牙权限身份（`org.cyclestop.rigsim`），并在顶部菜单栏直接查看功率/心率与一键启停广播。

## 3. 构建与运行 iOS / iPadOS 真机 App（XcodeGen）

在安装了完整 Xcode 与 `xcodegen` 的 Mac 上：

```bash
# 1. 先确保已生成 Swift 绑定，再交叉编译 iOS arm64 静态库（需 rustup target add aarch64-apple-ios）
tools/rigsim/scripts/build-core-apple.sh
tools/rigsim/scripts/build-core-apple.sh --ios --release

# 2. 生成 Xcode 工程并打开签名安装到 iPhone / iPad
cd tools/rigsim/apple/iOSApp
xcodegen generate
open RigSimiOS.xcodeproj
```

> 说明：iOS 切后台或锁屏后，系统会将广播 Service UUID 移入 Apple 私有 Overflow Area，导致 Android / Windows 主机无法扫描。控制台内置「前台常亮」与「暗屏省电」按钮，跨端联调请保持前台常亮运行。

## 4. 运行 macOS 真无线 CLI（自动化 / 无头联调）

```bash
# 查看完整命令行参数与交互命令
tools/rigsim/apple/.build/debug/rigsim-macos-cli --help

# 示例：以复合外设 + 迈金严格档启动，并开启 127.0.0.1:17826 HTTP 控制桥
tools/rigsim/apple/.build/debug/rigsim-macos-cli \
  --role composite \
  --profile magene-strict \
  --cadence 90 \
  --hr 140
```

### 本地回环 HTTP 控制桥（默认 `127.0.0.1:17826`）

- `GET /api/v1/health`：健康检查与广播就绪状态
- `GET /api/v1/state`：实时模拟器状态 JSON 快照
- `GET /api/v1/logs?since=0`：增量结构化协议日志 JSON
- `POST /api/v1/cli`：执行交互命令（支持 `{"line":"profile guard4-bad"}` 或纯文本正文）

## 5. CoreBluetooth 平台约束说明

- macOS `bluetoothd` 原生拒绝应用注册 `0x180A`（Device Information Service）与 `0x180F`（Battery Service）；`AppleGattTopologyFilter` 在 macOS 上会预先静默跳过两者，直接洁净注册并广播 FTMS（`0x1826`）/ HRS（`0x180D`）。
- 在 iOS/iPadOS 上，`0x180F`（Battery Service）保留为可选最佳努力服务注册，若被系统拒绝仅记录提示并优雅跳过，不阻塞核心服务就绪与广播。
- 从不手动附加 `0x2902` CCCD 描述符，完全交由 CoreBluetooth 自动管理。

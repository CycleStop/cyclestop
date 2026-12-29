# CycleStop RigSim

**CycleStop RigSim** 是一款面向 **macOS / Android / iOS / Windows** 四端的开源跨平台虚拟蓝牙（BLE）智能功率台与心率带外设模拟器，基于纯 Rust Sans-I/O 协议核心 `rigsim-core` 构建，并通过 UniFFI 桥接至 Apple（SwiftUI）与 Android（Jetpack Compose）原生前端，同时提供 Windows WinRT 与无头 CLI / HTTP+WebSocket 自动化远控入口。

它专为骑行训练软件（如 CycleStop 及其他标准 BLE 骑行客户端）的日常开发联调、协议兼容回归与真机自测打造，无需依赖真实功率台或心率带硬件即可完整复现蓝牙广播发现、GATT 读写/订阅、FTMS ERG/SIM/Resistance 控阻、多传感器并发与异常故障场景。

---

## 四端实测状态矩阵

> 以下矩阵记录截至当前版本的真机无线蓝牙联调验证状态：

| 平台 | 运行形态 | BLE 外设栈 | 实测状态 | 说明 |
| :--- | :--- | :--- | :---: | :--- |
| **macOS** | 原生 SwiftUI 桌面 App（`.app` + 菜单栏快捷控制） / `rigsim-macos-cli` | CoreBluetooth (`CBPeripheralManager`) | **已实测通过** | 已完成广播发现、FTMS/HRS 遥测、ERG/SIM 控阻、剧本时间轴与跨端真机联调 |
| **Android** | 原生 Jetpack Compose 前台服务 App（APK，16 KB ELF 页对齐） | Android `BluetoothGattServer` + `BluetoothLeAdvertiser` | **已实测通过** | 已完成广播发现、GATT 服务、所见即所得功率、剧本可视化时间轴与真机联调 |
| **iOS / iPadOS** | 原生 SwiftUI App（XcodeGen 脚手架，含前台常亮与暗屏省电遮罩） | CoreBluetooth (`CBPeripheralManager`) | **待实测** | 与 macOS 共用 `RigSimAppleHost` 与 `RigSimSharedUI`，待真机签名部署实测 |
| **Windows** | `rigsim-win-cli` 命令行外设宿主（MTA 隔离 + 硬件能力预检） | WinRT `GattServiceProvider` | **待实测** | 已完成编译与核心逻辑单测，待支持 BLE Peripheral 角色的 Windows 真机实测 |

---

## 核心功能

### 1. 蓝牙广播发现与 31 字节安全适配
- 支持自定义广播名，按 UTF-8 字符边界自动截断至 16 字节上限，避免 31 字节传统 BLE 广播包溢出；
- 自动适配各平台广播限制（如 macOS 跳过保留服务、Windows 打印系统适配器实际广播名提示）。

### 2. 多角色 GATT 服务与协议覆盖
支持 6 种外设角色一键切换（`trainer`、`hr`、`composite`、`cps`、`csc`、`fec`）：

| 协议 / 服务 | UUID | 主要特征值与能力 |
| :--- | :--- | :--- |
| **FTMS 智能功率台** | `0x1826` | `0x2ACC` Feature、`0x2AD2` Indoor Bike Data（4Hz 遥测）、`0x2AD3` Training Status、`0x2AD6` 阻力范围、`0x2AD8` 功率范围、`0x2AD9` Control Point（支持 `Request Control` / `Reset` / `ERG` / `Resistance` / `SIM` / `Start` / `Stop` 与 Indication 应答）、`0x2ADA` Status |
| **HRS 心率带** | `0x180D` | `0x2A37` Heart Rate Measurement（1Hz 遥测，支持接触状态位与 RR 间期）、`0x2A38` Body Sensor Location |
| **CPS 功率计** | `0x1818` | `0x2A63` Cycling Power Measurement（含曲柄转数累积）、`0x2A65` Feature |
| **CSC 踏频/速度计** | `0x1816` | `0x2A5B` CSC Measurement（车轮 + 曲柄转数累积）、`0x2A5C` Feature |
| **ANT+ FE-C over BLE** | `6e40fec1-b5a3-f393-e0a9-e50e24dcca9e` | `6e40fec2` TX / `6e40fec3` RX 双向帧收发与功率台控阻 |
| **DIS / BAS 辅助服务** | `0x180A` / `0x180F` | 厂商/型号/固件版本与电量上报（按平台能力优雅降级） |

### 3. 所见即所得骑手功率与物理引擎
- **自由骑行（FreeRide）与坡度模拟（SIM）**：严格输出骑手设定的目标功率（所见即所得），同时由坡度、风速、滚阻与风阻系数真实计算实时速度；
- **ERG 控阻模式**：精准跟随骑行端下发的目标功率，控制台同步展示当前 ERG 覆盖功率徽标；
- **停脚滑行与心率联动**：支持一键停脚（0W / 0rpm）模拟滑行减速，支持手动心率与功率联动动态心率切换。

### 4. 8 档品牌兼容与故障注入预设
内置 8 组一键切换预设，覆盖主流硬件特性与边界异常验证：
- `standard`：标准 FTMS 1.0（0–2000W，步进 1W）
- `magene-strict`：Magene 严格档（50–1500W，步进 5W；控阻前需先发 `0x07 Start`，`Reset` 返回 `0x02`）
- `wahoo-rollr`：Wahoo KICKR ROLLR 档（已运行时重复 `0x07` 返回 `0x04`）
- `tacx-neo`：Tacx NEO 2T 档（默认 200ms 控制点响应延迟）
- `polar-h10`：Polar H10 心率带档（独立 HRS + 接触检测 + RR 间期）
- `guard4-bad`：护栏 #4 异常档（`0x2AD9` 仅暴露 Notify 不含 Indicate）
- `timeout`：控制点超时档（静默丢弃 `0x2AD9` Indication）
- `zombie-silent`：僵尸静默档（维持 BLE 连接但停止遥测推流）

### 5. 剧本可视化时间轴
- 内置 **阶梯爬坡（Ramp）**、**冲刺间歇（Sprint）**、**滑行停脚恢复（Coast）** 与自定义 JSON 步骤剧本，循环驱动功率/踏频/停脚切换且不覆盖骑行端控阻模式；
- macOS 与 Android 控制台均内置**剧本可视化时间轴卡片**，按段展示功率柱状高度、已播/总时长、当前段倒计时、滑行状态与 ERG 覆盖状态。

### 6. 本地回环 HTTP / WebSocket 自动化远控
- `rigsim-cli` 与 `rigsim-macos-cli` 默认在 `127.0.0.1:17826` 暴露纯标准库 HTTP/1.1 + RFC-6455 WebSocket 服务（零外部 Web 框架依赖）；
- 常用接口：`GET /api/v1/health`、`GET /api/v1/state`、`GET /api/v1/logs`、`GET /api/v1/events`（WebSocket 实时推送）、`POST /api/v1/role`、`POST /api/v1/profile`、`POST /api/v1/script`、`POST /api/v1/rider`、`POST /api/v1/faults`、`POST /api/v1/cli`；
- 默认仅监听回环地址，绑定非回环地址时强制要求 `--token <secret>` Bearer 鉴权。

---

## 项目结构

```text
tools/rigsim/
├── Cargo.toml                 # 独立 Rust Workspace（core / cli / windows）
├── Cargo.lock
├── LICENSE-MIT / LICENSE-APACHE
├── README.md                  # 本说明文档
├── core/                      # rigsim-core：纯 Rust Sans-I/O 协议/物理/剧本核心 + UniFFI 导出
│   ├── src/
│   │   ├── engine.rs          # PeripheralEngine 状态机、快照与协议日志
│   │   ├── physics.rs         # 所见即所得骑手功率、速度与心率物理模型
│   │   ├── profiles.rs        # 6 种外设角色与 8 组品牌/故障预设
│   │   ├── script.rs          # 内置与自定义 JSON 踩踏剧本执行器
│   │   ├── protocols/         # FTMS / HRS / CPS / CSC / FE-C / DIS+BAS 编解码
│   │   ├── advertising.rs     # 31B 广播包与 UTF-8 安全名截断
│   │   ├── backpressure.rs    # BLE 通知背压队列逻辑
│   │   ├── faults.rs          # 故障注入开关（延迟/超时/丢包/僵尸静默）
│   │   └── uniffi_api.rs      # UniFFI 跨语言导出接口
│   └── tests/                 # 与 cyclekit-core 黄金编解码一致性校验
├── cli/                       # rigsim-cli：无头模拟器、交互式 CLI 与纯 std HTTP/WS 服务
├── apple/                     # SwiftPM 工程（macOS GUI/CLI + iOS/iPadOS XcodeGen 脚手架）
│   ├── Package.swift
│   ├── README.md              # Apple 端详细开发与运行说明
│   ├── Sources/               # RigSimAppleHost / RigSimSharedUI / RigSimMacApp / RigSimMacCli
│   ├── Tests/                 # Swift Testing 单元测试
│   └── iOSApp/                # iOS / iPadOS 真机 XcodeGen 工程配置
├── android/                   # 独立 Android Gradle 工程（Jetpack Compose + 前台 BLE 服务）
│   └── app/src/               # Kotlin BLE Peripheral Host、前台服务、Compose 控制台与 JVM 单测
├── windows/                   # rigsim-windows：WinRT GattServiceProvider 外设宿主与 CLI
└── scripts/
    ├── build-core-apple.sh    # 编译 macOS / iOS 静态库并生成 Swift UniFFI 绑定
    ├── package-macos-app.sh   # 打包带蓝牙权限声明与 ad-hoc 签名的 macOS .app
    └── build-core-android.mjs # 交叉编译 16 KB 对齐 arm64-v8a .so 并生成 Kotlin UniFFI 绑定
```

---

## 快速上手指南

### 环境前置
- **Rust 工具链**：建议最新稳定版（`Cargo.toml` 使用 Rust 2024 edition）
- **macOS / iOS**：macOS 13+，Swift 6 / Xcode（或 CommandLineTools 运行 macOS CLI 与单测）；iOS 真机另需 `rustup target add aarch64-apple-ios` 与 `xcodegen`
- **Android**：JDK 17、Android SDK（API 35）、NDK r27+、`cargo-ndk`、`rustup target add aarch64-linux-android` 与 Node.js（仅使用内置模块，零第三方 npm 依赖）
- **Windows**：Windows 10/11 + 支持 BLE Peripheral 角色的蓝牙适配器 + MSVC Rust 工具链

### 1. 纯 Rust 核心与无头 CLI（跨平台）

```bash
# 运行全部 Rust 单元测试与黄金协议一致性测试
cargo test --manifest-path tools/rigsim/Cargo.toml

# 启动无头模拟器（默认开启 127.0.0.1:17826 HTTP/WS 远控服务）
cargo run --manifest-path tools/rigsim/Cargo.toml -p rigsim-cli -- \
  --role composite \
  --profile standard \
  --cadence 88 \
  --power 180 \
  --hr 138
```

### 2. macOS 端（已实测通过）

```bash
# 方式 A（推荐）：一键构建核心并打包为标准 .app（含蓝牙 TCC 身份与菜单栏控制）
tools/rigsim/scripts/package-macos-app.sh
open "tools/rigsim/apple/dist/CycleStop RigSim.app"

# 方式 B：生成 Swift 绑定后运行 SwiftPM 单元测试或 CLI
tools/rigsim/scripts/build-core-apple.sh
cd tools/rigsim/apple
swift test
swift run rigsim-macos-cli --role composite --profile magene-strict
```

更多 Apple 端细节（如仅安装 CommandLineTools 时的 `swift test` 参数）参见 [apple/README.md](apple/README.md)。

### 3. Android 端（已实测通过）

```bash
# 1. 交叉编译 arm64-v8a librigsim_core.so（自动校验 16 KB ELF 页对齐）并生成 Kotlin 绑定
node tools/rigsim/scripts/build-core-android.mjs

# 2. 运行 Android JVM 单元测试并构建 Debug APK
cd tools/rigsim/android
./gradlew testDebugUnitTest assembleDebug

# 3. 安装到已连接的 Android 真机（Android 10 / API 29+）
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### 4. iOS / iPadOS 端（待实测）

```bash
# 1. 生成 Swift UniFFI 绑定并交叉编译 iOS arm64 静态库
tools/rigsim/scripts/build-core-apple.sh
tools/rigsim/scripts/build-core-apple.sh --ios --release

# 2. 通过 XcodeGen 生成 Xcode 工程并在真机签名运行
cd tools/rigsim/apple/iOSApp
xcodegen generate
open RigSimiOS.xcodeproj
```

### 5. Windows 端（待实测）

在 Windows 10/11 主机上运行：

```powershell
# 编译并运行 Windows WinRT BLE 外设 CLI（启动时自动执行 IsPeripheralRoleSupported 预检）
cargo run --manifest-path tools/rigsim/Cargo.toml -p rigsim-windows --bin rigsim-win-cli -- `
  --role composite `
  --profile standard `
  --cadence 85 `
  --hr 135
```

---

## 已知平台边界与注意事项

- **macOS 保留服务限制**：macOS `bluetoothd` 禁止应用注册 `0x180A`（DIS）与 `0x180F`（BAS），`AppleGattTopologyFilter` 会静默跳过这两项服务，确保 FTMS/HRS 正常广播；
- **iOS 后台广播限制**：iOS/iPadOS 退到后台或锁屏后，系统会将 Service UUID 移入 Apple 私有 Overflow Area，导致 Android/Windows 扫描端无法发现；真机跨端联调请开启控制台内置的「前台常亮」与「暗屏省电」模式；
- **Windows 广播名限制**：WinRT `GattServiceProvider` 不允许覆盖 BLE 广播 Local Name，始终广播本机蓝牙适配器名 / Windows 主机名，启动横幅会明确打印供扫描端识别；
- **Android 16 KB 页对齐**：构建脚本强制注入 `-Wl,-z,max-page-size=16384` 并调用 NDK `llvm-readelf` 校验全部 `PT_LOAD` 段对齐，满足 Android 15+ 16 KB 页设备要求。

---

## 开源许可与合规说明

- `tools/rigsim/` 当前工作区与子包（`rigsim-core`、`rigsim-cli`、`rigsim-windows` 及对应端侧封装）统一采用 **Apache-2.0** 许可协议（完整许可正文见仓库根目录 [LICENSE](../../LICENSE)，归属与通知见 [NOTICE](../../NOTICE)）；
- 为保持许可连续性，本目录保留历史版本在 **MIT OR Apache-2.0** 双许可下授予的既有许可权利及原始归属（参见历史声明 [LICENSE-MIT](LICENSE-MIT) 与 [LICENSE-APACHE](LICENSE-APACHE)），不撤销历史许可权；
- 核心协议与控制层不依赖外部私有 SDK、云端账号或敏感凭据，可独立构建、测试与离线运行；
- 本工具仅用于开发联调、协议一致性测试与教学演示。

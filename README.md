# CycleStop

**CycleStop** 是一款跨平台室内骑行训练软件开源项目。本仓库以 **Apache License 2.0** 开源核心训练代码、跨平台虚拟蓝牙外设模拟器与开放共创资产规范，供开发者本地编译、协议联调与社区自由共创。

本仓库是客户端代码的唯一上游。我们采用 Public-First Open Core 模式，社区与官方共同维护客户端。官方发行固定一个上游提交，在私有构建环境中加入精品内容、品牌和渠道配置，再签名分发。云端服务、私有装配代码和发行凭据独立维护。

本地训练免费，无账号也可用。需要同步时，你可以在社区自编版中主动登录自己的 CycleStop 账号。云端服务按账号等级、配额及订阅条款提供，部分功能收费。获取 [官方签名版](https://cyclestop.cloud/download) 或查看 [支持渠道](SUPPORT.md)。

---

## 仓库包含内容

1. **四端训练引擎与客户端代码**
   - **纯 Rust 核心引擎**：负责室内骑行物理运动学、训练负荷（负荷）与标准功率 SP 计算、骑行台控阻协议与安全状态机（ERG / FreeRide），以及 FIT 活动记录编码。
   - **桌面与移动端客户端**：覆盖 macOS / Windows 桌面端、Android 与 iOS / iPadOS 端。客户端支持离线本地训练，并承载统一口径的状态展示体系（今日状态、健康、疲劳、长期体能、短期疲劳、状态平衡），与可选云端同步解耦。公开版 v1 仅使用系统字体，不包含私有云端凭据、官方签名配置或私有精品资源。
2. **虚拟蓝牙外设模拟器（`tools/rigsim`）**
   - 同时支持**无硬件模拟**（无头命令行与本地回环 HTTP/WebSocket 控制，适合自动化回归测试）和依托本机蓝牙适配器的**真实 BLE 外设广播**（供跨端设备无线发现与联调）。
   - 支持 FTMS、HRS、CPS、CSC 等标准协议及故障注入预设，开发者无需真实骑行台或心率带硬件，即可验证广播发现、遥测推流与 ERG / FreeRide 控阻流程。
3. **四类开放共创资产规范、校验器与示范包**
   - 提供开放资产规范（Open Asset Pack Spec v0.1）、本地校验工具 `tools/packctl`，以及按 Apache-2.0 授权的原创示范包，覆盖场景、车手与装备、界面皮肤和座舱仪表四类资产。

---

## 三分钟上手

以下体验时间从依赖准备完毕、首次编译结束后算起。首次下载与编译用时取决于网络和设备。

桌面端默认以离线访客身份运行。进程内 RigSim 模拟骑行台和心率带，无需账号、密钥或蓝牙硬件。首次安装工具链和下载公开依赖需要联网。

安装 Node.js 24、Python 3.12、[项目指定的 Rust 工具链](native/rust-toolchain.toml) 和本机 C/C++ 编译器。在仓库根目录检查环境并下载依赖。

```sh
node tools/dev.mjs doctor
node tools/dev.mjs fetch-deps --target rust
node tools/dev.mjs fetch-deps --target desktop
```

依赖就绪后，运行 `node tools/dev.mjs demo --target desktop`。在设备面板选择「一键连接虚拟设备」，再从赛段列表选取 1.5 km 合成短坡，进入发车准备。结束后可在本地查看骑行记录。请勿用未经人工安全验收的控阻改动操作真实骑行台。

### 从模拟骑行到账号同步

1. 先用 RigSim 完成一次短骑，查看历史和 FIT。离线训练期间无需云端连接。
2. 联网后主动选择登录 CycleStop，在系统浏览器核对网站、社区客户端标识和所请求的权限。完成授权后再选择要同步的记录。拒绝授权或登出后仍可本地训练。
3. 登录不会替你连接实体设备。要真骑，请使用支持实体蓝牙且已通过安全验收的构建，手动选择自己的骑行台。先在静止状态检查连接与急卸操作，结束骑行后核对当前账号，再决定是否上传。模拟记录和实骑记录应分开处理。

云端仅供授权用户按服务条款合理使用。请勿共享令牌、批量代登、绕过限流或把公共客户端标识用作官方身份背书。遇到限流请按服务端提示等待。密码、邮箱、注销和付款管理只在官网办理。

如需自动验证，按顺序运行以下命令。最后一步会通过原生模块模拟骑行，检查断连恢复、卸阻与 FIT 文件。

```sh
node tools/dev.mjs ci-offline --target packs
node tools/dev.mjs ci-offline --target desktop
node tools/dev.mjs ci-offline --target rigsim-e2e
```

移动端也依赖上述 Rust 与桌面构建工具。准备好对应平台后，依次执行同一行的两条命令。

| 平台与额外工具 | 下载公开依赖 | 离线验证 |
| --- | --- | --- |
| Android，JDK 17、Android SDK、NDK r27+、cargo-ndk 和 Rust Android arm64 目标 | `node tools/dev.mjs fetch-deps --target android` | `node tools/dev.mjs ci-offline --target android` |
| Apple 芯片 Mac，Xcode、iPad 模拟器、XcodeGen 和 Rust iOS 设备与模拟器 arm64 目标 | `node tools/dev.mjs fetch-deps --target ipad` | `node tools/dev.mjs ci-offline --target ipad` |

---

## Good First Creation

从下列任一目录复制一个示范包，改用自己的包 ID，填写作者、协作者、来源和授权。用 [packctl](tools/packctl/README.md) 执行 `packctl validate <目录>` 和 `packctl preview <目录> --serve`。提交前查阅[资产规范](spec/asset-packs/v0.1/README.md)。

| 入口 | 第一项练习 |
|---|---|
| [场景](content/demo/scene/short-climb) | 调整相对坐标下的坡度和海拔曲线，检查距离一致性 |
| [车手与装备](content/demo/rider/basic) | 为基础装备配色，检查车库和实骑预览 |
| [界面皮肤](content/demo/skin/slate) | 尝试一组新的语义色，检查文字对比度 |
| [座舱仪表](content/demo/hud/minimal) | 调整只读表盘布局，检查断连和窄屏状态 |

## 社区共创与永久署名

CycleStop 将开放资产分为两个区域。

- **社区区（Community Zone）**：欢迎各种画风、配色与创意，不强锁颜色和画风。只要合法合规（无版权、商标或肖像侵权）并守住客观安全与性能底线（纯声明式零脚本、无运行时外部资源拉取、零 BLE 写权限、不破坏急卸/暂停/长按结束安全底栏、满足内存与帧率预算），原则上均可接受。
- **官方精选区（Official Curated Zone）**：规范中注明的官方设计取向仅适用于官方精选区和官方发行包。我们同样欢迎开源协作者向官方区贡献代码、素材和四类资产。
- **全链路永久鸣谢**：经官方审核采纳的作品严禁剥离作者署名。作者与协作者信息会在 `manifest.json`（`author`、`contributors[]`、`homepage`/`repository`、`contributionNote`、`license`、`rights[]`）、客户端选卡与详情页、「关于 / 致谢与贡献者」页、[ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)、[NOTICE](NOTICE) 及发版 Release Notes 中全链路永久保留。

---

## 社区自编版与官方签名版对比

| 维度 | 社区自编版 | 官方签名版 |
| :--- | :--- | :--- |
| **适用人群** | 开发者、协议研究者与社区资产创作者 | 希望开箱即用的广大骑行用户 |
| **核心代码与工具** | 四端训练引擎与客户端、`tools/rigsim`、四类规范与 `tools/packctl` | 完整包含并由官方统一签名维护 |
| **资产与课程** | 四类原创 Apache-2.0 示范包，公开版 v1 仅使用系统字体 | 含官方精品赛段、245 门课程、官方视觉与字体资源 |
| **网络与账号** | 默认离线，可主动登录，账号等级和配额与官方版一致 | 使用同一账号权益，云端权益不授予精品资产再分发权 |
| **身份与支持** | Community Build · Powered by CycleStop Open Core（非官方签名发行版）。构建问题由社区协助 | 官方签名和更新渠道，安装与升级由官方支持 |
| **授权边界** | 代码与指定示范包按 Apache-2.0 授权 | 官方精品资产、商标与签名渠道独立保留，详见 [ASSETS-LICENSE.md](ASSETS-LICENSE.md) 与 [TRADEMARKS.md](TRADEMARKS.md) |

---

## 治理与安全文档

- [LICENSE](LICENSE) — Apache License 2.0 完整许可正文
- [NOTICE](NOTICE) — 版权声明、第三方通知索引与 Apache-2.0 第 4 节适用范围说明
- [THIRD_PARTY_NOTICES.generated.txt](THIRD_PARTY_NOTICES.generated.txt) — 第三方依赖许可与归属汇总（配合随包独立许可文件阅读）
- [TRADEMARKS.md](TRADEMARKS.md) — 商标与防冒充官方身份使用政策
- [ASSETS-LICENSE.md](ASSETS-LICENSE.md) — 四类资产分轨、社区区与官方区规则、第三方兑换包零资金流中立边界
- [CONTRIBUTING.md](CONTRIBUTING.md) — DCO 1.1（`git commit -s`）贡献流程、发版预期与骑行台控阻人工安全验收要求
- [SECURITY.md](SECURITY.md) — 安全漏洞私报流程（`support@cyclestop.cn`）
- [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) — 贡献者与官方区采纳创作者永久鸣谢名录

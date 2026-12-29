# CycleStop 参与贡献指南

欢迎向 **CycleStop** 贡献代码、测试、文档、素材与四类开放共创资产（场景、车手与装备、界面皮肤、座舱仪表）。

## 在公开上游提交改动

客户端通用代码只在 `CycleStop/cyclestop` 维护。请从公开主干创建分支，按 [README](README.md) 本地构建并用 RigSim 完成一次骑行。提交 PR 时写明对应平台、测试命令、结果与未覆盖项。履行下文 DCO 签署要求。

涉及账号或同步的改动请先用合成数据验证登录、取消、登出和账号切换。获准联调后，再用自己的授权账号核验同步。涉及真骑的改动须遵循下文的人工安全验收，记录连接、急卸、结束、FIT 回读与可选同步结果。没有设备或未获授权时，注明待验证，交维护者安排，切勿把模拟结果写作真骑。不要向 CI 提交账号或密钥。

合入时请核对 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md) 与贡献者希望公开的署名。发布维护者固定已复核的上游提交，独立装配并签名。

## 1. 社区区与官方精选区协作原则

- **社区区（Community Zone）**：欢迎各种美术画风与色彩创意，不强锁颜色和画风。只要合法合规、无第三方权利侵权且满足客观硬件与运行安全底线，原则上均可接受。
- **官方精选区（Official Curated Zone）**：规范中的官方设计取向仅适用于官方精选区和官方发行包。我们同样欢迎开源协作者向官方区共享代码、素材与四类资产。
- **全链路永久署名**：经审核采纳进入公开主干或官方精选区的贡献，严禁剥离作者署名。作者信息通过 `manifest.json`（`author`、`contributors[]`、`homepage`/`repository`、`contributionNote`、`license`、`rights[]` 原样继承）、客户端选卡与详情页、「关于 / 致谢与贡献者」页、[ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)、[NOTICE](NOTICE) 及发版 Release Notes 全链路保留。详情见 [ASSETS-LICENSE.md](ASSETS-LICENSE.md) 与 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)。

## 2. DCO 1.1 签署与入站许可

1. **必须签署 DCO 1.1**：每次提交均须使用 `git commit -s` 附加 `Signed-off-by` 声明，表明你同意 [Developer Certificate of Origin 1.1](https://developercertificate.org/) 并确认贡献来源合法、具备提交权。签署姓名与邮箱会随公开提交历史永久展示。
   ```bash
   git commit -s -m "feat: add minimal HUD layout sample"
   ```
2. **与项目一致的入站许可**：提交至本仓库的代码、文档与公开示范资产，默认按 [Apache License 2.0](LICENSE) 作为入站许可合入。
3. **第三方内容须完整留证**：DCO 1.1 不替代第三方权利证明。若提交包含第三方文件，须同步提供来源、版本、原始许可、修改记录与可追溯的权属依据。
4. **独立许可渠道另行处理**：面向独立商业或工坊渠道的独立许可资产包按 [ASSETS-LICENSE.md](ASSETS-LICENSE.md) 执行，不自动同步入公开源码树。

## 3. 提交前自检与术语规范

- **运行本地验证**：提交前运行相关单元测试、类型检查以及 `packctl validate` 资产包校验，确保在本地环境可复现通过。
- **严禁提交敏感与隐私数据**：不得上传真实用户数据、私人反馈、真实设备标识、API 密钥、签名证书、本机个人路径、真实定位轨迹（WGS84 坐标、未脱敏航拍或含位置 EXIF 的图片）以及未经授权的品牌、肖像或字体素材。
- **对外统一术语**：用户可见文案、文档与示例请统一使用以下术语。
  - 负荷指标：`训练负荷` 或 `负荷`
  - 功率指标：`标准功率 SP`
  - 状态指标：`今日状态`、`健康`、`疲劳`、`长期体能`、`短期疲劳`、`状态平衡`
  - 控台模式：`ERG` / `FreeRide`
  - 品牌与支持入口：`CycleStop`、`support@cyclestop.cn`

## 4. 审核流程与安全验收

1. **代码与资产复核**：Pull Request 依次经过自动化编译与测试、依赖和许可检查、资产包规范校验，以及代码、安全与权属复核。
2. **代码合入不等于官方商店发行**：代码或资产合入公开主干，并不等同于自动进入 Apple App Store、Microsoft Store 或 Android 官方商店发行版。官方商店版本由维护方按独立的安全审查、合规校验与发布节奏统一构建签名并上架。
3. **真实骑行台控阻须经人工安全验收**：凡涉及蓝牙协议、骑行台控阻（ERG / FreeRide / 坡度模拟）、紧急卸阻、暂停与长按结束安全底栏、断连恢复或硬件护栏的改动，必须先通过 `tools/rigsim` 模拟器回归，再由维护方完成人工安全验收（Human Safety Gate）后方可合入或启用。切勿对真实设备运行未经验证的控阻序列。

## 5. 联系渠道

- 安全隐患请按 [SECURITY.md](SECURITY.md) 私下报告，切勿公开披露。
- 自编和衍生发行问题请走 [社区支持](SUPPORT.md)。官方区投稿、合作与权属异议可联系 `support@cyclestop.cn`。

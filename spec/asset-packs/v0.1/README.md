# CycleStop Open Asset Pack Specification v0.1

- 规范版本：`0.1.0`（仅接受同一 `0.1.x` 系列且不高于校验器支持的补丁版本）
- 许可协议：本规范文档、JSON Schema 与统一测试向量按 `Apache-2.0` 开放
- 品牌与联系入口：`CycleStop` · `support@cyclestop.cn`

---

## 1. 社区区与官方区分轨原则

CycleStop 开放资产体系明确区分 **社区区（Community Zone）** 与 **官方区（Official Curated Zone）**，**同等欢迎开源协作者向两个分区提交代码、素材与四类资产包**（`scene` / `rider` / `skin` / `hud`）。

| 维度 | 社区区（Community Zone） | 官方区（Official Curated Zone） |
|---|---|---|
| 准入门槛 | 仅校验客观安全、声明式零脚本、防爆内存性能预算、地理与权利/署名凭证完整 | 除全部客观安全与性能门禁外，另须包外受信四端真机性能证据、人工复核签收及官方设计取向对齐 |
| 审美与画风 | **无画风、配色、明暗或视觉审美强限制**；禁止过宽的视觉风格或外观近似禁令 | 官方设计取向（工作台明暗体系、3D 座舱深色基底、训练区间色语义等）**仅约束官方精选区与官方发行包**，供社区参考 |
| 权利与防冒充 | 须无版权/商标/肖像侵权风险，不得冒充官方发行身份、官方认证或官方签名渠道 | 须通过逐文件权利复核与人工签收 |
| 晋升与署名 | 可提交 `targetZone: "official-candidate"` 申请官方区审核 | 审核采纳晋升至官方区时，**严禁剥离作者署名**，须原样保留 `author`、`contributors[]`、`homepage`、`repository`、`contributionNote`、`license`、`rights[]` |

---

## 2. 署名结构与全链路消费契约（锁定）

### 2.1 `manifest.json` 强制署名字段

每个资产包必须在根 `manifest.json` 中提供结构化署名与权利表，且从社区区晋升至官方区、打包或同步发布时必须**原样保留**：

- `author`（必填对象）：`name`（必填）、可选 `id`、`role`、`homepage`（HTTPS）、`repository`（HTTPS）。
- `contributors`（必填数组，个人独立创作时可为空数组 `[]`）：每项含 `name`（必填）、`role`（必填）、可选 `id`、`homepage`、`repository`、`contributionNote`。
- `homepage`（可选 HTTPS URL）：项目或创作者主页。
- `repository`（可选 HTTPS URL）：源码或资产仓库链接。
- `contributionNote`（可选非空字符串，1–500 字符）：贡献说明与鸣谢附注。
- `license`（必填 SPDX 表达式）：整包许可标识，必须属于有据可查的标准 SPDX 许可清单（如 `Apache-2.0`、`MIT`、`CC-BY-4.0`、`CC-BY-NC-4.0`、`CC0-1.0` 等）或 `LicenseRef-<name>` 自定义许可；使用 `LicenseRef-*` 时须通过 `rights[].licenseTextPath` 随包附带非空 UTF-8 许可声明文件。**不强迫非源码树的社区资产统一采用 Apache-2.0**。
- `rights`（必填非空数组）：逐来源权利记录（`id`、`source`、`holder`、`license`、`redistributionScope`、可选 `sourceVersion`、`sourceUrl`、`licenseTextPath`、`proofRef`、`modifications`、`attributionText`）。所有署名、参与者姓名/角色、权利 `holder`、贡献说明与适用 `label` 均禁止纯空白字符串。

### 2.2 四处锁定消费契约

客户端四端与发布流水线消费资产包时，必须按下列契约稳定展示上述元数据，严禁截断抹除或以官方名义覆盖原作者：

| 消费位置 | 必显字段 | 行为约束 |
|---|---|---|
| 资产详情页 / 赛段详情 | `name`、`author.name`、`author.homepage`/`repository`、`contributors[]`、`contributionNote`、`license`、`rights[]` 摘要 | 所有已安装社区包与官方采纳包统一展示完整署名与许可；链接点击遵守平台外链合规策略 |
| 资产选卡（场景 / 车手 / 皮肤 / HUD） | `name`、`author.name`（多人时补 `+{N}` 或合著者简称）、分区标识（来源由宿主索引提供） | 选卡不得隐藏作者行；不得允许包体自标「官方」角标 |
| 独立「关于 / 致谢与贡献者」页 | 汇总所有内置、官方采纳与已启用资产包的 `author`、`contributors[]`、`contributionNote`、`license`、`rights[]` | 与仓库 `ACKNOWLEDGMENTS.md`、`NOTICE` 及 `THIRD_PARTY_NOTICES` 口径一致 |
| 仓库致谢与发版 Release Notes | 晋升官方区或随版本发布的社区包自动从 `manifest.json` 抽取 `author`、`contributors[]`、`contributionNote`、`repository` | 合并或打包流程不得剥离署名元数据 |

---

## 3. 统一封装、校验管线与信任模型

### 3.1 独立 Schema 文件清单

本目录提供五份独立 JSON Schema（Draft 2020-12），以及两份校验/证据契约 Schema：

- `manifest.schema.json`：根清单与署名、文件摘要、能力白名单、权利表约束
- `scene.schema.json`：场景与赛段描述契约
- `rider.schema.json`：车手骨架、车架锚点、装备槽与多车手并发 LOD 契约
- `skin.schema.json`：界面语义 Token、触控热区与受保护区域契约
- `hud.schema.json`：座舱只读遥测仪表与安全顶层护栏契约
- `contracts/official-evidence.schema.json`：包外官方证据包结构契约
- `contracts/trust-ledger.schema.json`：包外受信账本 / 宿主信任锚契约
- `contracts/validation-report.schema.json`：`packctl validate` 输出报告契约

### 3.2 封装与安全边界

1. **单包单域**：一个目录或 ZIP 归档只声明一种类型（`scene` / `rider` / `skin` / `hud`），四类独立安装。
2. **严格 JSON**：固定 UTF-8 编码，禁止重复键、未知字段（`additionalProperties: false`）、`NaN`/`Infinity`、未声明文件和任意扩展名。
3. **版本与隔离**：`schemaVersion` 仅接收 `0.1.x` 且不高于验证器支持的补丁版本；当前支持的宿主 `engineApi` 为 **`1.0.0`**，`manifest.engineApi`（格式 `>=X.Y.Z <A.B.C`）必须满足下界严格小于上界（拒绝倒置或空区间如 `>=3.0.0 <2.0.0`）且包含 `1.0.0`（拒绝不兼容区间如 `>=9.0.0 <10.0.0`）。不支持版本在切换前拒绝并保留上一可用版本；升级另存新版本目录，禁止原地覆写。
4. **能力白名单**：仅允许只读声明能力（`scene.render.v1`、`scene.route.v1`、`rider.render.v1`、`rider.avatar.v1`、`skin.tokens.v1`、`hud.read.v1`），严禁请求网络、脚本、存储路径、BLE、IPC、账户、商业或 ERG/FreeRide 控阻写能力。
5. **逐文件摘要与规范化 `packDigest`**：`files[]` 必须精确覆盖除 `manifest.json` 外的全部文件，逐字节核对 `bytes` 与 `sha256`。`packDigest` 由规范化 `manifest.json`（排序键、紧凑 UTF-8）与按路径排序的 `(path, sha256)` 序列联合计算 `sha256:`，保证同一包在目录与 ZIP 形态下得到完全一致的摘要。
6. **路径与容器安全**：
   - 拒绝绝对路径、Windows 盘符、反斜杠、`..` 路径逃逸、空路径与控制字符。
   - 拒绝符号链接（OS 软链接与 ZIP `S_IFLNK` 条目）、硬链接越界、设备文件与目录条目伪装。
   - 拒绝大小写折叠冲突与 Unicode NFC/NFD 规范化冲突。
   - 拒绝嵌套压缩包（既拦 `.zip`/`.tar`/`.gz`/`.7z`/`.rar`/`.bz2`/`.xz`/`.zst` 等扩展名，也按文件头魔数拦截伪装扩展名的压缩载荷）。
   - 解压前与解压后分别校验压缩体积、解压总体积、单文件体积、文件总数与压缩率上限（防 ZIP 炸弹）。
7. **魔数、格式解析与防自报绕过**：
   - 每个文件须通过魔数校验并与 `mediaType`、扩展名一致，拦截伪装为图片的 HTML/JS/Shell/SVG/可执行脚本。
   - 禁止任何可执行内容：HTML、CSS 规则/选择器、JavaScript、TypeScript、WASM、原生动态库、着色器源码、动态表达式、外部资源 URL、事件回调、SVG 活动内容、JSON 内嵌 Base64 / Data URI。
   - 校验器直接解析实际 PNG / JPEG / WebP / KTX2 文件头与 GLB 二进制块（校验内嵌资源、禁止外部 URI、拒绝未受审扩展），独立计算贴图最长边、解码显存、绘制调用、三角面与骨骼数；**禁止包体通过 JSON 自报低数值绕过真实资源预算**。

### 3.3 包外受信官方证据与信任边界（区分本地结构检查与发布信任）

- **禁止包自证**：官方身份与审核结论由宿主安装索引或包外受信源提供，**严禁在资产包内部自标官方身份或内嵌自证证据**；一旦在包内发现自证字段、自证证据文件，或 `--evidence` / `--trust-ledger` 路径位于包目录内，校验器直接拒绝（退出码 `1`）。
- **严禁仅凭 JSON 自称来源当作实际验收**：外部证据文件 JSON 中的 `trustSource.origin`、`issuerId` 等字段只是**待核验声明**。如果不经独立信任锚核验，任何人均可伪造该 JSON 文件。因此本规范严格区分两层校验：
  1. **本地结构检查（`localStructuralCheckPassed`）**：由 `packctl` 在本地校验外部证据文件的 JSON Schema、与当前 `packDigest` 的绑定关系、四端真机帧耗时与热身/趟次阈值及人工签收状态。**仅通过本地结构检查不构成发布信任或官方验收放行**；未提供独立信任锚时，`--profile official` 一律返回退出码 **`2`（`MISSING_EVIDENCE`，规则 `OFFICIAL_TRUST_ANCHOR_MISSING`）**，报告中明确标记 `trustMode: "local-structural-only"` 与 `releaseTrustVerified: false`。
  2. **发布信任校验（`releaseTrustVerified`）**：须由独立于资产包与证据 JSON 之外、受宿主内置或发布维护方控制的受信账本（`--trust-ledger <trusted-ledger.json>`，生产发布链中对应宿主内置信任根、签名发布索引或受控签发账本）锚定该证据文件的原始字节摘要 `evidenceSha256`、`packDigest`、`issuerId` 与 `recordId`。账本条目失配或证据被篡改一律返回 **`1`（`REJECT`，规则 `OFFICIAL_TRUST_LEDGER_MISMATCH`）**。
- 运行 `packctl validate <pack> --profile official --evidence <external-evidence.json> --trust-ledger <external-trust-ledger.json> --report report.json` 时：
  - 静态/安全/权利/预算校验未通过，或存在自证/篡改/摘要失配/账本失配/软件渲染替代/审查拒绝，返回退出码 **`1`（`REJECT`）**。
  - 包体静态合格，但缺少 `--evidence`、缺少 `--trust-ledger` 信任锚（仅完成本地结构检查）、四端任一平台真机报告缺失或人工复核未完成，返回退出码 **`2`（`MISSING_EVIDENCE`）**。
  - 包体静态合格、包外证据结构与四端/人工门禁全过，**且**经独立 `--trust-ledger` 锚定 `evidenceSha256 + packDigest + issuerId + recordId` 匹配时，返回退出码 **`0`（`PASS`）**（`releaseTrustVerified: true`）。

---

## 4. 四类纯声明式资产规范与单包客观预算

> MiB 按 $2^{20} = 1{,}048{,}576$ 字节计，按单包独立统计。以下预算均为防 4GB 平板 OOM 与保障实时帧率的客观工程护栏，不构成审美限制。

| 类型 | 压缩 / 解压上限 (MiB) | 关键客观工程约束 |
|---|---:|---|
| `scene` | `20 / 64` | 贴图最长边 `<= 2048 px`；移动可见 Draw Calls `<= 200`；单包解码显存估算 `<= 128 MiB`；移动可见三角面分档 `<= 150k`（`mobile-standard`）或 `<= 250k`（`mobile-high`）；服从宿主画布像素预算 |
| `rider` | `8 / 24` | 单人 Draw Calls `<= 20`；骨骼分档 `<= 80`（`standard`）或 `<= 120`（`high`）；6 人并发须具 `>= 1` 级 LOD 或显式允许宿主对非自身车手降级（`allowHostNonSelfDowngrade: true`） |
| `skin` | `0.25 / 1` | 语义键 `<= 128`；零任意字体/脚本/外链/Base64/Data URI/SVG；湿手最小触控热区桌面 `>= 36px`、iPadOS `>= 44pt`、Android `>= 48dp`；暂停与长按结束间距 `>= 12dp` |
| `hud` | `0.25 / 1` | `<= 16` 图元；额外主线程 `p95 <= 1 ms`；刷新节流 `<= 10 Hz`；零 `blur`/`backdrop-filter`/模糊阴影/全屏离屏滤镜；强制 `tabular-nums` 与零模糊半透深色底托 `scrim` |

### 4.1 Scene Pack（`scene.json`）

1. **坐标系与路线数学**：
   - 局部右手坐标系，Y 轴向上，起点归零（`startDistanceMm == 0`），沿路里程严格单调递增。
   - 样本精度：`distanceMm`（整毫米）、`elevationMm`（整毫米）、`headingUrad`（整微弧度）、`gradeBps`（整万分比，`1% = 100 bps`）。
   - 校验器重算总里程、总爬升、逐段坡度与环线闭环误差，超容差直接拒绝；支持反向路线时同步校验反向门序与合法性。
   - 地标按沿路里程与横向偏移声明；天气变体仅选择受信预设（`modifiesPhysics: false`），绝不改变骑行物理。
2. **地理合规硬门槛**：
   - 仅允许相对坐标，严禁国界、行政区划、涉密或敏感点位、真实经纬度/WGS84/CRS 地理参考、未脱敏航拍图及可逆定位元数据（含图片 EXIF/XMP/文本块中的 GPS/CRS 字段）。
   - 导出 FIT 须无真实地理位置输出（`fitPositionlessOutput: true`）。相对坐标本身不自动构成合规结论，官方区入库仍须人工复核。

### 4.2 Rider & Gear Pack（`rider.json`）

1. **骨架与车架**：
   - 统一米制（`meter`）、Y 向上、`+Z` 向前。
   - 必须包含全部核心骨骼：`pelvis`、`spine`、`head`、`leftArm`、`leftHand`、`rightArm`、`rightHand`、`leftLeg`、`leftFoot`、`rightLeg`、`rightFoot`。
   - 严格校验单一根节点（`parentIndex == -1`）、索引不越界、无环（DAG）、有限四元数与有效权重范围；非法骨架整包拒绝。
   - 车架必须声明 `saddle`、`stem`、`frontAxle`、`rearAxle`、`crank`、`leftPedal`、`rightPedal` 锚点；`visualWheelRadiusM` 仅作外观，`drivetrainOwnedByHost: true`（传动、轮速、踏频与配速完全由宿主决定）。
2. **装备槽、动画与并发**：
   - 禁止任意动画控制器；缺件按槽安全回退。
   - 6 人并发须至少提供 1 级有效 LOD（且 LOD1 的三角面与 Draw Calls 均严格低于 LOD0），或声明 `allowHostNonSelfDowngrade: true`。

### 4.3 UI Skin / Theme Pack（`skin.json`）

1. **语义 Token 与社区自由度**：
   - 支持 `light` / `dark` 模式与语义键（总量 `<= 128`），颜色仅限 `#RRGGBB`、`#RRGGBBAA` 或受限 `rgba(...)`。
   - **官方设计取向仅作参考**：官方区推荐工作台明暗体系、3D 座舱深色基底与清晰训练区间色语义，但社区区皮肤**可自由创作色彩与明暗风格**，只要满足客观对比度与安全底线即可通过。
2. **硬安全与无障碍底线**：
   - 普通文本与背景对比度 `>= 4.5:1`，非文本大数字/状态强调色/轨道对比度 `>= 3:1`（按 WCAG 2.1 相对亮度计算）。
   - 湿手触控最小热区：桌面 `>= 36px`、iPadOS `>= 44pt`、Android `>= 48dp`；「暂停」与「长按结束」按钮安全间距 `>= 12dp`。
   - 仅限系统字体角色（`system-sans` 等），严禁任意字体文件、字体外链、脚本、外部 URL、Base64 / Data URI 内嵌图片与 SVG。
   - 严禁覆盖、隐藏或重定义受保护区域：急卸区（Emergency Unload）、安全底栏、暂停/长按结束按钮、法律/隐私/协议、登录同意、支付、品牌标识、系统权限、告警与骑行 HUD。

### 4.4 Cockpit HUD / Instrument Pack（`hud.json`）

1. **纯声明式图元与只读遥测**：
   - 仅允许宿主图元 `number`、`ring`、`bar`、`label` 与受限网格布局，单包图元总数 `<= 16`。
   - 只读遥测白名单严格限定为 7 项：
     - 必选合约字段：`elapsedSec`（必选），与 `powerW`、`heartRateBpm`、`cadenceRpm`、`gradePct`、`progress01` 并列；
     - 可选字段：`speedKmh`。
   - 过期或空值必须显示缺测占位，零值正常显示，时序倒退由宿主丢弃；严禁任何 BLE 写、ERG/FreeRide 控阻指令、原始设备 ID、账户或位置绑定。
   - `label` 图元必须声明宿主截断（`hostTruncate: true`）与非空安全回退（`emptyFallback`），且通过禁词与空安全校验。
2. **零模糊、等宽数字与视口协同**：
   - 强制 `tabularNums: true`，强制零模糊半透深色底托 `scrim`（`blurPx: 0`、`opacity` 在 `[0.35, 0.95]`），文本对比度 `>= 4.5:1`，非文本大数字与轨道对比度 `>= 3:1`。
   - 刷新节流 `<= 10 Hz`，额外主线程 `p95 <= 1 ms`；严格零 `blur`、零 `backdrop-filter`、零模糊阴影、零全屏离屏滤镜。
   - 视口协同：声明 `inputPassthrough: true`，协同顶右工具栏（`respectsTopRightToolbar: true`）、设置抽屉三档自适应（`settingsDrawerMode: "A2+A1"`）与零模糊 FPS 胶囊（`respectsFpsCapsule: true`、`fpsCapsuleBlurPx: 0`）。
   - **安全顶层不可侵犯**：急卸、暂停、长按结束、告警与恢复控件位于独立最高层（`safetyTopLayer`），绝不可隐藏、缩放、遮挡或重绑，HUD 网格单元亦不得越界侵入保留区。

---

## 5. 四端真机性能与验收门禁

官方区合入前须在 macOS、Windows、iPadOS、Android 四端固定基准设备、分辨率、温控状态、图形后端与版本下完成真实骑行测试：

- **测试规程**：先热身 `>= 60 s`，每条路线从起点到终点完整骑行 `>= 3` 次；分别记录静止与动态指标（`p50`/`p95`/`p99` 帧耗时、峰值内存、峰值绘制调用、掉帧、断连与恢复、安全 UI 验证）。
- **帧率与帧耗时红线**：
  - 桌面端（macOS / Windows）：`60 fps`（`dynamicP95FrameMs <= 16.7 ms`）
  - 平板端（iPadOS / Android）稳态保底：`30 fps`（`dynamicP95FrameMs <= 33.3 ms`）
  - 平板端自动档冲击目标：`60 fps`（`dynamicP95FrameMs <= 16.7 ms`）
- **严禁替代**：严禁以 CI 软件渲染（`isSoftwareRenderer: true`）或静止截图（`isStaticScreenshotOnly: true`）替代真实设备骑行验收；性能通过不替代安全与权利人工复核。

---

## 6. 对外术语规范

所有公开文档、资产清单、默认标签与校验提示必须遵守统一公开术语：

- 使用：`训练负荷` / `负荷`、`标准功率 SP`、`今日状态`、`健康`、`疲劳`、`长期体能`、`短期疲劳`、`状态平衡`、`ERG` / `FreeRide`、`CycleStop`、`support@cyclestop.cn`。
- 禁止使用任何内部工程代号、已废止缩写或未核准旧称。

---

## 7. `packctl` CLI 与统一测试向量

```sh
# 社区区校验（支持目录与 ZIP）
packctl validate <pack-dir-or-zip> --profile community --report report.json

# 官方区校验（必须同时提供包外证据与独立受信账本，区分本地结构检查与发布信任）
packctl validate <pack-dir-or-zip> --profile official \
  --evidence external-evidence.json \
  --trust-ledger external-trusted-ledger.json \
  --report report.json

# 预览契约桩（校验后输出结构化预览交接描述）
packctl preview <pack-dir-or-zip> --output preview-contract.json
```

退出码语义：
- `0`：`PASS`（当前 profile 所选阶段全部通过）
- `1`：`REJECT`（结构、安全、摘要、权利、预算、语义或证据合法性被拒绝）
- `2`：`MISSING_EVIDENCE`（包体静态合格，但 `official` profile 缺少包外受信证据、四端真机报告或人工审核签收）

统一正负测试向量索引见 [`vectors/index.json`](vectors/index.json)。

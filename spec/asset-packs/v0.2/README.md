# CycleStop Open Asset Pack Specification v0.2

- 规范版本：`0.2.0`（向下兼容 `0.1.x`；校验器 `packctl` 与三端宿主同时支持 `v0.1` 与 `v0.2`）
- 许可协议：本规范文档、JSON Schema 与统一测试向量按 `Apache-2.0` 开放
- 品牌与联系入口：`CycleStop` · `support@cyclestop.cn`

---

## 1. 演进目标与不变治理原则

`Open Asset Pack Spec v0.2` 在完全兼容 `v0.1` 的基础上，为 **UI 皮肤（`skin`）** 与 **3D 骑行座舱仪表（`hud`）** 引入精简、封闭、纯声明式的视觉表达能力，覆盖工作台建筑美学主视觉衔接以及运动制表、竞技直给数字、运动相机风异形表盘等多元表达，同时**一条不减地继承 `v0.1` 治理与安全铁律**：

1. **两区分轨，社区无审美强锁**：社区区（Community Zone）不做画风、色板或明暗强锁，仅校验客观安全、零脚本、对比度、性能预算与权利署名完整。
2. **官方区永久署名不可剥离**：资产包从社区区晋升至官方精选区时，必须原样保留 `author`、`contributors[]`、`homepage`、`repository`、`contributionNote`、`license`、`rights[]`。
3. **保护面不可覆盖**：急卸区、暂停/长按 2 秒结束、法律与隐私同意、账号支付、品牌告警与骑行安全顶层永远由宿主独占。
4. **统一对外术语**：所有规范、默认文案与校验提示统一使用 `CycleStop`、`训练负荷 / 负荷`、`标准功率 SP`、`ERG / FreeRide`、`赛段 / 场景 / 虚拟赛道`。

---

## 2. `skin.schema.json v0.2` 扩展契约

`skin.json v0.2` 完整保留 `v0.1` 的语义 Token（`<= 128` 键）、WCAG 2.1 对比度（正文 `>= 4.5:1`，强调色 `>= 3.0:1`）、湿手热区（桌面 `>= 36px`、iPadOS `>= 44pt`、Android `>= 48dp`、暂停与结束间距 `>= 12dp`）、系统字体角色与四项保护面声明，并新增两项**可选受控声明式字段**：

| 字段 | 类型与约束 | 安全护栏 |
|---|---|---|
| `heroArtworkRef` | 同包相对路径（`.webp` / `.jpg` / `.jpeg`） | 必须在 `manifest.files[]` 中声明且通过 `SHA-256`、文件头魔数（`image/webp` 或 `image/jpeg`）、无地理 EXIF/XMP/脚本元数据、最长边 `<= 2048 px`、单文件 `<= 1.5 MiB`（`1,572,864` 字节）校验；严禁外链 URL、严禁 Base64 / Data URI、严禁路径逃逸或未声明二进制 |
| `scrimStops` | `{ angleDeg: 0..360, stops: [2..6] }` | 每项停点含 `position`（`0..1`，校验器强制单调非递减）与合法 `#RRGGBB`/`#RRGGBBAA`/`rgba(...)` 颜色，供工作台安全叠字 |

- 能力白名单：`skin` 包在 `v0.2` 中允许请求 `skin.tokens.v1`，使用 `heroArtworkRef` 时可同时声明 `skin.artwork.v2`（严格只读）。
- 体积预算：不含 `heroArtworkRef` 的皮肤包沿用 `0.25 / 1 MiB` 预算；携带受控本地 `heroArtworkRef` 的 `v0.2` 皮肤包上限放宽至压缩 `<= 2 MiB` / 解压 `<= 3 MiB`（仍远低于场景与车手包上限，防移动端 OOM）。

---

## 3. `hud.schema.json v0.2` 五类封闭声明式图元与 7 条不变硬护栏

### 3.1 五类封闭宿主图元（`widget.kind`）

在完全保留 `v0.1` 四类基础图元（`number`、`ring`、`bar`、`label`）的同时，`v0.2` 新增 **5 类纯声明式宿主原生图元**，所有图形均由三端宿主按固定预算原生矢量绘制，**零自定义 SVG 路径注入**：

| `widget.kind` | 允许只读绑定 (`bind`) | 受控声明式参数白名单 | 强制 `v0.1` 回退 (`fallbackKind`) |
|---|---|---|---|
| `display-number` | 全部 7 项白名单遥测字段 | `face`（`upright \| race`）、`fontRole`（`condensed-italic \| metric-bold \| upright \| race`）、`size`（`S \| M \| L`）、`zoneEdge`（`left \| top \| none`）、`headerFillMode`（`none \| solid-gold \| zone-band \| dark-tint`）、`powerCardStyle`（`minimal-dark \| zone-fill-block \| frameless-keyline \| standard`）、`keylinePx`（`0..3`） | `number` |
| `arc-gauge` | `powerW`、`cadenceRpm`、`speedKmh` | `startAngleDeg`（`-360..360`）、`sweepDeg`（白名单 `{180, 224, 243, 270}`）、`ticksStep`（`(0, 200]`）、`tickCount`（`0..91`）、`tickStyle`（`precision-fine \| zone-radial \| wing-blades \| minimal`）、`zoneSegmented`（`bool`）、`targetBracket`（`bool`）、`needleStyle`（`pointer \| wedge \| wing \| dot \| none`） | `ring` |
| `diagonal-bar` | `speedKmh`、`powerW`、`cadenceRpm`、`progress01` | `skewDeg`（`-24..0`）、`segments`（`8..32`）、`scaleMax`（`(0, 2000]`）、`colorRamp`（`speed-spectrum \| power-zone \| cadence-cyan \| warm-gold \| monochrome`） | `bar` |
| `inclinometer` | `gradePct` | `minGrade`（`-25..0`）、`maxGrade`（`0..30`，且 `minGrade < maxGrade`）、`colorScale`（固定 `"climbpro6"`）、`inclinometerStyle`（`road-bike \| aero-horizon \| minimal-bar`）、`showHorizonBike`（`bool`）、`scrimMode`（`radial \| linear \| none`） | `number` |
| `sparkline` | `heartRateBpm`、`powerW`、`speedKmh` | `samples`（`8..32`）、`windowSec`（`30..120`）、`strokeWidthPx`（`1.5..3`）、`fillAlpha`（`0..0.35`）、`zoneColored`（`bool`） | `bar` 或 `number` |

### 3.2 七条不变硬护栏

1. **零主动内容**：纯 JSON 声明，零脚本、零表达式、零外链、零自定义 SVG 路径。
2. **零模糊铁律**：`effects.blurPx === 0`、`backdropFilter === "none"`、`shadowBlurPx === 0`、`offscreenFilter === "none"`、`scrim.blurPx === 0`、`fpsCapsuleBlurPx === 0`。
3. **严格预算**：单包总图元 `<= 16`，刷新节流 `<= 10 Hz`，主线程附加耗时 `p95 <= 1.0 ms`。
4. **强制等宽数字**：`typography.tabularNums === true`。
5. **安全顶层不可侵犯**：`viewportCoordination.safetyTopLayer` 强制 `reserved: true`、`allowHide: false`、`allowRebind: false`、`allowOverlap: false`。
6. **强制绑定 `elapsedSec`**：`telemetryContract.requiredFields` 必须包含 `elapsedSec`，且至少一个图元绑定 `elapsedSec`；断连或过期诚实降级为 `—` 并熄灭指针、光带与波形，零值正常显示。
7. **显式 `v0.1` 回退声明**：每个 `v0.2` 图元必须声明合法 `fallbackKind`，确保旧端拒绝或降级路径无歧义且禁止静默剥离未知字段。

---

## 4. 统一正/负测试向量

见 [`vectors/index.json`](vectors/index.json)，覆盖：
- 正例：`skin-v2-hero-artwork`、`hud-v2-all-primitives`
- 负例：`skin-v2-hero-external-url`、`skin-v2-hero-base64`、`skin-v2-hero-oversized-dim`、`skin-v2-hero-oversized-bytes`、`skin-v2-hero-disguised-script`、`skin-v2-scrim-invalid-stops`、`hud-v2-missing-fallback`、`hud-v2-invalid-sweep-deg`、`hud-v2-invalid-skew-deg`、`hud-v2-blur-violation`、`hud-v2-too-many-widgets`、`hud-v2-forbidden-bind`

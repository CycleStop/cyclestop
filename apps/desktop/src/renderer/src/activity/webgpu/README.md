# 共享骑行场景的 WebGPU 后端

桌面正式骑行、桌面漫游和移动骑行视口按同一份[世界注册表](../worldSceneRegistry.ts)选择渲染器。这里处理 3D 画面与只读姿态。计时、速度、BLE、FIT、订阅和骑行控制均由原有业务负责。车库和大厅预览有各自的生命周期。

## 选择和恢复

1. [routes.ts](routes.ts) 检查路线绑定。表内 11 个世界、两条内置合成坡、无指定场景的沿湖课程可以使用 WebGPU。双向路线检查两个方向。未知世界或坐标不匹配的龙井保留 WebGL2。
2. [adapter.ts](adapter.ts) 在载入节点渲染模块前请求可接受 Compatibility 的硬件适配器。[device.ts](device.ts) 复用这次枚举结果。适配器暴露 `core-features-and-limits` 时显式申请 Core 设备。若申请失败，只在新适配器上重试一次最小特性。拒绝软件适配器和 Three 内部自动替换的后端。实际设备能力、Three 后端和首帧提交都要确认。
3. 兼容档仍由 WebGPU 绘制。它强制低档、DPR 不超过 1、最多 960,000 像素，同时受宿主更小的预算约束。关闭 MSAA、阴影贴图、HDRI 和实时镜面。龙井保留计算粒子，渲染阶段通过顶点属性读取位置和速度，植被用同相风函数，不要求顶点阶段访问存储缓冲。该路径依然需要宿主提供可用的 WebGPU 设备，不能绕过操作系统、WebView 或驱动的限制。
   最小特性请求有时仍会得到完整的 Core 设备。此时同样执行轻量策略。画布的 `data-feature-level` 和 `data-compatibility-mode` 描述实际设备与 Three 后端，`data-restricted-profile` 表示轻量策略是否生效。仅有低画质或开启轻量策略都不足以证明实际设备属于 Compatibility。
4. [恢复策略](recovery.ts) 区分设备绘制错误和不可用。高档或标准档 Core 报告绘制错误时先换画布重试一次受限设备。已是低档、受限设备或此次重试再次失败时，恢复低档 WebGL2 并保持像素、阴影及倒影限制。缺少适配器、设备丢失、其他启动错误和超时直接恢复 WebGL2。恢复延续当前姿态与相机。桌面首帧时限 60 秒，移动 WebGPU 为 60 秒、WebGL2 为 120 秒。后台锁屏与移动暂停期间挂起倒计时。两种后端都失败时桌面交回 2D，移动端交给原生宿主，降至轻量档后仍然失败则保留仪表和骑行控制。
5. `canvas.dataset` 中的 `featureLevel`、`quality`、`resolutionTier`、`isWebGPUBackend` 和实测画布尺寸代表实际渲染状态。`requestedQuality` 与原生上报的 `tier` 表示请求值，两者可能因兼容模式而不同。移动端还可检查 `window.__cyclekitMobile3d.getState()` 的 `renderer`、`ready` 和 `webGpuFallback`。

## 场景边界

| 范围 | 公用实现与特殊处理 |
|---|---|
| [龙井](../longjingWebgpu/README.md) | 北坡地标、南坡原有茶园、风场、飘叶、双向骑行共用一个世界和画布。 |
| [其余世界](worldPass.ts) | 复用原有几何、植被散布、相机、骑手、小队、路线与计时门。节点材质通过 [worldMaterials.ts](worldMaterials.ts) 按材质身份转换。 |
| 崂山 | 保留自动运镜、山海日照、村落和时空隧道。进入骑行前准备专属地标和水面镜像管线。 |
| 赛里木湖、环线、千岛湖 | 使用既有单层水面网格、岸边深度和地形。镜像投影依照 WebGPU 的深度区间裁剪，隐藏车手、队友和水面，异常时恢复绘制目标。 |
| 戒台寺、妙峰山、径山大麓寺、天荒坪、五指山、Alpe d’Huez | 沿用区域造型与地标，按场景转换山体、地表、林冠、草花、石材和风化材质。高山公路按实例组做可见性判断，远处岩石保留低面数轮廓。 |

[rideEngine.ts](rideEngine.ts) 按需加载场景。共用设备、画布预算、预编译和销毁路径。移动端与桌面端共享内容，移动端遵循宿主的像素、热状态和阴影上限。桌面自适应只调整本次骑行的画布尺寸。

赛里木湖南岸需要单独检查 5940 m 的主画面和水面倒影。此处对岸雪山超过默认 6800 m 远裁面，主镜头延长到 24 km。近处的围栏、石块和云杉按组限制可见距离，避免把雪山视距套在细物上。环线沿用通用远裁面。

崂山青山湾的山石与松林在 5250 m 首次进入可见范围。这组顶层物体以 `userData.prepareDuringStartup` 参加管线预编译，编译结束即恢复原显隐。复查时从 5190 m 起连续骑行至少 10 秒，每轮重新进入场景，避免复用已绘制过的管线掩盖首次加载开销。

- 真实赛段使用宿主传来的发车点、桩号、转向进度。保留旧的九标量姿态入口。赛段 0 m 与未提供位置分开处理。
- 课程与自由骑入口带 `projection=distance`，以累计里程恢复当前场景。龙井课程在 5240 m 掉头，真实骑行继续服从宿主的 5280 m 转向点。崂山用 32225 m 到 35 m 的传送窗口，赛里木湖环线按起终点回卷。
- [小队与领骑兔子](../ridePeers.ts) 共享最多五个同伴模型。单人开局时不建同伴资产池。发车已有同伴时一起准备，途中首次加入时在场景外编译后读取最新名单和方向。已载入的 Blender 人物和装备沿用全局缓存，不随当前小队销毁。
- 新增世界时在注册表明确启用后端，补齐节点材质、轻量分支和同机位验证。未知自定义着色器触发可见的失败路径。不能把 GLSL 的 `onBeforeCompile` 直接当作 TSL 效果已经生效的证据。

## 可重复验证

在 `apps/desktop` 执行。下列命令分别验证类型与回归、正式 ActivityPage 的 23 条赛段和默认课程、受限设备，以及龙井双向连续骑行。脚本使用独立 Electron 窗口和模拟遥测，原始数据写在仓库外。各次 GPU 性能采样顺序执行。

```sh
npm run typecheck
npm test -- src/renderer/src/activity/webgpu/ longjingWebgpu sceneStartup src/mobile-3d/ waterAndShoreInvariants
CYCLESTOP_WEBGPU_CASES="$PWD/scripts/webgpu-ride-cases.json" node scripts/longjing-webgpu-ride-smoke.mjs
CYCLESTOP_WEBGPU_COMPAT=1 CYCLESTOP_WEBGPU_CASES="$PWD/scripts/webgpu-ride-cases.json" node scripts/longjing-webgpu-ride-smoke.mjs
CYCLESTOP_WEBGPU_TIMESTAMPS=1 CYCLESTOP_WEBGPU_CASES="$PWD/scripts/webgpu-ride-cases.json" node scripts/longjing-webgpu-ride-smoke.mjs
CYCLESTOP_WEBGPU_FULL=1 node scripts/longjing-webgpu-ride-smoke.mjs
CYCLESTOP_WEBGPU_RECOVERY=1 node scripts/longjing-webgpu-ride-smoke.mjs
CYCLESTOP_WEBGPU_PREVIEW=1 node scripts/longjing-webgpu-ride-smoke.mjs
```

交互试骑可选择 23 条内置赛段及地标，调节速度和踏频，手动换方向或同骑名单。仅兼容档通过拒绝 Core 申请触发真实受限设备。恢复测试在独立窗口发送合成显存错误事件，检查龙井和崂山的两级恢复，不分配超额显存。

清单中每个对象指定 `id`、`backend`、`quality`、`group` 及 `stations`。后端可选 `webgpu`、`compatibility`、`webgl2`，队伍可选 `solo`、`squad`、`pacers`。默认按高档单人 WebGPU 骑行。可另存如下用例执行六人同骑、传送和间隔定位检查。

```json
[
  {
    "id": "csp-synth-alpine-hairpins",
    "group": "squad",
    "stations": [200, {"s": 32178, "seconds": 10, "camera": "auto", "wrap": true}],
    "survey": {"from": 0, "to": 32224, "step": 24}
  }
]
```

`survey` 按桩号重置镜头，六人模式分趟定位以同步同伴。每站记录三次真实绘制的峰值。这项检查用于发现几何超预算。动态骑行另记实际提交的 rAF 帧间隔、P95、P99、最慢桩号、连续慢帧与整帧绘制峰值。绘制峰值含影子、水面镜像、主画面与合成。rAF 仅反映提交节奏，屏幕呈现、GPU 用时和真实骑行需另测。

连续骑行的原始记录中，`startEpochMs + atMs` 给出提交时刻对应的 Unix 毫秒数。复查慢帧时同时观察里程、提交时刻和 20 Hz 输入间隔。只有时间相近的现象不足以定位原因。

清单结果的 `metrics.json` 以 `budget` 单列参考线。设定 `CYCLESTOP_WEBGPU_BUDGET=1` 后，缺少测量、动态窗口中位数低于 58 FPS、P95 超过 20 ms、动态分辨率降档、绘制次数超过 420 或三角面超过 140 万，都会在收集完清单后让进程失败。判断是否满足 M1 高档要求还要核对实际设备、画布尺寸、画质档位和 HUD。

`CYCLESTOP_WEBGPU_TIMESTAMPS=1` 仅在离线验收器启用，设备需要支持 `timestamp-query`。每个连续窗口最多采 60 帧，在窗口结束后一次性读回。单站 JSON 中 `timing.samples` 给出桩号和每个通道的目标尺寸、起始偏移、耗时，单位为毫秒。相同尺寸可能对应多个通道。汇总的 `gpuSpan` 覆盖最早开始到最晚结束，含通道间等待。重叠通道不能直接相加，短通道也可能因时间量化而记录为零。帧率验收须另跑不带探针的清单。

动态站点的 `speedKmh` 默认 35。速览上限 600 km/h，仅用于沿线压力检查。远端同伴有插值延迟，高速速览时即使名单仍有五人，也可能已离开相机视野。正常速度下的同骑和定点几何预算单独核对。用单个动态站点、`group: "squad"` 和用例级 `joinAfterSeconds: 2` 可复现途中首次进队并单列过渡时间。

观景镜头还需检查树冠净空和右下方剖面图。推荐复看南坡引道 0–850 m、北坡牌坊 1990 m 和大麓寺竹林 1608 m。龙井两端的黑白柱分别按颜色合批，同一组不跨掉头区。大麓寺只对按沿线顺序摆放的护栏、立柱按组做视锥裁剪，保留竹林本身的远近切换。

## 移动构建

Android 常规构建从当前工作树生成移动包。仅构建 WebGL2 可用 `-PcyclekitAndroidWebGpu=false`。在 `apps/android` 使用下列命令生成独立调试壳，包名带 `.webgpuhost`。第一条自动选择设备，第二条明确请求兼容设备。安装测试包与产品安装相互独立。

```sh
./gradlew -PcyclekitWebGpuHost=true :app:assembleDebug
./gradlew -PcyclekitWebGpuHost=true -PcyclekitWebGpuCompatibility=true :app:assembleDebug
```

调试壳从 Intent 读取 `segment`、`station`、`tier`、`duration` 和唯一 `runId`。可用 `distanceScenery=true` 将 station 解释为课程累计里程。读取测试壳沙箱的 `files/reports/<runId>.json` 和同名 `.jsonl` 后，执行 `python3 scripts/verify-webgpu-ride.py report.json trace.jsonl --feature-level compatibility` 或指定 `core`。普通产品包不含 `__cyclekitRideProbe`。iPadOS 资源同步和独立构建见 [iOS 开发说明](../../../../../../ios/README.md)。

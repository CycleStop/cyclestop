# `packctl` — CycleStop Open Asset Pack v0.1 独立校验与离线预览 CLI

- 许可协议：`Apache-2.0`
- 运行环境：Python 3.12+，**零外部运行时依赖、零外部构建依赖**（纯标准库实现，支持离线冷构建与独立复现安装）
- 规范来源：`spec/asset-packs/v0.1/`

## 1. 可复现安装与直接运行

### 方式 A：离线安装到虚拟环境（推荐）

```sh
python3.12 -m venv .venv-packctl
.venv-packctl/bin/python -m pip install --no-build-isolation --no-deps ./tools/packctl
.venv-packctl/bin/packctl --version
```

开发模式可编辑安装：

```sh
.venv-packctl/bin/python -m pip install --no-build-isolation --no-deps -e ./tools/packctl
```

### 方式 B：免安装直接运行

```sh
PYTHONPATH=tools/packctl/src python3.12 -m packctl --version
# 或直接执行包装脚本
./tools/packctl/bin/packctl --version
```

## 2. 命令用法

```sh
# 社区区校验（支持目录和 .zip）
packctl validate <pack> --profile community --report report.json

# 官方区校验（仅提供 --evidence 只做本地结构检查，缺 --trust-ledger 仍返回 2；
# 提供独立受信账本 --trust-ledger 锚定 evidenceSha256 + packDigest 后才构成发布信任并返回 0）
packctl validate <pack> --profile official \
  --evidence external-evidence.json \
  --trust-ledger external-trusted-ledger.json \
  --report report.json

# 预览契约输出（保留 M1-A 向后兼容 JSON 契约，status=stub-contract-ready-for-host-renderer）
packctl preview <pack> --output preview.json

# 生成自包含零网络离线交互预览 HTML（支持目录与 .zip，status=offline-preview-ready；
# 自动以 --demo-root、源码树 content/demo 或 wheel 内置四基础示范包配齐其余三域并校验真实摘要）
packctl preview <pack> --html-out preview.html --output preview.json

# 启动本地零网络离线预览服务（127.0.0.1，status=offline-preview-ready）
packctl preview <pack> --serve --port 8765
```

### 离线预览安全、内置同伴与回放能力

- **纯受信宿主渲染**：资产包仅作为只读声明式 JSON 与已校验图像字节消费，严格 CSP 禁止任何外网请求与包内脚本执行。
- **离线 wheel 自带四基础示范同伴**：wheel 仅打包经逐文件 SHA-256 核验的 4 个基础公开示范包（`scene/short-climb`、`rider/basic`、`skin/slate`、`hud/minimal`，不含可选 `hairpins` 或任何官方私有资产），从仓库外任意 `cwd` 均可配齐其余三域真实同摘要同伴。
- **严禁伪造回退**：若显式指定的 `--demo-root` 或同伴包缺失/损坏，立即报错（退出码 `1`、`status=rejected-before-preview`）且不写出 HTML，绝不回退假摘要。
- **回放时钟全覆盖**：内置正常骑行、零值（`show-zero`）、缺值（`null`）、过期（`stale`）与断连（`disconnected`）五种场景，FPS 胶囊由 `requestAnimationFrame` 时间窗口实测并标注 HUD 刷新上限，实时验证 HUD 投影与最高层安全护栏（急卸 / 暂停 / 长按结束）。

### 退出码语义

- `0`：`PASS` — 所选 profile 全部门禁通过（`official` 模式下已同时完成本地结构检查与独立 `--trust-ledger` 发布信任锚定）
- `1`：`REJECT` — 存在结构、安全、路径、魔数、权利、预算、语义、包自证或账本/摘要失配违规
- `2`：`MISSING_EVIDENCE` — 包体静态校验合格，但 `--profile official` 缺少包外证据、缺少独立受信账本（仅完成本地结构检查，不可作为发布验收）、四端真机基准报告缺失或人工复核待签收

## 3. 执行单元测试

```sh
PYTHONPATH=tools/packctl/src:tools/packctl python3.12 -m unittest discover -s tools/packctl/tests -v
```

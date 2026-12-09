# 3.6.2 发布说明

发布日期：2026-12-09
类型：桌面体验与文档整理（无后端、HTTP API、数据库结构变更）

这一版把界面左上角的 AppMark 定为唯一应用图标，补齐桌面壳的品牌标识与托盘排障入口，
并清理了仓库里的一次性历史文档。**不改后端、不改 `openapi.yaml`、不改数据库结构**，覆盖安装即可。

## 一、应用图标统一

- 左上角 AppMark（青绿渐变圆角底 + 五根信号柱）成为唯一图标来源：重新生成 16–256 多尺寸
  `icon.ico` 与 32 / 128 / 256 PNG，安装包、桌面快捷方式、任务栏、最小化与托盘使用同一张图。
- 新增 `favicon.svg`，浏览器标签页与界面标记一致。
- `make-icon.py` 改为按 AppMark 的几何与配色绘制，换机器可复现；不再维护第二套"深色晶圆"图标。

## 二、顶栏品牌与按钮顺序

- 顶栏左上角图标右侧显示项目名 **SECS Simulator**；窗口窄于 680px 时按响应式规则只留图标。
- 「通用设置」（齿轮）从最前移到主题之后、快捷键之前，顶栏动作顺序调整为：
  消息监控 · 刷新 · 命令面板 ｜ 连接设置 · 主题 · 通用设置 · 快捷键。

## 三、托盘目录入口

托盘右键菜单新增两项，方便现场排障直接取日志与数据：

```
显示窗口
打开日志目录      → <work-dir>\logs（messages.jsonl / audit.jsonl / devices / hosts）
打开数据目录      → <work-dir>（config.db / runtime.db / ready.txt 等）
──────────
退出
```

- 目录不存在时先创建再打开，避免后端尚未写日志时点了没反应。
- 打开方式按平台选择：Windows `explorer`、macOS `open`、Linux `xdg-open`；失败只记 stderr，不影响托盘。
- 原有「显示窗口」「退出」行为不变。

## 四、仓库与文档

- 删除一次性历史材料：`docs/archive/` 与三份一次性评审报告（共 595 个文件，约 65 MB）。
- README 由 662 行精简到 406 行；`docs/README.md` 重写为 guides / adr / reports / examples / reference 五分区索引。
- `AGENTS.md` 同步为「一次性产物不入库」；保留 ADR、指南、发版说明、SML 示例与 SEMI 中文整理。
- 历史材料仍可通过 git 历史追溯；旧发版说明中指向已删材料的链接会失效（发版说明按约定只追加不改写）。

## 五、升级须知

- **无数据库迁移**：`config.db` / `runtime.db` 不需要迁移，旧库直接可用。
- **无 HTTP API 变化**：`openapi.yaml` 未改，端点路径与响应形状不变。
- 图标在构建时嵌入 exe 与安装包，覆盖安装后桌面、任务栏与托盘图标一并更新。
- 托盘两个目录项固定指向本机壳的 work-dir；远程模式下远程服务端的日志不在本机。

## 六、验证

| 项目 | 结果 |
|---|---|
| 后端门禁 `check.ps1` | 9 个模块 `mvn -B test` 全过（930 条用例，0 失败） |
| OpenAPI 契约 | 80 个 path，`$ref` 全部可解析，path 快照一致，注册前缀全覆盖 |
| 前端门禁（tsc + 文案 + Vitest） | 通过；Vitest 66 个文件 / 431 条用例 |
| Mock E2E | 87 passed / 24 skipped |
| 原生链路 `mvn -B -Pnative verify` | 通过：native-image 产出 3.6.2 的 `secs-sim.exe`，`NativeRuntimeIT` 3 条全过 |
| Windows 打包 `package.ps1` | 原生冒烟 READY + `/api/v1/health` 通过，产出 `SECS Simulator_3.6.2_x64-setup.exe` |
| 托盘实测 | 「打开日志目录」打开 `...\SecsSimulator\logs`；「打开数据目录」打开 `...\SecsSimulator` |
| 版本一致性 | 9 个 pom / BuildInfo / 两个 package.json + lock / tauri.conf.json / Cargo.toml + lock 全部 3.6.2 |

产物由 `.github/workflows/release.yml` 在推送 tag `v3.6.2` 后自动构建并挂到同一个 GitHub Release：

| 产物 | 平台 | 前置 |
|---|---|---|
| `SECS Simulator_3.6.2_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-3.6.2-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

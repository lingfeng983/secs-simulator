# 3.8.1 发布说明

发布日期：2026-12-28
类型：测试与质量修复版（仅测试代码变更，无产品功能、HTTP 接口、数据库结构变更）

这一版只修 3.8.0 发布后夜间流水线暴露的两处测试问题：真实后端 E2E 与顶栏改版不同步，
以及 SECS-I 测试里双视角事件等待的竞态。**不改生产代码、不改 `openapi.yaml`、不改数据库结构**，
安装包与 3.8.0 的功能行为一致，覆盖安装即可。

## 一、真实后端 E2E 同步顶栏改版

- 3.8.0 顶栏新增「检查更新」图标按钮与「署名」入口，图标按钮由 7 个变为 8 个；
  帮助按钮无障碍名称由「快捷键帮助」改为「帮助与快捷键」，帮助弹窗名称由「快捷键」改为「帮助」，
  并在快捷键表上方加入当前页情境帮助。
- `scripts/e2e-real/buttons-shell.spec.ts` 同步按钮清单与弹窗选择器：检查更新按钮改按
  `button.update-btn` 定位（文案会随是否发现新版本变化，避免后续发版再次失配），并验证情境帮助文案。

## 二、SECS-I 测试双视角事件等待竞态

- `Secs1OverTcpTest.deviceAndHostExchangeMessagesOverSecs1` 原来只等到任意一条 S1F2 就断言
  设备侧 `in S1F1`；事件总线异步投递、顺序不固定，主机侧 `out S1F2` 可能先于设备侧 `in S1F1`
  到达，导致偶发失败。
- 改为等待设备侧 S1F1/S1F2 与主机侧带 hostId 事件三项全部到齐再断言；事件列表改用
  `CopyOnWriteArrayList`，避免并发写与流式遍历竞争。

## 三、升级须知

- 版本号为 **3.8.1**；**无数据库迁移**，16 处版本同步点已对齐。
- 无接口变更、无配置项变更、无界面行为变化；对已安装的 3.8.0 客户端与 Linux 服务端可直接升级。
- 测试相关修复随仓库发布，不影响运行中的设备/主机行为。

## 四、验证

| 项目 | 结果 |
|---|---|
| 本地 `secs-cli` 及上游模块测试 | `mvn -B -pl secs-cli -am test` 全部通过（含 Checkstyle / SpotBugs） |
| 本地真实后端 E2E | `buttons-shell.spec.ts` 15/15 通过 |
| 前端静态检查 | `npm run lint` 无错误 |
| 版本一致性 | `scripts/check-version.py`：16 个同步点 / 19 个版本声明均为 3.8.1 |
| GitHub Actions（修复提交） | CI、E2E real nightly、Native nightly（Windows + Ubuntu）均通过 |

产物由 `.github/workflows/release.yml` 在推送 tag `v3.8.1` 后自动构建并挂到同一个 GitHub Release：

| 产物 | 平台 | 前置 |
|---|---|---|
| `SECS Simulator_3.8.1_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-3.8.1-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

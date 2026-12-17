# 3.7.0 发布说明

发布日期：2026-12-17
类型：功能版（新增 SECS-I over TCP 会话、主机协议设置、按对象回读磁盘报文历史；配置库 schema v5）

这一版让设备会话与主机实例都能按 **SECS-I over TCP（SEMI E4）** 建链，补齐主机侧协议设置，
并让报文监控按设备/主机对象直接回读磁盘日志、翻到内存环之外；
同时落地超大类拆分、覆盖率基线、静态检查与测试稳定性治理。
**有数据库迁移（`config.db` schema 4 → 5，自动执行）**，升级与回退须知见第五节。

## 一、SECS-I over TCP 会话

- 会话与主机实例新增**协议**选择，取值 `hsms-ss` / `secs1-tcp`：
  - `hsms-ss`（默认，SEMI E37.1）：既有行为不变；
  - `secs1-tcp`（SEMI E4 跑在 TCP 上）：ENQ/EOT/ACK/NAK 握手、10 字节头、244 字节分块与块校验和。
- SECS-I 参数在配置 `session.secs1` 下（缺省即协议层默认）：`master`（默认主站）、`retry`（默认 3 次）、
  `t1` / `t2` / `t4`（缺省用协议层 1 / 15 / 45 秒），`t3` 沿用 `session.timeouts.t3`。
- 设备会话表单新增「协议」下拉；选中 SECS-I 时端口/Device ID 提示与字段标题随之切换，并展开 SECS-I 参数区。
- 运行层连接器由 `HsmsConnector` 抽象为 `SessionConnector`，按协议分派 HSMS-SS 与 SECS-I 实现。
- 会话状态补充 `hasPeer`：区分「从未连上」（未连接）与「连上过后被对端断开」（已连接后被下线）。

配置示例（Schema v7）：

```jsonc
"session": {
  "id": "etch-01", "passive": true, "bindHost": "0.0.0.0", "port": 15730, "deviceId": 10,
  "protocol": "secs1-tcp",
  "secs1": { "master": true, "retry": 3, "t1": 1.0, "t2": 15.0, "t4": 45.0 }
}
```

## 二、主机实例设置与协议

- 新增 `PUT /api/v2/hosts/{hostId}`：保存主机实例的名称、目标地址/端口、Device ID 与协议
  （`protocol` 省略或空白表示不改，兼容旧客户端；未知协议回 `bad-protocol`）。
  只有建链参数（目标地址/端口/Device ID/协议）变化才升设置版本并标记「待生效」，改名称立即生效；
  `POST /api/v2/hosts` 同样支持可选的 `protocol`（缺省 `hsms-ss`）。
- 主机实例的协议存 `config.db` 的 `host.protocol` 列（默认 `hsms-ss`）；SECS-I 专属参数存原本空置的
  `timeouts_json` 列（HSMS 会话不读这一列）。
- 主机列表页新建主机表单与主机总览面板支持选择/编辑协议（总览面板一并展示当前协议）。

## 三、按对象回读报文历史

- 报文日志按**对象**拆分：每台设备一份 `logs/devices/<会话>.jsonl`（设备视角），每台主机一份
  `logs/hosts/<主机实例>.jsonl`（主机视角、带 `perspective:"host"`）；全量仍写 `logs/messages.jsonl`。
- `GET /api/v1/messages` 增强：
  - 新增 `host` 过滤与 `perspective`（`device` / `host`）过滤；`session` 与 `host` 互斥；
  - 新增 `beforeSeq` 同毫秒游标（`before` 同毫秒多条时再按序号切一刀，翻页不漏记录）；
  - `history=1` 直接回读磁盘对象日志（必须指定 `session` 或 `host`），响应带 `hasMore` / `nextBefore` / `nextSeq`。
- 报文监控抽屉：选中的是一台设备或主机时，提供「加载更早日志」按游标从磁盘翻页，
  能翻到内存缓冲（默认 5000 条）之外；SxFy 过滤词会换算成服务端 `stream` / `function` 条件。
- `openapi.yaml`、`README.md` 与 `docs/guides/schema-v7.md` 同步（端点数量仍为 80 个 path）。

## 四、其它修正

- **配置版本回滚**：回滚到历史版本改为强制产生新版本（即使正文与当前逐字节相同也留快照），
  界面回滚时携带当前 `modifiedMs` 做并发保护，避免回滚「看似成功但没升版本」。
- **配置列表 `modifiedMs`**：改取正文的 `updated_at`（与 `If-Match` 校验同一列），
  消除同毫秒下把列表页时间戳带回保存被误判冲突的问题。
- **计划覆盖落库**：删除计划覆盖的落库动作名由 `remove` 修正为 `delete`，与运行态恢复读取口径一致。

## 五、工程质量（无功能变化）

- **超大类拆分**（全部降到 1000 行以下）：`ConfigStore` → `ConfigTextOps`；`HttpApiServer` → `StaticAssets`；
  `HostSimulator` → `HostVariableCatalog` / `HostSmlSender` / `HostCollectorConfigs` / `HostProtocolOpener`；
  前端 `App.tsx` → `commandItems.ts` / `lazyPages.tsx` / `labels.ts` / `state/useMessageFeed.ts`。
- **覆盖率基线**：后端 JaCoCo 0.8.15（随 `mvn test` 生成 `target/site/jacoco/index.html`）；
  前端 `@vitest/coverage-v8` + `npm run test:coverage`；只出报告不设阈值。
- **静态检查（告警模式，不阻断）**：后端 Checkstyle 最小规则集 + SpotBugs（High 阈值）；
  前端 ESLint 9 + typescript-eslint + `react-hooks`；均已接入本地门禁与 CI。
- **协议层补测**：新增 SECS-I 分块/校验/E-bit/往返与 SECS-II 各类型往返等 11 条用例。
- **测试时序治理**：测试里的 `Thread.sleep` 固定等待改为条件轮询（47 处 → 10 处有意延迟）；
  Mock E2E 改为等元素稳定后再量样式；修复真实后端 E2E 跨用例主机种子污染。
- **真实后端 E2E 定时任务**：新增 `.github/workflows/e2e-real-nightly.yml`（每日定时 + 手动触发）。
- **异常处理规范**：`AGENTS.md` 新增 §10「异常处理口径」，并补齐生产代码 2 处空 `catch` 的注释说明。
- **门禁脚本稳健性**：前后端 `check.ps1` 不再把外部命令（mvn / npm / Playwright）写到 stderr 的
  进度与警告当作 PowerShell 终止错误，仅按退出码判定步骤成败。

## 六、升级须知

- **数据库迁移**：`config.db` schema 由 4 升到 5（`host` 表新增 `protocol` 列，默认 `hsms-ss`），
  启动时自动迁移，旧设备配置与主机数据保留；`runtime.db` 无变更。
  **旧版本程序打开 v5 库会拒绝启动**，升级后如需回退请先备份 `config.db`。
- **HTTP API**：新增 `PUT /api/v2/hosts/{hostId}`；`GET /api/v1/messages` 增加可选参数
  （`host` / `perspective` / `beforeSeq` / `history`）。不传新参数的旧调用保持原有行为。
- **默认行为不变**：新建会话与主机默认仍为 `hsms-ss`；已有会话与主机按迁移默认值继续走 HSMS-SS。
- **配置格式**：Schema 仍为 v7，仅新增可选字段 `session.protocol`、`session.secs1` 与 `host.protocol`；
  旧配置无需改写。
- **日志目录**：`logs/devices/` 与 `logs/hosts/` 依旧存在，内容改为按对象视角拆分（方向口径见 README）。

## 七、验证

| 项目 | 结果 |
|---|---|
| 后端门禁 `check.ps1` | 9 个模块 `mvn -B test` 全过（955 条用例，0 失败 0 跳过）；Checkstyle 与 SpotBugs 告警模式随门禁执行 |
| OpenAPI 契约 | 80 个 path，`$ref` 全部可解析，path 快照一致，注册前缀全覆盖 |
| 前端门禁（tsc + ESLint + 文案 + Vitest） | 通过；ESLint 9 warnings / 0 errors；Vitest 68 个文件 / 444 条用例通过 |
| Mock E2E | 87 passed / 24 skipped |
| 覆盖率基线 | 后端 JaCoCo 随 `mvn test` 生成；前端 Statements 37.42%、Branches 75.56%、Functions 46.57%（不设阈值） |
| 真实后端 E2E | `e2e-real-nightly` 定时工作流通过（94 passed）；本次仅版本号与门禁脚本变更 |
| 版本一致性 | 9 个 pom / BuildInfo / 两个 package.json + lock / tauri.conf.json / Cargo.toml + lock 全部 3.7.0 |

产物由 `.github/workflows/release.yml` 在推送 tag `v3.7.0` 后自动构建并挂到同一个 GitHub Release：

| 产物 | 平台 | 前置 |
|---|---|---|
| `SECS Simulator_3.7.0_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-3.7.0-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

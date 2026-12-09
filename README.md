# secs-simulator

SECS/GEM 多单元（multi-unit）设备模拟器。

**一套内核、两种形态**：既可单机一体化运行（Windows 桌面安装包），也可作为 Linux 服务端供远程客户端访问；
两种形态共用同一份内核、同一套 HTTP/SSE API、同一份前端。

---

## 仓库结构

| 目录 | 内容 |
|---|---|
| `secs-simulator-service/` | Java 后端（父 POM + 下表 8 个 Maven 模块）；脚本与工具统一收在 `scripts/`（后端门禁 `check.ps1`、`openapi.yaml` 与契约校验、`tools/host-e2e/` 实机协议探针） |
| `secs-simulator-ui/` | Web 前端（Vite + React + TS）；门禁与探针收在 `scripts/`（`check.ps1`、`build.ps1`、`e2e/` mock 探针、`e2e-real/` 实机探针） |
| `secs-simulator-gui/` | Tauri 2 桌面壳（`src-tauri/`）；`resources/`（原生后端与本地库）由打包脚本填充，不入库 |
| `scripts/` | `package.ps1`（Windows 安装程序）、`package-linux-native.sh`（Linux 服务端包）、`live-backend.ps1`（本机起后端调试）、`verify-trace-flow.mjs`（装包后跑通建链/采集/Trace 的复验脚本） |
| `docs/` | 文档（分区见 [docs/README.md](docs/README.md)；历史材料在 `docs/archive/`） |

## 模块

（均在 `secs-simulator-service/` 下）

| 模块 | 职责 | 依赖约束 |
|---|---|---|
| `secs-json` | 无反射 JSON 读写 | 仅依赖 JDK |
| `secs-protocol` | HSMS-SS / SECS-I / SECS-II / SML / GEM 报文层（**冻结**，极少改动） | 仅依赖 JDK |
| `secs-core` | 领域模型、ID 规划、曲线、值引擎、工艺周期、编排（无 I/O、无 JSON） | 仅依赖 JDK |
| `secs-store` | 持久化层：`config.db`（设备/主机/模板/计划动作/报告/报警/配置版本）与 `runtime.db`（钉值/计划启用态/目录编辑/链路相位/执行台账/周期运行态） | json + sqlite-jdbc |
| `secs-app` | 应用服务：会话、配置、日志、SML 文本层（`app.sml`） | core + json + protocol |
| `secs-api-http` | REST + SSE + JSON 曲线预览 | app + json + `com.sun.net.httpserver` |
| `secs-runtime` | 装配与生命周期：INTEGRATED / SERVER / PROBE；会话的协议实现 | 以上全部 |
| `secs-cli` | 进程入口 `CliMain` 与端到端测试宿主 | runtime |

依赖方向由 `ArchitectureTest` 强制，越界即构建失败。

### 类结构

超过千行的类会拆开——一个类只做一件事，协作对象通过注入拿到自己需要的东西。
拆分后的主要布局：

| 模块 | 拆分后的主要类 |
|---|---|
| `secs-protocol` | `Gem` 按能力域拆成 `GemCommunication` / `GemClock` / `GemRemoteCommand` / `GemEventReport` / `GemError` / `GemTerminal` 六个子接口，`AbstractGem` 组合它们，共享状态在 `GemSupport` |
| `secs-api-http` | `HttpApiServer` 只留路由表与生命周期，按资源域拆成 `SessionHandler` / `ConfigHandler` / `ConfigTemplateHandler` / `DeviceLinkHandler` / `DeviceRuntimeHandler` / `CatalogEditHandler` / `PlanExecutionsHandler` / `PreviewHandler` / `HostSimHandler` / `OpsHandler` / `StreamHandler`，公共部分在 `HttpSupport`，路径常量在 `ApiPaths` |
| `secs-app` | SML 解析与渲染独立成 `app.sml` 包（只做 `Secs2 ↔ 文本`，不含会话状态） |
| `secs-runtime` | `HsmsSessionRuntime` 拆出事件上报（`EventReporter` / `EventScheduler`）、工艺周期（`CycleRunner`）、设备侧 S2 命令处理（`session/HostCommandHandler`）、报文分发（`PrimaryDispatcher`）、采样（`TracePump`）、报警（`AlarmReporter`）、终端消息（`TerminalInbox`）、预览（`PreviewBuilder`）、热生效（`HotReloader`）等协作者；计划执行拆成 `PlanExecutor` + `PlanRuntimeStat` + `PlanActionResolver`，值来源里的钉值在 `PinnedValueSource`，配置分段在 `ConfigSection` / `ConfigSectionGuards` / `ConfigSectionPatcher`；装配由 `RuntimeContext` 门面 + `RuntimeApi`（v1 落地）+ `DeviceV2Delegates` / `HostV2Delegates`（v2 落地）、`HostSimRegistry`（主机实例簿记）、`BurstRunner`（服务端压测）等协作者组成，入口是 `secs-cli` 的 `CliMain` |

## 构建

需要 JDK 25（推荐 GraalVM 25，自带 `native-image`）。

```powershell
$env:JAVA_HOME = '<JDK 25 安装目录>'
cd secs-simulator-service
mvn -B verify
mvn -B -Pnative verify       # 原生镜像 + NativeRuntimeIT（需先构建 secs-simulator-ui/dist）
```

`-Pnative` 会构建原生镜像并在 `verify` 阶段用 failsafe 跑
`NativeRuntimeIT`（API、SSE ticket、HSMS S1F1、S1F3、优雅停机）。
日常门禁不覆盖原生链路；CI 里由夜间任务 `native-nightly.yml` 构建（不在 PR 门禁路径上；夜间失败会红），
发版前仍以本地 `-Pnative verify` 为准。

### 在 IDEA 里跑起来

仓库不再提交 `.run/` 运行配置（已加入 `.gitignore`），按下面的方式手工跑一次即可：

1. IDEA 打开仓库根，导入 `secs-simulator-service/pom.xml`（Maven 项目），Project JDK 选 25；
2. 运行 `secs-cli` 模块的 `com.shimizukenta.secssim.cli.CliMain`，程序参数：

   ```
   --port 5000 --work-dir build/run --web-root ..\secs-simulator-ui\dist
   ```

3. 界面在 `http://127.0.0.1:5000`（固定 5000 是为了对齐 vite 代理），
   或 `npm --prefix secs-simulator-ui run dev` 走代理；
4. 设备列表来自数据库，均为「停止」状态，点「启动」才开始监听 HSMS——
   设备的 SECS 口以各自配置（`session.port`）为准，「新建设备」自动从 5010 起分配。

另有一个调试用脚本 `scripts/live-backend.ps1`：它按
`secs-simulator-service/secs-cli/cp.txt` 拼 classpath（该文件不入库，需要时自行
`mvn -pl secs-cli dependency:build-classpath -Dmdep.outputFile=cp.txt` 生成），
把各模块 `target/classes` 前置后起一个后端，便于复现"改完代码立刻看效果"。

### 本地质量门禁

提交前分别跑两个模块的门禁：

```powershell
powershell -ExecutionPolicy Bypass -File secs-simulator-service/scripts/check.ps1   # mvn test + openapi 契约
powershell -ExecutionPolicy Bypass -File secs-simulator-ui/scripts/check.ps1        # tsc + 文案 + Vitest + Playwright（-SkipE2E 可跳）
```

后端门禁依次执行 `mvn -B test` → `check-openapi.py`（装了 Python 才跑）；
前端门禁依次执行 依赖（缺 `node_modules` 时才 `npm ci`）→ `npx tsc --noEmit`
→ `check-ui-words.ps1` → `npm test` → `npx playwright test`，任一步失败即以该步退出码结束。
需要 JDK 25（`JAVA_HOME` 指向 JDK 25，推荐 GraalVM 25）；Playwright 浏览器先装一次：
`npx playwright install chromium`。

CI（`.github/workflows/ci.yml`）在每次 push/PR 上跑同一组检查：后端测试在
Linux 与 Windows 两个平台矩阵上跑（端口/SO_REUSEADDR 语义不同，单平台绿不算数），
前端跑 `tsc` + 文案门禁 + Vitest + Playwright，另有 openapi 重复键/path 快照、
`.ps1` BOM 与版本一致性契约检查。

## 运行

同一个可执行文件，三种形态：

```powershell
# 一体化（桌面壳调用）：默认监听 0.0.0.0，开放访问（免令牌）
secs-sim --mode=integrated

# 设备存于数据库（config.db），起来后界面里是「停止」状态，点「启动」才监听 HSMS；
# --config 是「导入并立即启动」的显式动作，演示配置仅作测试资产：
secs-sim --mode=integrated --config secs-simulator-service/secs-runtime/src/main/resources/defaults/demo-etch.json

# 同时托管前端（先构建）：浏览器直接打开 READY 行里的 http 地址
secs-simulator-ui\scripts\build.ps1
secs-sim --mode=integrated --web-root secs-simulator-ui/dist

# 服务端：默认监听 0.0.0.0；需要收窄时显式 --bind
# 内部工具不做鉴权，浏览器/脚本直连即可；提供 keystore 时走 HTTPS
secs-sim --mode=server --bind 0.0.0.0 --port 8443 `
    --tls-keystore ./server.p12 --tls-password $env:SECS_TLS_PASSWORD

# 无 TLS 的内网直连
secs-sim --mode=server --port 8080

# keystore 示例：
# keytool -genkeypair -alias secs-sim -keyalg RSA -storetype PKCS12 `
#   -keystore server.p12 -storepass changeit -dname CN=your-host -validity 3650

# 能力探针：开 HSMS 被动端口应答 S1F1，用于现场排障与本地脚本
secs-sim --mode=probe --hsms-port 5000
```

全部参数（`--help` 同源）：

| 参数 | 说明 |
|---|---|
| `--mode <integrated\|server\|probe>` | 运行形态，默认 integrated |
| `--bind <host>` | 绑定地址，默认 `0.0.0.0`（需要收窄时显式 `--bind 127.0.0.1`） |
| `--port <n>` | HTTP 端口，默认 0（系统分配） |
| `--hsms-port <n>` | **仅 probe 模式**的 SECS 监听口，默认 5000（设备会话的 SECS 口一律来自配置，无兜底） |
| `--device-id <n>` | SECS device-id，默认 10（probe / 演示用） |
| `--config <path>` | 把一份设备配置导入数据库并立即启动（显式动作） |
| `--web-root <dir>` | 托管静态前端（与 API 同源） |
| `--work-dir <path>` | 工作目录，默认 `%APPDATA%\SecsSimulator` |
| `--tls-keystore` / `--tls-password` | PKCS#12 keystore 与密码；提供时 API 走 HTTPS |
| `--log-level <error\|info\|debug>` | 日志级别，默认 info（debug 输出报文级细节） |
| `--messages-recent <n>` | 报文历史内存保留条数，默认 5000 |
| `--audit-recent <n>` | 审计历史内存保留条数，默认 1000 |
| `--export-config <dir>` | 把库里的全部设备导出为 `<dir>/<设备名>.json` 后退出（备份通道） |
| `--reset-runtime` | 启动前删除 `runtime.db`（运行态可随时丢弃重建） |
| `--allow-schema-reset` | 无法增量迁移时备份后重建库结构；默认拒绝启动 |
| `--help` | 打印帮助 |

启动后向 stdout 打印一行握手，供桌面壳与脚本读取：

```
READY mode=integrated http=53466 utf8=true sessions=1 hsms=5000 work=C:\Users\...\SecsSimulator
```

`http=` 是界面/API 地址；`sessions=` 是已启动会话数。同时会把 http/端口写进
`<work-dir>/ready.txt`（权限 600，不含任何凭据），供部署脚本读取。

### 访问控制

内部工具定位（[ADR-0018](docs/adr/0018-intranet-open-access.md)）：**不做鉴权、跨域全放行、默认监听 `0.0.0.0`**。
历史上存在过的 `--token` 与 `--auth-users` 已移除，启动参数里再写它们会直接报"未知参数"；
Host 白名单与写请求 Origin 校验也已随 ADR-0018 移除——任意来源的请求都照常处理，
响应统一带 `Access-Control-Allow-Origin: *`。需要收窄监听范围时显式 `--bind`，
请自行用防火墙/网段控制暴露范围。

审计日志仍记录操作主体（直连访问下为 `local`），用于回答"谁在什么时候改了什么"。

**运行时防护**（与跨域无关）：

- **请求截止时间**：单请求默认 120 秒（`-Dsecssim.http.requestTimeoutMs`），到点关闭连接，
  避免慢速正文长期占住请求线程；SSE 长连接由各自的看门狗负责。

## HTTP API

机器可读契约是 [openapi.yaml](secs-simulator-service/scripts/openapi.yaml)（**唯一权威**，改接口必须同步；
重复键、`$ref`、path 清单快照由 `check-openapi.py` 校验）。下表按资源域分组，只列路径与方法。

`v1` 是 2.x 时代的会话域接口，`v2` 是 3.0 起的设备/主机域接口；两者**同时可用**。
界面主体走 v2，但**会话启停/配置目录/运行时编辑以及主机模拟器的采集器仍走 v1**（见
`secs-simulator-ui/src/api/sessions.ts` 与 `hostsim.ts`），不要据此认为 v1 已无人使用。
新增能力只在 v2 增加；v1 保持现状，给脚本与老书签过渡。

### 通用与观测

| 端点 | 说明 |
|---|---|
| `GET /api/v1/health` | 存活、uptime、版本、形态、会话数 |
| `GET /api/v1/overview` | 工作台聚合（设备/主机/报警/报文读数） |
| `POST /api/v1/ticket` | 换取一次性 SSE 票据（30 秒有效、只能用一次） |
| `GET /api/v1/events?ticket=` | SSE 事件流；票据从上一个端点取，`lastEventId` 可增量回放断线期间的帧（窗口滑过时收到 `gap`） |
| `GET/PUT /api/v1/log-level` | 读取 / 运行时切换日志级别（error/info/debug，切换记审计） |
| `GET /api/v1/messages` | 最近报文历史（`session`/`direction`/`limit`/`before` 游标/类型过滤；`format=jsonl` 下载） |
| `GET /api/v1/audit` | 审计记录（`limit` 默认 200、最大 1000；支持 `action`/`actor` 过滤） |
| `GET /api/v1/metrics` | 运行指标：平台线程数、会话数、SSE 连接/待发帧/丢帧数、运行态落库失败累计 |
| `GET /api/v1/preview` | 曲线预览：`session/from/to/buckets`，返回分桶 min/max/avg + `svidTotal`/`truncated` |
| `GET /api/v1/preview.bin` | 同一份预览的 SCSP v1 二进制（小端，固定头 + min/max/avg 双精度） |
| `POST /api/v1/config-preview` | 按配置**草稿文本**算曲线（不落盘、不需要运行中的会话） |
| `POST /api/v1/shutdown` | 优雅停机 |

### 设备：会话与链路

| 端点 | 说明 |
|---|---|
| `GET /api/v1/sessions` | 会话列表（状态 / 设备 / 单元数 / 计数器 / controlState） |
| `POST /api/v1/sessions` | 新建会话，体为 `{"config":"设备.json"}`（201 / 400 / 409） |
| `POST /api/v1/sessions/bulk` | 批量新建会话：一份配置模板 + 数量/前缀/起始端口/device-id（201 / 207 / 400） |
| `POST /api/v1/devices/bulk` | 批量新建设备（一台一份配置）：名字 = 前缀 + 序号，Device ID 恒 0，端口逐台 +1（201 / 409 / 422 / 400） |
| `POST /api/v1/sessions/{id}/reload` | 按配置重载会话（200 / 404 / 409 / 400） |
| `DELETE /api/v1/sessions/{id}` | 断开链路（3.0 起不再移除会话，**兼容别名**） |
| `DELETE /api/v2/devices/{id}` | 销毁会话：释放端口、清运行态；设备实体与配置保留 |
| `GET /api/v2/devices/{id}/link` | 设备链路相位（内存相位优先，缺省回落到 `device_link` 行） |
| `POST/PUT /api/v2/devices/{id}/link/{connect\|disconnect\|reload}` | 只动链路，不动配置与运行态编辑 |
| `POST /api/v2/devices/batch` | 工作台批量动作（启动/停止/重启/删除/同步配置）：逐项结果 + 汇总审计 |
| `GET /api/v2/devices/{id}/config/revisions` | 配置版本历史（回看用） |
| `GET /api/v2/devices/{id}/config/revisions/{n}` | 某一历史版本的完整原文（版本页查看/对比） |
| `POST /api/v2/devices/{id}/config/revert/{n}` | 回滚到该版本：产生新版本、保留全部历史；仍走编译校验与 `If-Match` |

### 设备：运行态

| 端点 | 说明 |
|---|---|
| `GET .../runtime/plans` | 计划列表 + 运行统计（启用态、触发次数、上次触发/跳过原因、下次倒计时） |
| `POST .../runtime/plans` | 运行时新增计划（只落运行时覆盖，不回写配置） |
| `PUT/DELETE .../runtime/plans/{planId}` | 运行时改写 / 删除计划 |
| `POST/PUT .../runtime/plans/{planId}/enabled` | 运行时启停计划并持久化到 `runtime.db` |
| `POST .../runtime/plans/{planId}/step` | 单步试跑（台账 `dry_run=1`，不计触发次数、不推进倒计时） |
| `GET/DELETE .../runtime/executions` | 计划执行台账（新→旧）/ 清空台账 |
| `POST .../runtime/ceid/{ceid}` | 手动触发一次采集事件上报 S6F11（202 / 400 / 404 / 409 / 502） |
| `POST/DELETE .../runtime/alarm/{alid}` | 报警置位 / 清除 S5F1；`text`、`category`（1..7） |
| `GET .../runtime/alarms` | 当前活动报警快照 |
| `POST .../runtime/message` | 手动发送 SML（请求体就是 SML 原文） |
| `PUT/DELETE .../runtime/svids/{svid}/pin` | 钉住一个 SVID 的值（落 `runtime_svid_pin`，重连与重启后恢复）/ 取消钉值 |
| `GET .../cycle` | 工艺周期运行态（当前片号 / 相位 / 进度） |
| `POST .../cycle/start` | 启动工艺周期（锚点 = 此刻，值与片内事件从第 0 片起跑） |
| `POST .../cycle/stop` | 停止工艺周期（值冻结，重启从第 0 片重来） |
| `GET/POST /api/v1/sessions/{id}/burst` | 读压测状态 / 受理一轮主机报文压测（202、忙 409、参数 400） |
| `GET /api/v1/sessions/{id}/alarms` | 当前活动报警（**已废弃**，形状冻结、带 Deprecation/Sunset 头） |
| `GET /api/v1/sessions/{id}/terminal` | 最近 20 条终端消息（S10F3，**已废弃**，无 v2 替代端点） |
| `GET /api/v1/sessions/{id}/catalog` | 设备目录：CEID / RPTID / SVID 的绝对 ID 与语义 |
| `GET/POST/PUT/DELETE .../runtime/catalog/{kind}[/{key}]` | v2 目录：按 `ceid\|report\|svid` 读、运行时增 / 改 / 删条目 |
| `POST /api/v1/sessions/{id}/message` | 手动发送 SML（v1 旧域，等价于 v2 `.../runtime/message`） |
| `GET/POST/PUT /api/v1/sessions/{id}/host-sim*` | 会话级主机模拟（旧域）：连接、发报文、S1F3 采集器 |

### 配置与模板

| 端点 | 说明 |
|---|---|
| `GET /api/v1/configs` | 配置目录列表（文件名 / 字节数 / 修改时间） |
| `POST /api/v1/configs` | 新建配置，体为 `{"name":"设备.json"}`，内容是能直接编译的骨架 |
| `GET /api/v1/configs/{name}` | 读配置**原文**（带 `modifiedMs` 快照） |
| `PUT /api/v1/configs/{name}` | 校验通过后原子落盘，体就是配置原文（支持 `If-Match` 并发保护） |
| `DELETE /api/v1/configs/{name}` | 删除设备（软删，先停掉它的会话） |
| `PUT /api/v1/configs/{name}/sections` | 按段保存配置（分段保存，支持 `If-Match`） |
| `POST /api/v1/configs/{name}/validate` | 只校验不落盘，回 `{"valid":bool,"problems":[...]}` |
| `POST /api/v2/devices/{id}/apply-sections` | 把刚落盘的配置段应用到这台设备（分段生效） |
| `GET/PUT /api/v1/ui/regions` | 设备/主机的区域分组（落 config.db，与设备配置同库备份） |
| `GET /api/v1/config-templates` | 内置设备模板目录（新建设备时的模板清单） |
| `GET/POST /api/v1/templates` | 设备模板列表（内置 + 自定义）/ 新建自定义模板 |
| `GET/PUT/DELETE /api/v1/templates/{id}` | 读原文（内置模板生成一份 `device.json` 副本）/ 更新 / 删除（内置只读） |
| `GET/POST /api/v2/host-templates` | 主机实例模板列表 / 新建或更新 |
| `DELETE /api/v2/host-templates/{templateId}` | 删除主机模板 |
| `GET/POST /api/v2/param-templates` | 参数模板列表 / 新建或更新（模板体先归一化校验再入库） |
| `DELETE /api/v2/param-templates/{templateId}` | 删除参数模板（内置拒绝） |

### 主机

| 端点 | 说明 |
|---|---|
| `GET/POST /api/v2/hosts` | 主机实例列表（主机是与设备无关的独立实体）/ 新建实例 |
| `GET/DELETE /api/v2/hosts/{hostId}` | 单主机状态（相位 / 设置版本 / 收发错误）/ 删除实例 |
| `POST /api/v2/hosts/{hostId}/connect` | 建链 |
| `POST /api/v2/hosts/{hostId}/disconnect` | 只断链（实例与设置保留） |
| `POST /api/v2/hosts/{hostId}/apply` | 使设置生效（按最新设置重连） |
| `POST /api/v2/hosts/{hostId}/send` | 以主机角色发送 SML（等 T3 应答） |
| `GET /api/v2/hosts/{hostId}/messages` | 该实例独立的收发记录（`perspective=host`） |
| `GET/POST /api/v2/hosts/{hostId}/plans` | 该主机的配置区方案（`kind=trace\|collect`，落 `config.db`） |
| `DELETE /api/v2/hosts/{hostId}/plans/{planId}` | 删除一条配置区方案 |
| `POST /api/v2/hosts/{hostId}/variables` | 从目标读取变量目录（S1F11 → S1F12；类型仍需声明） |
| `GET/POST/DELETE /api/v1/host-sims*` | 旧域主机模拟（列表 / 新建 / 断开、发报文、S1F3 采集器、压测） |

**不做鉴权**：所有端点直连可调用，没有令牌/账号/登录，也不会回 401/403。
若启动时给了 `--tls-keystore`，上述 `http://` 地址应换成 `https://`（自签证书需客户端信任）。
`EventSource` 不能设置请求头，所以浏览器先 `POST /api/v1/ticket` 换一张
30 秒、一次性的票据再连 SSE（票据只为解决 EventSource 的限制，不是凭据）。

### 会话生命周期

一个进程不再只装一份配置：可以在运行时新建、关闭、按配置重载会话。

```bash
curl -X POST  -d '{"config":"line1.json"}' \
     http://127.0.0.1:PORT/api/v1/sessions
curl -X POST  http://127.0.0.1:PORT/api/v1/sessions/line1/reload
curl -X POST  http://127.0.0.1:PORT/api/v2/devices/line1/link/reload
```

- **`--work-dir` 就是配置目录**。接口只接受**文件名**，不含任何路径分隔符——
  接口给的是"名字"不是"路径"，否则一次 API 调用就能把服务器上任意 JSON 当配置读进来试。
- **一台设备一份配置文件**：文件名为 `<设备名>.json`；工作台「新建设备」只选模板，
  后端自动生成唯一设备名并写 `<设备名>.json`。模板存放在 `<work-dir>/templates/<模板id>.json`，
  创建时会记下顶层 `"template"` 标记，供侧栏按模板分组。
- **重载先编译再动旧会话**：配置有错时旧会话原样跑着，只返回失败。
  一个手滑的逗号不该让设备凭空消失。
- **配置必须写明端口**（`session.port`，1..65535，无兜底）——设备的 SECS 口以
  数据库配置为准；多个会话各写各的端口，第二个会话不会自动换口。
- 会话列表带 `controlState`：`OFFLINE` / `COMMUNICATING` / `ONLINE`。
  HSMS selected 或 S1F13 后进入 COMMUNICATING，S1F17 接受后 ONLINE，
  S1F15 或主机断开后回到 OFFLINE。这是面向操作的简化模型，不是完整 E5 状态机。
- 3.0 起「断开」与「销毁」是两件事：`link/disconnect` 只断链路（会话、端口、运行态都留着），
  `DELETE /api/v2/devices/{id}` 才释放端口并清运行态；设备实体与配置**永不**被链路操作删除。

### 配置编辑器与分段生效

配置可以在界面上读、改、校验、保存，不必回到命令行改文件。

```bash
curl http://127.0.0.1:PORT/api/v1/configs
curl http://127.0.0.1:PORT/api/v1/configs/line1.json
curl -X POST --data-binary @line1.json \
     http://127.0.0.1:PORT/api/v1/configs/line1.json/validate
curl -X PUT  --data-binary @line1.json \
     http://127.0.0.1:PORT/api/v1/configs/line1.json
```

- **编辑器操作的是原始 JSON 文本**，不做模型往返：`toJson` 只认模型里有的字段，
  手写的额外键会被静默丢掉。一个保存动作悄悄改掉用户的配置，比报错糟糕得多。
  保存时逐字节写回，多写的键、空格和缩进都不会被动过。
- **先校验再落盘**：存一份编译不过的配置等于给下一次启动埋雷。
  校验判据和真实启动路径一致——解析 → 编译设备模型 → 建模板图，
  过了才写盘。校验不过时**原文件一个字节都不动**。
- 写盘是**原子的**（先写临时文件再整体替换）：崩在半路不会留下半截 JSON。
- **分段保存**：界面按「链接 / 结构 / 曲线与变量 / 事件与报告 / 计划」分区编辑，
  `PUT /configs/{name}/sections` 只写回被改的那一段，再 `POST /devices/{id}/apply-sections`
  把这台设备的运行态切到新段——不会因为改一个端口就把整份配置重排。
- **并发保护**：`GET` 返回 `modifiedMs`，`PUT`/分段保存可带 `If-Match`；
  别人先存过就回 409，界面上提示"内容已变化"而不是让人无感覆盖。
- **改配置不会让已在跑的会话自动改变**：会话是启动那一刻把配置读进内存的，
  存完要点「重载」或「应用分段」才生效。
- **模板可以在原文之上做结构化编辑**：曲线、组合模板输出表达式、实例的 SVID 绑定与参数都有表单；
  表单读当前原文解析出的 JSON，改完写回整份文本；原文不是合法 JSON 或 `templates` 形状不对时
  表单会禁用并指出字段路径。**代价**：结构化编辑会把整份文件重排成 2 空格缩进（未知键保留），
  纯文本编辑仍然逐字节保真。

### 报文历史

SSE 只推"现在"。报文除了追加到 `<work-dir>/logs/messages.jsonl`，还会按会话拆成
`logs/devices/<会话>.jsonl`（设备视角）与 `logs/hosts/<会话>.jsonl`（主机视角，方向翻转并带
`perspective:"host"`）——现场排障时直接把对应文件发给设备/主机责任人。
页面刷新或断线后可以在「消息监控」抽屉里点**载入历史**补齐，也可以导出 JSONL。

事件流的每一帧都带 `id:` 序号，服务端保留最近约 200 帧（1 MiB 以内）作为回放窗口。
重连时带上 `lastEventId`（浏览器原生重连则用 `Last-Event-ID` 请求头），断线期间的帧会增量补发，
不必每次重连都全量拉一遍历史；窗口滑过了会先发一帧 `gap`，界面此时才走历史接口兜底。

```bash
# 最近 100 条，按会话与方向过滤
curl 'http://127.0.0.1:PORT/api/v1/messages?session=line1&direction=out&limit=100'

# 直接下载 JSONL
curl -OJ 'http://127.0.0.1:PORT/api/v1/messages?format=jsonl&limit=5000'
```

- 一行一个 JSON 对象，字段与 SSE 事件一致（`sessionId/direction/stream/function/wbit/body/at`）。
- 内存保留最近 **5000** 条（`--messages-recent` 可调）；启动时只回读文件最后 **4 MiB**。
- 写日志失败**不影响设备运行**；此时历史接口回 `503 message-log-unavailable`。
- 每个文件按大小轮转：主文件与按会话拆分的文件各自到 **16 MiB** 后滚成 `.1`，保留 **3** 份历史；
  轮转失败时只报一次并继续追加到当前文件，等文件再涨一段才重试（不会每行都做一次 move）。

### 二进制曲线预览

`GET /api/v1/preview.bin` 与 JSON 预览走同一份计算，只是换成二进制正文：

```bash
curl -o preview.bin \
     'http://127.0.0.1:PORT/api/v1/preview.bin?session=line1&from=0&to=60000&buckets=120'
```

- SCSP v1，小端；48 字节固定头 + 每条序列的 `svid` 与 `min/max/avg` 双精度数组。
- 头部含 `svidTotal` / `seriesCount`，可判断是否截断。
- 完整布局与 Python 读取示例见 [二进制预览格式](docs/guides/preview-binary.md)。

### 手动发送 SML

设备侧可以手动发一条任意 SML 报文，不用等事件计划或主机请求：

```bash
curl -X POST --data-binary @docs/examples/sml/equip/s5f1-example.sml \
     http://127.0.0.1:PORT/api/v2/devices/line1/runtime/message
```

- 请求体就是 SML 原文，不包 JSON。支持 SxFy 头、`W` 位、`L/A/B/BOOLEAN/I*/U*/F*`；
  不支持 JIS8 / UNICODE / 数组简写，解析失败回 **400 `bad-sml`**（带位置）。
- 没有对端（主机未 select）回 **409 `session-not-open`**；协议层发送失败回 500。
- 带 `W` 时同步等 T3；超时不等于没发出去，响应里 `timedOut=true`、`replySml=null`。
- 成功响应包含规范化后的 `sentSml`、`replySml`、`replyStream/Function/Wbit`、`elapsedMs`。
- 正文上限 64 KiB。

### 审计

关键操作会追加到 `<work-dir>/logs/audit.jsonl`（一行一个 JSON），也可以经接口查看：

```bash
curl 'http://127.0.0.1:PORT/api/v1/audit?limit=100&action=config.save'
```

- 字段：`at / actor / role / action / target / detail`。
- 覆盖：手动 CEID、报警、会话创建/关闭/重载、配置创建/保存/分段保存、手动 SML、
  计划启停与单步试跑、工艺周期启停、钉值、停机等操作。
- **审计失败不影响业务**；写日志失败只记录一次错误。
- 文件到 **8 MiB** 后轮转，保留 **3** 份历史（`audit.jsonl.1…3`）；轮转失败同样只报一次、
  继续追加当前文件，等文件再涨一段才重试。

### 事件计划与执行台账

计划的**定义**在配置里（`events.plans`），**启用状态**与**执行结果**在 `runtime.db`：

```bash
curl http://127.0.0.1:PORT/api/v2/devices/line1/runtime/plans
curl -X POST 'http://127.0.0.1:PORT/api/v2/devices/line1/runtime/plans/demo-process-start/enabled?enabled=false'
curl -X POST http://127.0.0.1:PORT/api/v2/devices/line1/runtime/plans/demo-process-start/step
curl 'http://127.0.0.1:PORT/api/v2/devices/line1/runtime/executions?limit=50'
```

- 启停是**运行时状态**，不写回配置；重载会话会按配置文件恢复。
- 禁用会清掉该计划的条件去抖状态与延迟队列条目，**禁用期间的事件不补发**。
- `step` 是单步试跑：台账记 `dry_run=1`，不计触发次数、不推进倒计时，用于验证条件与效果。
- 台账可清空（界面「清理历史」），否则会一直追加。

### 设备目录

`GET /api/v2/devices/{id}/runtime/catalog/{ceid|report|svid}` 把"绝对 ID → 语义"的映射摊开：

```json
{"ceids":   [{"ceid":2001,"owner":"CH1","slot":"PROCESS_START",
              "reports":[3001],"source":"local","enabled":true}],
 "reports": [{"rptid":3001,"owner":"CH1","slot":"STATUS",
              "svids":[1090,1001],"source":"local"}],
 "svids":   [{"svid":1001,"owner":"CH1","slot":"TEMP_PV","type":"F4","unit":"C"}],
 "hostReports": 0, "hostLinks": 0, "hostAllDisabled": false}
```

- 主机侧报文里只有数字，而"2001 是哪个事件"只有设备知道。
- **`source` 标的是"实际发出去的那一份"**：`host` 表示被主机的 S2F33/S2F35 覆盖过
  （[ADR-0006](docs/adr/0006-dynamic-reports.md) 规定主机优先），`local` 表示仍是本地配置。
- **主机新建、本地没有的 RPTID 也会出现在目录里**——它一样会被发出去。
- `enabled: false` 表示该事件被 S2F37 禁用（直接丢弃、不缓存）。
- 目录支持运行时增删改（`POST/PUT/DELETE .../runtime/catalog/{kind}`），只落运行时覆盖，不回写配置。
- **号段按单元独立**：演示设备的 CH1 起始 CEID 是 2001、CH2 是 2101，跨设备照搬编号会指错事件。
- 目录每 2 秒轮询一次：主机随时可能改定义，只在切换时拉一次会让"来源"列一直停在"本地"。

## 前端

前端是独立的 Vite + React + TypeScript 工程（`secs-simulator-ui/`），构建后由后端同源托管：

```powershell
secs-simulator-ui\scripts\build.ps1        # 产出 secs-simulator-ui/dist
secs-sim --web-root secs-simulator-ui/dist # 与 API 同源，浏览器直接打开
```

开发时用 `npm --prefix secs-simulator-ui run dev`（`vite.config.ts` 已把 `/api` 代理到 `127.0.0.1:5000`）。
单元 / 组件测试用 `npm --prefix secs-simulator-ui test`（Vitest，66 个测试文件 / 431 条用例）。
浏览器 E2E 用 Playwright：

```powershell
cd secs-simulator-ui
npx playwright install chromium
npm run test:e2e
```

- **Mock E2E**（`scripts/e2e/`）：Vite preview + Playwright 路由拦截 API，不启动 Java；
  87 条用例覆盖工作台 / 设备详情 / 主机模拟 / 交互契约 / 视觉细节。
- **截图基线**（`scripts/e2e/ui-sheet.spec.ts`）：12 页 × 浅/深 = 24 张，默认跳过、不进日常门禁；
  改样式前后各跑一次人工对比（不做像素 diff）。需要时
  `$env:UI_SHEET='1'; npm --prefix secs-simulator-ui run test:e2e -- scripts/e2e/ui-sheet.spec.ts`，
  截图落在 `test-results/ui-sheet/`（已 gitignore）。
- **真实后端 E2E**（`scripts/e2e-real/`）：先启动后端，再指向它：

```powershell
$env:E2E_REAL_URL='http://127.0.0.1:5000'
npm --prefix secs-simulator-ui run test:e2e:real
```

这条真实链路不在模块门禁脚本里：它需要一个已经起来的后端，按上面的命令手动跑。
装包后的整链路复验用 `node scripts/verify-trace-flow.mjs`（新建设备 → 新建主机 → 建链 →
S1F3 采集 → S2F23/S6F1 Trace，全程只走 HTTP API）。

### 界面结构

路由是**两段式**：每台设备 / 每个主机分「配置区」与「运行区」，配置区改的是"它是什么"（保存后需重载或应用分段），
运行区改的是"现在这一次"（重载后按配置恢复）。hash 路由，深链刷新不需要服务端回退规则；
2.x 的旧 hash 在 `router.ts` 里一次性映射到新家。

| 入口 | 内容 |
|---|---|
| 「工作台」`#/workbench` | KPI 读数条 + 「设备与会话」一张表；新建设备只需选模板，自动生成唯一设备名、端口与 Device ID |
| 设备配置区 | 概览 / 链接配置 / 结构配置 / 设备常量 / 晶圆属性 / 变量配置 / 事件与报告 / 工艺周期 / 事件计划 / 全量配置 / 版本历史 |
| 设备运行区 | 事件执行 / 工艺周期 / 消息发送 / 报警风暴 / 临时改动 |
| 「主机」`#/hosts`、`#/hosts/{id}` | 主机列表 + 主机配置区（概览 / 报文模板 / Trace 设置 / 采集设置）与运行区（消息发送 / Trace 采集 / 数据采集） |
| 独立工具 | 设备模板 `#/templates`、参数模板 `#/svid-templates`、主机模板 `#/host-templates`、审计 `#/system/audit` |

- **左侧导航**是固定的深色「机箱」：静态入口在上、设备与主机（动态）在中、工具入口在下；
  设备项按模板分组可选，收成图标栏时显示两字母缩写 + 状态色。
- **配置区**逐页对应配置文件的段：链接页解释每个 session 属性；结构页分「设备全局 / 单元 / 模板」；
  变量页管 SVID 与其值来源；事件与报告页只定义 CEID/RPT；工艺周期管节拍与片内事件；
  事件计划管触发规则；全量配置页保留 JSON 原文（语法高亮、一键格式化、逐字节写回）；版本历史可回看 diff。
- **运行区**只留"要动手"的页：计划启停与单步试跑、工艺周期启停、手动 SML 与压测发送、报警置位/清除与风暴，
  以及「临时改动」——不用重启就能增删改目录（CEID/RPTID/SVID）和设定 SVID 的值，改动只作用于当前运行，
  重载后按配置恢复。
  实时状态在实例头，收发报文统一收进右侧**消息监控抽屉**（可按探测 / 采集 / Trace / 事件 / 通信 / 报警 / 终端
  逐类屏蔽，可拖拽放大、保留 2000 行、导入导出 JSONL）。
- **主机模拟**：一台设备只允许一个本机主机；新建/断开在「主机实例」里。报文模板页内置 16 条常用预设
  （心跳/建链/上线/下线、S1F3/S1F11/S2F13/S2F17、报告/事件、Trace、终端），选中只是填模板，仍可改 ID 再发。
  Trace（S2F23）与 S1F3 采集的配置是**方案库**，下发与采集在运行区；**S6F1 只在设备 ONLINE 后上报**，
  通信中下发只回 S2F24，页面会提示并给一键 S1F17 上线 / S1F15 下线。
- **事件驱动曲线**：曲线与事件标记同源——后端把事件效果层叠进值来源再算图，
  所以事件触发的跳变和「发送事件」的竖线对得上；全量周期预览按计划分色，图例可收起。
- **图表交互**：单变量图支持框选放大、滚轮缩放时间轴、Shift+滚轮平移、Ctrl+滚轮纵向缩放、双击复位。
- **W 位默认**：系统生成的 primary 与手动 SML 的奇数 function 默认带 W（secondary 不允许带 W）。
  设备的 S6F11/S6F1 配置默认 `true`，S5F1 始终带 W；主机模拟自动回 S1F2/S5F2/S6F12/S6F2/S10F4。
- **命令面板** `Ctrl+K`：跳页面、打开某台设备/主机的某个子页、执行常用动作。
- **快捷键**：数字 `1..6` 跳导航入口（当前 6 个），`R` 刷新，`/` 聚焦搜索框，`[` 收起/展开导航，
  `?` 看快捷键表（表里写的是实际键位）。
- **通用表格**：搜索、点列头排序、拖列宽、导出 CSV；可编辑表另有「导入 CSV」，
  配置支持导入/导出 JSON，消息支持导入/导出 JSONL。首轮数据没回来时显示骨架（不是「暂无数据」），
  读取失败给「重试」；窄窗口下「操作」列固定在右侧，不横向滚动也能点到。
- **主题与密度**：浅色 / 深色 / 跟随系统，紧凑 / 宽松两档；主题在首帧前就定好，不会闪白。

曲线预览有三种渲染模式，切换不会重新请求后端：**Canvas**（共享缩放区间，快扫趋势）、
**uPlot**（每条曲线独立图例、框选缩放）、**多轴**（按 `unit` 分配 y 轴，左右交替）。
图下方另有窗口统计表（min/max/avg/末值/峰峰）。

前端源码按职责分层：

| 目录 | 内容 |
|---|---|
| `src/app/` | 入口 `main.tsx` / `App.tsx` / `App.css`、`router.ts`、`layout/`（侧栏、顶栏、导航） |
| `src/api/` | HTTP 契约与客户端；`src/api.ts` 只做转发 |
| `src/features/` | `pages/` `panels/`（含 hostsim）`charts/` `editors/`（模板与结构化表单） |
| `src/shared/` | `ui/`（通用控件，含 `CommandPalette`）、`lib/`（纯函数，可单测） |
| `src/state/` | 轮询、SSE、偏好、通知、各域 hook（`useBackend` 只做装配） |
| `src/styles/` | `tokens / base / controls / layout / panels / responsive` |

样式同样分层，收敛在 `src/styles/`（入口 `src/app/App.css` 只做 @import）：
`tokens.css` 是唯一的调色板与尺度来源（深浅两套令牌），组件里不写死颜色和间距。
决策与约束见 [ADR 0016](docs/adr/0016-layout-and-layer-consolidation.md)。

界面的完整使用说明见 **[用户手册](docs/guides/user-guide.md)**。

## 打包

两个平台两种产物，各自用自己的入口：

```powershell
# Windows 安装程序（开箱即用，本机模式不需要 JVM / 不需要装 Rust）
powershell -ExecutionPolicy Bypass -File scripts/package.ps1
powershell -ExecutionPolicy Bypass -File scripts/package.ps1 -SkipNative -SkipFrontend   # 复用已有产物
```

- **Windows 安装程序** `scripts/out/SECS Simulator_<版本>_x64-setup.exe`：Tauri（NSIS），
  桌面壳内嵌前端，并带 `secs-sim.exe`（原生镜像）作本机后端；安装后直接进界面，
  右上角「连接」可切到远程服务端（本机后端自动停止），选择记在 `connection.json`。
- **Linux 服务端包** `scripts/out/secs-sim-<版本>-linux-<arch>.tar.gz`：由
  [scripts/package-linux-native.sh](scripts/package-linux-native.sh) 在 Linux 上打
  （JVM 形态的"模块 jar + 目标机装 JDK"包**已下线**）。包内是自包含的 `secs-sim`
  可执行文件 + `web/` + `start-server.sh`，目标机**不需要 JDK**：

```bash
# 前置：mvn -Pnative -pl secs-cli -am -DskipTests package，且前端 dist 已构建
scripts/package-linux-native.sh
tar -xzf scripts/out/secs-sim-<版本>-linux-x64.tar.gz
./start-server.sh -p 8080 -b 0.0.0.0 -w ./work
```

- Windows 包构建需要 JDK 25（推荐 GraalVM 25，自带 `native-image`）+ Node + Rust 工具链；
  Linux 包需要 GraalVM 25 与 bash/Python 3。
- 两个入口都会先做版本一致性校验（pom / BuildInfo / 两个 `package.json` / `tauri.conf.json` / `Cargo.toml`），
  不一致直接失败——各写各的是最典型的漂移。

### 发版

发版走 GitHub Actions（[.github/workflows/release.yml](.github/workflows/release.yml)），**不要**在本地打完包手传：

```bash
# 1. 版本号同步到 16 处（pom / BuildInfo / 两个 package.json / tauri.conf.json / Cargo.toml）
# 2. 写 docs/reports/release-notes-<版本>.md（Release 正文取自它，缺了流水线直接失败）
# 3. 提交后打 tag 推送
git tag v3.5.6 && git push origin v3.5.6
```

流水线依次做：版本一致性校验（tag 必须与 `pom.xml` 相等）→ 后端双平台测试 + 前端测试
→ Windows：原生镜像冒烟（READY + `/api/v1/health`）→ 打 NSIS 安装程序
→ Linux：原生镜像冒烟 → 打 `secs-sim-<版本>-linux-x64.tar.gz`
→ 两个产物挂到同一个 GitHub Release。

重发/补包用 `workflow_dispatch` 并填 tag（不必删 tag 重推）；已有的 Release 会被
补传资产并覆盖（`--clobber`）。

## 能力边界

主机侧对接时常会问"你们支持到哪一步"。下面这些是**有意不做**或**只做了协议面**的：

| 能力 | 现状 | 说明 |
|---|---|---|
| S2F41/F42 远程命令 | 结构完整，**不做设备动作** | 按 E30 执行条件回 HCACK（未 ONLINE 回 4、ONLINE 回 0、RCMD 非法回 1），CPACK 恒空 |
| S2F13–F16 设备常量（ECV） | 已实现，**可写并落盘** | 常量在 `equipment.constants` 声明；S2F15 写入后立即写回配置（原子替换），重载/重启后保留。写入需 ONLINE；未知 ECID 或越界整批拒绝 |
| 未知 SVID 的 S1F3/F4 取值 | 恒回 `U4 0` | 类型可能与主机的 SVID 表不一致；S1F11 里名字给 `UNKNOWN` 可区分 |
| 报警 ALTX | 仅 US-ASCII | 入口即拒（400），不会出现"接口成功但主机收不到" |
| 未建立通信时的主动上报 | 不发 | S6F11/S6F1 只在 ONLINE 之后发送；手动「上报」是操作员显式动作，不受此限 |
| Spooling（S2F43–F48） | 未实现 | 不补发；断线期间的事件不缓存 |
| 单会话 Trace | 默认 1 条、每条 ≤10 SVID | 可在 `session.trace` 配置段调大（`maxTraces` / `maxSvidCount`），改后走重建重载 |
| 工艺周期 | 运行态启停 + 片内事件 | 周期只是"值的锚点与片内事件"，不做真实的工艺控制逻辑 |

## 四条铁律

1. **`secs-protocol` 只依赖 JDK**，任何新代码都不得反向依赖它，也不得修改它。
   例外只有一种：**对照 E4/E5/E37.1 原文确认为实现缺陷**（不是风格问题），
   且必须在提交信息里写清条文依据。已发生的例外：
   [应答匹配只接受 secondary](docs/archive/reports/code-review-2026-10-20.md)（E37.1 的应答判定要求
   "同 SystemBytes + 对应 secondary"）；
   [S9F7 非法数据应答](docs/archive/reports/audit-2026-10-29.md)（E5：Stream/Function 可识别
   但数据无法解析时设备必须回 S9F7，不再静默丢帧）；
   [协议层 SML 入口摘除](docs/adr/0014-protocol-sml-retired.md)。
2. **禁止 `--enable-preview`**。预览特性会把 class 文件绑死到具体 JDK，且与 native-image 不兼容。
3. **曲线是时间的纯函数**：不允许在曲线内部累加状态（见 [ADR 0003](docs/adr/0003-pure-curves.md)）。
4. **模板图是纯函数图**：`Template.evaluate` 不得有副作用；一个 SVID 只能有一个生产者（见 [ADR 0004](docs/adr/0004-template-dag.md)）。

## 文档

完整目录与分区见 [docs/README.md](docs/README.md)（guides / adr / reports / examples / reference / archive）。

活文档：

- [ADR 0001 · 地基决策](docs/adr/0001-foundation.md) · [0002 · 领域模型与 ID 空间](docs/adr/0002-domain-and-idspace.md) · [0003 · 曲线是纯函数](docs/adr/0003-pure-curves.md) · [0004 · 模板 DAG](docs/adr/0004-template-dag.md) · [0005 · 事件调度与限流](docs/adr/0005-event-orchestration.md) · [0006 · 主机动态报告](docs/adr/0006-dynamic-reports.md) · [0007 · API 角色](docs/adr/0007-api-roles.md) · [0008 · 配置编辑器走原始文本](docs/adr/0008-config-editor-raw-text.md) · [0009 · 报文落盘 JSON Lines](docs/adr/0009-message-log.md) · [0010 · 手动 SML 子集](docs/adr/0010-manual-sml.md) · [0011 · 编排运行时启停](docs/adr/0011-event-runtime-control.md) · [0012 · 审计日志分离](docs/adr/0012-audit-log.md) · [0013 · HTTP 虚拟线程](docs/adr/0013-http-virtual-threads.md) · [0014 · 协议层 SML 下线](docs/adr/0014-protocol-sml-retired.md) · [0015 · CI 与暂缓项](docs/adr/0015-ci-and-deferred-upgrades.md) · [0016 · 目录与分层收敛](docs/adr/0016-layout-and-layer-consolidation.md) · [0017 · SQLite 配置库](docs/adr/0017-sqlite-config-store.md) · [0018 · 内网工具全放行](docs/adr/0018-intranet-open-access.md) · [0019 · 会话不自动启动](docs/adr/0019-no-auto-start-sessions.md) · [0020 · 单一值定义](docs/adr/0020-single-source-value-model.md)
- [配置格式 Schema v7](docs/guides/schema-v7.md)（不兼容 v6 及更早）
- [SVID 值变化机制与规则](docs/guides/svid-value-model.md)（默认曲线 / 模板图 / 事件效果 / 钉值的优先级与边界）
- [二进制曲线预览格式（SCSP v1）](docs/guides/preview-binary.md)
- [用户手册](docs/guides/user-guide.md)
- [SECS/GEM 标准参考资料](docs/reference/README.md)（E4/E5/E30/E37 中文整理 + 项目对照）
- [OpenAPI 3.0 契约](secs-simulator-service/scripts/openapi.yaml)

发版说明与最近一次评审：

- [3.6.1 发布说明](docs/reports/release-notes-3.6.1.md) — 缺陷修复版：UI 全量评审的 2 条 P0、13 条 P1 与 P2 backlog 全部修复，加载/错误态、粘性操作列、图标与键盘可达性补齐
- [3.6.0 发布说明](docs/reports/release-notes-3.6.0.md) — 功能版：事件流断线回放、运行指标、批量动作端点、区域分组落库、运行时临时改动、schema 迁移框架
- [3.5.5 发布说明](docs/reports/release-notes-3.5.5.md) — 补发版：修掉两个只在 CI 上暴露的门禁用例，产物内容与 3.5.4 一致
- [3.5.4 发布说明](docs/reports/release-notes-3.5.4.md) — 缺陷修复版：全量评审 P0/P1 落地、发版改由 GitHub Actions 产出
- [3.5.3 发布说明](docs/reports/release-notes-3.5.3.md) — 缺陷修复版：全量评审 P0/P1 全部修复，CI 注解清零
- [3.5.2](docs/reports/release-notes-3.5.2.md) · [3.5.1](docs/reports/release-notes-3.5.1.md) · [3.5.0](docs/reports/release-notes-3.5.0.md) · [3.4.0](docs/reports/release-notes-3.4.0.md) · [3.3.0](docs/reports/release-notes-3.3.0.md) · [3.2.0](docs/reports/release-notes-3.2.0.md) · [3.1.0](docs/reports/release-notes-3.1.0.md) · [3.0.1](docs/reports/release-notes-3.0.1.md) · [3.0.0](docs/reports/release-notes-3.0.0.md) · [2.0.1](docs/reports/release-notes-2.0.1.md) · [2.0.0](docs/reports/release-notes-2.0.0.md)
- [全量评审 2026-12-03](docs/reports/full-review-2026-12-03.md)

历史材料（设计稿、里程碑验收、2026-10/11 的审计与评审、QA 产物）统一在
[docs/archive/](docs/archive/)，只作追溯，不要照着改今天的代码。

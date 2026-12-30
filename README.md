# secs-simulator

SECS/GEM 多单元（multi-unit）设备模拟器。

**一套内核、两种形态**：既可单机一体化运行（Windows 桌面安装包），也可作为 Linux 服务端供远程客户端访问；
两种形态共用同一份内核、同一套 HTTP/SSE API、同一份前端。

## 仓库结构

| 目录 | 内容 |
|---|---|
| `secs-simulator-service/` | Java 后端（父 POM + 下表 8 个 Maven 模块）；`scripts/` 收后端门禁 `check.ps1`、`openapi.yaml` 与契约校验、`tools/host-e2e/` 实机协议探针 |
| `secs-simulator-ui/` | Web 前端（Vite + React + TS）；`scripts/` 收门禁、构建脚本与 `e2e/` mock 探针、`e2e-real/` 实机探针 |
| `secs-simulator-gui/` | Tauri 2 桌面壳；`src-tauri/resources/`（原生后端与本地库）由打包脚本填充，不入库 |
| `scripts/` | `package.ps1`（Windows 安装程序）、`package-linux-native.sh`（Linux 服务端包）、`live-backend.ps1`、`verify-trace-flow.mjs` |
| `docs/` | 文档（索引见 [docs/README.md](docs/README.md)） |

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

依赖方向由 `ArchitectureTest` 强制，越界即构建失败。超过千行的类会拆开，一个类只做一件事。

## 构建

需要 JDK 25（推荐 GraalVM 25，自带 `native-image`）。

```powershell
$env:JAVA_HOME = '<JDK 25 安装目录>'
cd secs-simulator-service
mvn -B verify
mvn -B -Pnative verify       # 原生镜像 + NativeRuntimeIT（需先构建 secs-simulator-ui/dist）
```

`-Pnative` 在 `verify` 阶段用 failsafe 跑 `NativeRuntimeIT`（API、SSE ticket、HSMS S1F1、S1F3、优雅停机）。
日常门禁不覆盖原生链路；CI 由夜间任务 `native-nightly.yml` 构建，发版前仍以本地 `-Pnative verify` 为准。

### 在 IDEA 里跑起来

1. 导入 `secs-simulator-service/pom.xml`，Project JDK 选 25；
2. 运行 `secs-cli` 的 `com.shimizukenta.secssim.cli.CliMain`，程序参数：

   ```
   --port 5000 --work-dir build/run --web-root ..\secs-simulator-ui\dist
   ```

3. 界面在 `http://127.0.0.1:5000`（固定 5000 是为了对齐 vite 代理），或 `npm --prefix secs-simulator-ui run dev` 走代理；
4. 设备列表来自数据库，均为「停止」状态，点「启动」才开始监听 HSMS；SECS 口以各自 `session.port` 为准。

调试脚本 `scripts/live-backend.ps1` 需要先生成 `secs-cli/cp.txt`（`mvn -pl secs-cli dependency:build-classpath -Dmdep.outputFile=cp.txt`，该文件不入库）。

### 本地质量门禁

```powershell
powershell -ExecutionPolicy Bypass -File secs-simulator-service/scripts/check.ps1   # mvn test + openapi 契约
powershell -ExecutionPolicy Bypass -File secs-simulator-ui/scripts/check.ps1        # tsc + 文案 + Vitest + Playwright（-SkipE2E 可跳）
python scripts/check-docs.py                                                        # 文档一致性：接口与产物名（只需 Python）
```

后端门禁：`mvn -B test`（含 JaCoCo 覆盖率报告 `target/site/jacoco/index.html`、Checkstyle/SpotBugs 告警模式、JSON 异常兜底）
→ `check-openapi.py`（装了 Python 才跑）。
前端门禁：依赖（缺 `node_modules` 时才 `npm ci`）→ `npx tsc --noEmit` → `npm run lint`（ESLint 告警模式）→
`check-ui-words.ps1` → `npm test` → `npx playwright test`，任一步失败即以该步退出码结束。
Playwright 浏览器先装一次：`npx playwright install chromium`。

CI（`.github/workflows/ci.yml`）在每次 push/PR 上跑同一组检查：后端测试在 Linux 与 Windows 双平台矩阵、
前端 `tsc` + ESLint（告警模式）+ 文案门禁 + Vitest 覆盖率基线 + Playwright，另有 openapi 重复键/path 快照、
文档一致性（活文档提到的接口与产物名）、`.ps1` BOM 与版本一致性契约检查。真实后端 E2E 由
`.github/workflows/e2e-real-nightly.yml` 每日定时跑
（`E2E_REAL_URL` 指向真实后端，不进日常 CI）。

## 运行

同一个可执行文件，三种形态：

```powershell
# 一体化（桌面壳调用）：默认监听 0.0.0.0，开放访问（免令牌）
secs-sim --mode=integrated

# --config 是「导入并立即启动」的显式动作；不带它时设备只入库、界面里是「停止」
secs-sim --mode=integrated --config secs-simulator-service/secs-runtime/src/main/resources/defaults/demo-etch.json

# 同时托管前端（先构建）：浏览器直接打开 READY 行里的 http 地址
secs-simulator-ui\scripts\build.ps1
secs-sim --mode=integrated --web-root secs-simulator-ui/dist

# 服务端：默认监听 0.0.0.0；提供 keystore 时走 HTTPS，不给则明文
secs-sim --mode=server --port 8443 --tls-keystore ./server.p12 --tls-password $env:SECS_TLS_PASSWORD
secs-sim --mode=server --port 8080

# 能力探针：开 HSMS 被动端口应答 S1F1，用于现场排障与本地脚本
secs-sim --mode=probe --hsms-port 5000
```

全部参数（与 `--help` 同源）：

| 参数 | 说明 |
|---|---|
| `--mode <integrated\|server\|probe>` | 运行形态，默认 integrated |
| `--bind <host>` | 绑定地址，默认 `0.0.0.0`（需要收窄时显式 `--bind 127.0.0.1`） |
| `--port <n>` | HTTP 端口，默认 0（系统分配） |
| `--hsms-port <n>` | **仅 probe 模式**的 SECS 监听口，默认 5000（设备会话的 SECS 口一律来自配置） |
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

`http=` 是界面/API 地址，`sessions=` 是已启动会话数。同时把 http/端口写进 `<work-dir>/ready.txt`
（权限 600，不含任何凭据）。

### 访问控制

内部工具定位（[ADR-0018](docs/adr/0018-intranet-open-access.md)，来源与跨站写规则见
[ADR-0021](docs/adr/0021-origin-and-cross-site-guard.md)）：**不做鉴权、默认监听 `0.0.0.0`**。
需要收窄暴露范围时显式 `--bind 127.0.0.1`，并用防火墙/网段控制。

- 没有 `--token`、`--auth-users` 与账号体系，直连脚本（curl / SDK）可读写；唯一的非 2xx 鉴权类响应是
  SSE 票据失效回 401、浏览器跨站写被拦截回 403（`cross-origin-write-blocked`）。
- **来源收窄**：请求没有 `Origin` 头（curl / 脚本 / SDK）时响应带 `Access-Control-Allow-Origin: *`；
  可信来源（本机回环、`--bind` 地址、内网/链路本地地址字面量、Tauri 桌面壳，可用
  `-Dsecssim.http.trustedOrigins=...` 追加）回显该 `Origin`；不可信来源不发 ACAO，浏览器读不到响应。
- **跨站写拦截**：带不可信 `Origin` 的 `POST/PUT/DELETE` 回 `403`；`Origin: null` 且
  `Sec-Fetch-Site` 非同源的一并拦截；没有 `Origin` 头的客户端不受影响。
- 所有响应带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy: no-referrer`。
- **暴露面提醒**：内网中任意非浏览器客户端仍可读写设备控制、报文历史与审计；默认 `0.0.0.0` 且 TLS 可选，
  绑定非回环地址且未启用 TLS 时启动日志会给出警告，请配合防火墙/网段控制。
- 审计日志仍记录操作主体（没声明名字时为 `local`），用于回答"谁在什么时候改了什么"。
  界面可以让用户声明自己叫什么（`X-Secs-Actor` 头，百分号编码的 UTF-8），审计里就写这个名字——
  这是"知道是谁"而不是"证明是谁"：可以冒名，也没有权限跟着它走（[ADR-0023](docs/adr/0023-declared-actor-and-editing-hint.md)）。
- 单请求默认 120 秒截止（`-Dsecssim.http.requestTimeoutMs`），避免慢速正文长期占住请求线程。

## HTTP API

机器可读契约是 [openapi.yaml](secs-simulator-service/scripts/openapi.yaml)（**唯一权威**，改接口必须同步；
重复键、`$ref`、path 清单快照由 `check-openapi.py` 校验）。下表按资源域分组，只列路径与方法。

`v1` 是 2.x 时代的会话域接口，`v2` 是 3.0 起的设备/主机域接口；两者**同时可用**。
界面主体走 v2，但会话启停/配置目录/运行时编辑以及主机模拟器的采集器仍走 v1，
不要据此认为 v1 已无人使用。新增能力只在 v2 增加；v1 保持现状，给脚本与老书签过渡。

### 通用与观测

| 端点 | 说明 |
|---|---|
| `GET /api/v1/health` | 存活、uptime、版本、形态、会话数 |
| `GET /api/v1/overview` | 工作台聚合（设备/主机/报警/报文读数） |
| `POST /api/v1/ticket` | 换取一次性 SSE 票据（30 秒有效、只能用一次） |
| `GET /api/v1/events?ticket=` | SSE 事件流；`lastEventId` 可增量回放断线期间的帧（窗口滑过时收到 `gap`） |
| `GET/PUT /api/v1/log-level` | 读取 / 运行时切换日志级别（切换记审计） |
| `GET /api/v1/messages` | 报文历史（`session`/`host`/`perspective`/`direction`/`limit`/`before`/`beforeSeq`/类型过滤；`history=1` 回读对象日志；`format=jsonl` 下载） |
| `GET /api/v1/audit` | 审计记录（`limit` 默认 200、最大 1000；支持 `action`/`actor` 过滤） |
| `GET /api/v1/metrics` | 运行指标：线程数、会话数、SSE 连接/待发帧/丢帧、运行态落库失败累计 |
| `GET /api/v2/system/update` | 检查 GitHub 最新发布版本（`refresh=1` 跳过 10 分钟缓存）；带更新说明与版本差异摘要 |
| `POST /api/v2/system/update/download` | 把这次发布里的 Windows 安装包下到工作目录（只下载不安装；启动安装程序由桌面壳做） |
| `GET /api/v1/preview` | 曲线预览：`session/from/to/buckets`，返回分桶 min/max/avg + `svidTotal`/`truncated` |
| `GET /api/v1/preview.bin` | 同一份预览的 SCSP v1 二进制（见 [格式说明](docs/guides/preview-binary.md)） |
| `POST /api/v1/config-preview` | 按配置**草稿文本**算曲线（不落盘、不需要运行中的会话） |
| `POST /api/v1/shutdown` | 优雅停机 |

### 设备：会话与链路

| 端点 | 说明 |
|---|---|
| `GET /api/v1/sessions` | 会话列表（状态 / 设备 / 单元数 / 计数器 / controlState） |
| `POST /api/v1/sessions` | 新建会话，体为 `{"config":"设备.json"}`（201 / 400 / 409） |
| `POST /api/v1/sessions/bulk` | 批量新建会话：配置模板 + 数量/前缀/起始端口/device-id（201 / 207 / 400） |
| `POST /api/v1/devices/bulk` | 批量新建设备（一台一份配置）：名字 = 前缀 + 序号，Device ID 恒 0，端口逐台 +1 |
| `POST /api/v2/devices/demo` | 创建演示设备（内置演示配置）：名字与端口自动避开已占用，只入库不启动 |
| `GET /api/v2/devices/editing` | 谁正在编辑哪些设备（协作提示，不是锁；45 秒不续期自动失效） |
| `POST/DELETE /api/v2/devices/{id}/editing` | 声明 / 撤销「我在编辑这台设备」（心跳续期；不拦保存） |
| `POST /api/v1/sessions/{id}/reload` | 按配置重载会话（200 / 404 / 409 / 400） |
| `DELETE /api/v1/sessions/{id}` | 断开链路（3.0 起不再移除会话，**兼容别名**） |
| `DELETE /api/v2/devices/{id}` | 销毁会话：释放端口、清运行态；设备实体与配置保留 |
| `GET /api/v2/devices/{id}/link` | 设备链路相位（内存相位优先，缺省回落到 `device_link` 行） |
| `POST/PUT /api/v2/devices/{id}/link/{connect\|disconnect\|reload}` | 只动链路，不动配置与运行态编辑 |
| `POST /api/v2/devices/batch` | 工作台批量动作（启动/停止/重启/删除/同步配置）：逐项结果 + 汇总审计 |
| `GET /api/v2/devices/{id}/config/revisions` | 配置版本历史 |
| `GET /api/v2/devices/{id}/config/revisions/{n}` | 某一历史版本的完整原文 |
| `POST /api/v2/devices/{id}/config/revert/{n}` | 回滚到该版本：产生新版本、保留全部历史；走编译校验与 `If-Match` |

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
| `GET /api/v1/sessions/{id}/terminal` | 最近 20 条终端消息（S10F3，**已废弃**，无 v2 替代） |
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
| `PUT /api/v1/configs/{name}` | 校验通过后原子落盘，体就是配置原文（支持 `If-Match`） |
| `DELETE /api/v1/configs/{name}` | 删除设备（软删，先停掉它的会话） |
| `PUT /api/v1/configs/{name}/sections` | 按段保存配置（支持 `If-Match`） |
| `POST /api/v1/configs/{name}/validate` | 只校验不落盘，回 `{"valid":bool,"problems":[...]}` |
| `POST /api/v2/devices/{id}/apply-sections` | 把刚落盘的配置段应用到这台设备（热段直接生效；session 仅改超时/Trace 时不断链热更新） |
| `GET/PUT /api/v1/ui/regions` | 设备/主机的区域分组（落 config.db，与设备配置同库备份） |
| `GET /api/v1/config-templates` | 内置设备模板目录（新建设备时的模板清单） |
| `GET/POST /api/v1/templates` | 设备模板列表（内置 + 自定义）/ 新建自定义模板 |
| `GET/PUT/DELETE /api/v1/templates/{id}` | 读原文 / 更新 / 删除（内置只读） |
| `GET/POST /api/v2/host-templates` | 主机实例模板列表 / 新建或更新 |
| `DELETE /api/v2/host-templates/{templateId}` | 删除主机模板 |
| `GET/POST /api/v2/param-templates` | 参数模板列表 / 新建或更新（模板体先归一化校验再入库） |
| `DELETE /api/v2/param-templates/{templateId}` | 删除参数模板（内置拒绝） |

### 主机

| 端点 | 说明 |
|---|---|
| `GET/POST /api/v2/hosts` | 主机实例列表（主机是与设备无关的独立实体）/ 新建实例（可带 `protocol`：`hsms-ss` / `secs1-tcp`） |
| `GET/PUT/DELETE /api/v2/hosts/{hostId}` | 单主机状态（相位 / 设置版本 / 收发错误）/ 保存设置（含 `protocol`）/ 删除实例 |
| `POST /api/v2/hosts/{hostId}/connect` | 建链 |
| `POST /api/v2/hosts/{hostId}/disconnect` | 只断链（实例与设置保留） |
| `POST /api/v2/hosts/{hostId}/apply` | 使设置生效（按最新设置重连） |
| `POST /api/v2/hosts/{hostId}/send` | 以主机角色发送 SML（等 T3 应答） |
| `GET /api/v2/hosts/{hostId}/messages` | 该实例独立的收发记录（`perspective=host`） |
| `GET/POST /api/v2/hosts/{hostId}/plans` | 该主机的配置区方案（`kind=trace\|collect`，落 `config.db`） |
| `DELETE /api/v2/hosts/{hostId}/plans/{planId}` | 删除一条配置区方案 |
| `POST /api/v2/hosts/{hostId}/variables` | 从目标读取变量目录（S1F11 → S1F12；类型仍需声明） |
| `GET/POST/DELETE /api/v1/host-sims*` | 旧域主机模拟（列表 / 新建 / 断开、发报文、S1F3 采集器、压测） |

### 关键语义

- **不做鉴权**：所有端点直连可调用，没有令牌/账号/登录；只有 SSE 票据失效回 401、不可信来源的跨站写回 403
  （规则见上文「访问控制」）。给了 `--tls-keystore` 就把
  `http://` 换成 `https://`（自签证书需客户端信任）。`EventSource` 不能带请求头，浏览器先
  `POST /api/v1/ticket` 换一张 30 秒、一次性的票据再连 SSE（票据不是凭据）。
- **`--work-dir` 就是配置目录**：配置接口只接受**文件名**，不含路径分隔符——接口给的是"名字"不是"路径"。
- **会话与重载**：配置必须写明 `session.port`（1..65535，无兜底）；重载先编译再动旧会话，配置有错时旧会话原样跑着。
  `controlState` 是 `OFFLINE` / `COMMUNICATING` / `ONLINE` 的简化模型（不是完整 E5 状态机）。
- **先校验再原子落盘**：校验判据与真实启动路径一致（解析 → 编译设备模型 → 建模板图），不过则原文件一个字节不动；
  写盘先写临时文件再整体替换。`GET` 返回 `modifiedMs`，`PUT`/分段保存可带 `If-Match`，别人先存过就回 409。
- **分段保存**：界面按「链接 / 结构 / 曲线与变量 / 事件与报告 / 计划」分区编辑，`PUT .../sections` 只写回改动段，
  再 `POST /api/v2/devices/{id}/apply-sections` 切运行态。改配置不会让已在跑的会话自动改变，存完要「重载」或「应用分段」；
  连接段里仅改超时（T3–T8）或 Trace 容量会原地热更新、不断开主机连接，改端口/绑定地址/Device ID 才断链重建。
- **断开 ≠ 销毁**：`link/disconnect` 只断链路（会话、端口、运行态都留着），`DELETE /api/v2/devices/{id}` 才释放端口并清运行态；
  设备实体与配置**永不**被链路操作删除。
- **报文日志**：全量追加到 `<work-dir>/logs/messages.jsonl`（方向统一按设备视角记），并按**对象**拆成两份：
  每台设备一份 `logs/devices/<会话>.jsonl`（设备视角，`in` = 设备收到），
  每台主机一份 `logs/hosts/<主机实例>.jsonl`（主机视角，方向翻转、带 `perspective:"host"`）。
  这两份文件就是「查某台设备/主机详细进出日志」的权威来源，内存保留 5000 条只是实时尾巴；
  启动只回读主文件最后 4 MiB。主文件与拆分文件各自 16 MiB 轮转、保留 3 份。
  `GET /api/v1/messages?session=<设备>` 或 `?host=<主机>` 查最近，加 `history=1` 回读磁盘上的对象日志
  （`before`/`beforeSeq` 翻页，响应带 `hasMore`/`nextBefore`/`nextSeq`），能翻到内存环之外。
  写日志失败不影响设备运行（历史接口回 503）。
- **审计**：`<work-dir>/logs/audit.jsonl`，字段 `at/actor/role/action/target/detail`；覆盖配置保存、会话启停、
  手动 SML、计划与周期启停、钉值、停机等；8 MiB 轮转、保留 3 份，写失败不影响业务。
- **计划**：定义在配置 `events.plans`，启用态与执行结果在 `runtime.db`；禁用会清掉条件去抖与延迟队列，禁用期间不补发；
  `step` 只做单步试跑，台账记 `dry_run=1`。
- **设备目录**：`source: host` 表示被主机 S2F33/S2F35 覆盖（主机优先），`local` 表示仍是本地配置；
  `enabled:false` 表示被 S2F37 禁用；目录支持运行时增删改，只落覆盖、不回写配置。

手动发送 SML 的请求体就是原文（支持 SxFy 头、`W` 位与 `L/A/B/BOOLEAN/I*/U*/F*`，上限 64 KiB）：

```bash
curl -X POST --data-binary @docs/examples/sml/equip/s5f1-example.sml \
     http://127.0.0.1:PORT/api/v2/devices/line1/runtime/message
```

解析失败回 400 `bad-sml`（带位置），对端未 select 回 409 `session-not-open`；带 `W` 时同步等 T3，
超时响应里 `timedOut=true`、`replySml=null`（不等于没发出去）。

## 前端

独立的 Vite + React + TypeScript 工程（`secs-simulator-ui/`），构建后由后端同源托管：

```powershell
secs-simulator-ui\scripts\build.ps1        # 产出 secs-simulator-ui/dist
secs-sim --web-root secs-simulator-ui/dist # 与 API 同源，浏览器直接打开
```

开发时用 `npm --prefix secs-simulator-ui run dev`（`vite.config.ts` 已把 `/api` 代理到 `127.0.0.1:5000`），
单测用 `npm --prefix secs-simulator-ui test`（Vitest）；
覆盖率用 `npm --prefix secs-simulator-ui run test:coverage`（报告在 `secs-simulator-ui/coverage/`；
`vitest.config.ts` 设了只升不降的下限：Statements 37% / Branches 75% / Functions 46% / Lines 37%）。
后端行覆盖下限见 `secs-simulator-service/scripts/coverage-baseline.json`，由 `check-coverage.py` 在门禁中校验。

浏览器 E2E（先 `npx playwright install chromium`）：

```powershell
cd secs-simulator-ui
npm run test:e2e                           # mock 探针：Vite preview + 路由拦截 API，不启动 Java
$env:UI_SHEET='1'; npm run test:e2e -- scripts/e2e/ui-sheet.spec.ts   # 截图基线，默认跳过
$env:E2E_REAL_URL='http://127.0.0.1:5000'; npm run test:e2e:real      # 真实后端，需先起服务
```

截图基线是 12 页 × 浅/深，改样式前后各跑一次人工对比（不做像素 diff），产物落在 `test-results/ui-sheet/`（已 gitignore）。
装包后的整链路复验用 `node scripts/verify-trace-flow.mjs`（新建设备 → 新建主机 → 建链 → S1F3 采集 → Trace，全程只走 HTTP API）。

### 界面结构

路由是**两段式**：每台设备 / 每个主机分「配置区」与「运行区」，配置区改的是"它是什么"（保存后需重载或应用分段），
运行区改的是"现在这一次"（重载后按配置恢复）。hash 路由，深链刷新不需要服务端回退规则。

| 入口 | 内容 |
|---|---|
| 「工作台」`#/workbench` | KPI 读数条 + 「设备与会话」一张表；新建设备只需选模板，自动生成唯一设备名、端口与 Device ID |
| 设备配置区 | 概览 / 链接配置 / 结构配置 / 设备常量 / 晶圆属性 / 变量配置 / 事件与报告 / 工艺周期 / 事件计划 / 全量配置 / 版本历史 |
| 设备运行区 | 事件执行 / 工艺周期 / 消息发送 / 报警风暴 / 临时改动 |
| 「主机」`#/hosts`、`#/hosts/{id}` | 主机列表 + 配置区（概览 / 报文模板 / Trace 设置 / 采集设置）与运行区（消息发送 / Trace 采集 / 数据采集） |
| 独立工具 | 设备模板 `#/templates`、参数模板 `#/svid-templates`、主机模板 `#/host-templates`、审计 `#/system/audit` |

- **配置区**逐页对应配置文件的段：变量页管 SVID 与值来源；事件与报告页只定义 CEID/RPT；全量配置页保留 JSON 原文
  （语法高亮、一键格式化、逐字节写回）；版本历史可回看 diff。
- **运行区**只留"要动手"的页：计划启停与单步试跑、周期启停、手动 SML 与压测、报警置位/清除，以及「临时改动」
  （不重启就能增删改目录与钉值，重载后按配置恢复）。收发报文统一收进右侧**消息监控抽屉**，可按类别屏蔽、导入导出 JSONL。
- **主机模拟**：一台设备只允许一个本机主机；报文模板内置 16 条常用预设（心跳/建链/上线/下线、S1F3/S1F11/S2F13/S2F17、
  报告/事件、Trace、终端），选中只是填模板。Trace（S2F23）与 S1F3 采集是**方案库**；**S6F1 只在设备 ONLINE 后上报**。
- **曲线**：事件效果层叠进值来源再算图，事件跳变与「发送事件」的竖线对得上；Canvas / uPlot / 多轴三种渲染，
  支持框选放大、滚轮缩放、Shift 平移、双击复位。
- **远程更新**：启动后后端可用时自动检查 GitHub Releases 最新版本；有新版本时顶栏下载按钮出现提示点，
  点开可看当前/最新版本、更新说明、**版本差异摘要**（当前版本与最新版之间的各个发布）与按当前平台排序的安装包下载入口
  （[ADR-0022](docs/adr/0022-remote-update-check.md)）。桌面版多一条路：让后端把安装包下到工作目录，
  用户点「启动安装程序并退出」后由壳复核路径再启动——不静默安装、不自动下载
  （安全取舍见 [ADR-0024](docs/adr/0024-desktop-one-click-install.md)）。
- **通用交互**：`Ctrl+K` 命令面板跳页面/执行动作；`1..6` 跳导航、`R` 刷新、`/` 聚焦搜索、`[` 收起导航、`?` 快捷键表；
  表格支持搜索/排序/拖列宽/导出 CSV；主题浅色/深色/跟随系统，密度紧凑/宽松（令牌见 `src/styles/tokens.css`，见 [ADR-0016](docs/adr/0016-layout-and-layer-consolidation.md)）。

前端按职责分层：`src/app/`（入口、路由、布局）、`src/api/`（契约与客户端）、`src/features/`（pages / panels / charts / editors）、
`src/shared/`（通用控件与纯函数）、`src/state/`（轮询、SSE、偏好、各域 hook）、`src/styles/`（令牌与样式分层）。
完整使用说明见 **[用户手册](docs/guides/user-guide.md)**。

## 打包

```powershell
# Windows 安装程序（开箱即用，本机模式不需要 JVM / 不需要装 Rust）
powershell -ExecutionPolicy Bypass -File scripts/package.ps1
powershell -ExecutionPolicy Bypass -File scripts/package.ps1 -SkipNative -SkipFrontend   # 复用已有产物
```

- **Windows**：`scripts/out/SECS Simulator_<版本>_x64-setup.exe`（Tauri NSIS）。桌面壳内嵌前端，并带 `secs-sim.exe`
  （原生镜像）作本机后端；右上角「连接」可切到远程服务端（本机后端自动停止），选择记在 `connection.json`。
  关闭窗口只最小化到托盘（本机后端继续跑）；托盘右键可「显示窗口 / 打开日志目录 / 打开数据目录 / 退出」。
  构建需要 JDK 25（推荐 GraalVM）+ Node + Rust 工具链。
- **Linux**：`scripts/out/secs-sim-<版本>-linux-<arch>.tar.gz`，由 `scripts/package-linux-native.sh` 在 Linux 上打
  （"模块 jar + 目标机装 JDK"的包**已下线**）。包内是自包含的 `secs-sim` + `web/` + `start-server.sh`，目标机**不需要 JDK**：

```bash
# 前置：mvn -Pnative -pl secs-cli -am -DskipTests package，且前端 dist 已构建
scripts/package-linux-native.sh
tar -xzf scripts/out/secs-sim-<版本>-linux-x64.tar.gz
./start-server.sh -p 8080 -b 0.0.0.0 -w ./work
```

升级与回滚用 `scripts/upgrade-linux-native.sh`（只换程序文件、`work/` 下的数据不动、健康检查不过自动回滚）：

```bash
bash scripts/upgrade-linux-native.sh --dir /opt/secs-sim --service secs-sim   # 升到最新版并重启服务
bash scripts/upgrade-linux-native.sh --dir /opt/secs-sim --check              # 只看有没有新版本
bash scripts/upgrade-linux-native.sh --dir /opt/secs-sim --rollback           # 回到最近一次备份
```

两个入口都会先做版本一致性校验（pom / BuildInfo / 两个 `package.json` / `tauri.conf.json` / `Cargo.toml`），不一致直接失败。

### 发版

走 GitHub Actions（[release.yml](.github/workflows/release.yml)），**不要**在本地打完包手传：

```bash
# 1. 版本号同步到 16 处（pom / BuildInfo / 两个 package.json / tauri.conf.json / Cargo.toml）
# 2. 写 docs/reports/release-notes-<版本>.md（Release 正文取自它，缺了流水线直接失败）
# 3. 提交后打 tag 推送
git tag v3.6.2 && git push origin v3.6.2
```

流水线：版本一致性校验（tag 必须与 `pom.xml` 相等）→ 后端双平台测试 + 前端测试 → Windows 原生镜像冒烟
（READY + `/api/v1/health`）与 NSIS 打包 → Linux 原生镜像冒烟与 tar 包 → 两个产物挂到同一个 Release。
重发/补包用 `workflow_dispatch` 并填 tag，已有 Release 会被补传资产并覆盖。

已安装的客户端/服务端通过顶栏更新入口检查同一个 Release 源：默认仓库 `lingfeng983/secs-simulator`，
可用 `-Dsecssim.update.repo=owner/name` 覆盖、`-Dsecssim.update.apiBase=...` 切换 API 地址（测试/镜像）。
Windows 桌面版可以一键下载并启动安装程序（[ADR-0024](docs/adr/0024-desktop-one-click-install.md)）；
Linux 服务端用 `scripts/upgrade-linux-native.sh` 升级与回滚。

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
   例外只有一种：**对照 E4/E5/E37.1 原文确认为实现缺陷**（不是风格问题），且必须在提交信息里写清条文依据。
   已发生的例外：应答匹配只接受 secondary（E37.1：同 SystemBytes + 对应 secondary）、
   S9F7 非法数据应答（E5：Stream/Function 可识别但数据无法解析时必须回 S9F7）、
   协议层 SML 入口摘除（[ADR-0014](docs/adr/0014-protocol-sml-retired.md)）。
2. **禁止 `--enable-preview`**：预览特性会把 class 文件绑死到具体 JDK，且与 native-image 不兼容。
3. **曲线是时间的纯函数**：不允许在曲线内部累加状态（见 [ADR-0003](docs/adr/0003-pure-curves.md)）。
4. **模板图是纯函数图**：`Template.evaluate` 不得有副作用；一个 SVID 只能有一个生产者（见 [ADR-0004](docs/adr/0004-template-dag.md)、
   [ADR-0020](docs/adr/0020-single-source-value-model.md)）。

## 文档

完整索引见 [docs/README.md](docs/README.md)。

- 使用与配置：[用户手册](docs/guides/user-guide.md) · [Schema v7](docs/guides/schema-v7.md) ·
  [值变化规则](docs/guides/svid-value-model.md) · [SCSP v1](docs/guides/preview-binary.md)
- 决策记录：[docs/adr/](docs/adr/)（0001–0021）
- 发版说明：[docs/reports/](docs/reports/)，最新为 [3.8.1](docs/reports/release-notes-3.8.1.md)
- 标准资料：[E4/E5/E30/E37 中文整理与项目对照](docs/reference/README.md)
- 接口契约：[openapi.yaml](secs-simulator-service/scripts/openapi.yaml)

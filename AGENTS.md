# AGENTS.md

给在本仓库里动代码的 Agent（以及人类贡献者）的操作手册。
README 讲"这是什么、怎么用"，这里讲"改之前要知道什么、改完必须验什么"。

## 1. 最短闭环

```powershell
# 后端门禁：mvn -B test + openapi 契约校验（需要 JAVA_HOME 指向 JDK 25）
powershell -ExecutionPolicy Bypass -File secs-simulator-service/scripts/check.ps1

# 前端门禁：tsc + ESLint 告警 + 界面文案 + Vitest + Playwright（-SkipE2E 可跳过浏览器用例）
powershell -ExecutionPolicy Bypass -File secs-simulator-ui/scripts/check.ps1

# 文档门禁：活文档提到的接口必须在 openapi.yaml 里、产物名必须是当前形态（只需 Python）
python scripts/check-docs.py
```

跑不动全量时的常用降级：

```powershell
cd secs-simulator-service
mvn -B -pl secs-store -am test                          # 单模块（含依赖模块）
mvn -B -pl secs-runtime -Dtest=PlanExecutorTest test    # 单个测试类

npm --prefix secs-simulator-ui test -- device                 # Vitest 按关键字过滤
npm --prefix secs-simulator-ui run test:e2e -- scripts/e2e/device.spec.ts
```

- **原生链路**（`mvn -B -Pnative verify`）慢且需要已构建的 `secs-simulator-ui/dist`，
  日常改动不跑；动到 `secs-cli`、native 配置、`resources/` 或发版前必须跑。
- CI 与本地门禁同源（`.github/workflows/ci.yml`），但 CI 另跑 Windows 腿、`cargo check`
  和契约 job（openapi 快照、前端 `apiUrl` 路径同步、`.ps1` BOM、16 处版本一致性）。**单平台绿不算绿**。
- 静态检查均为**告警模式**（不阻断构建）：后端 `maven-checkstyle-plugin`（`config/checkstyle.xml`）+
  `spotbugs-maven-plugin` 绑在 `test` 阶段；前端 ESLint（`eslint.config.js`，react-hooks 规则为 warn）。
- 覆盖率护栏（只升不降）：后端 `mvn test` 后由 `scripts/check-coverage.py` 对照
  `scripts/coverage-baseline.json` 校验各模块行覆盖下限；前端 `npm run test:coverage`
  的阈值在 `vitest.config.ts`。补测后请同步调高基线/阈值。
- 真实后端 E2E 走 `.github/workflows/e2e-real-nightly.yml`（每日定时 + 手动触发），
  本地等价命令见 README §前端。测试等待用条件轮询（`testsupport.Await`），不要新增裸 `Thread.sleep` 固定等待。

## 2. 硬约束（越界即构建失败或被 CI 拦下）

1. `secs-protocol` **只依赖 JDK，且不得修改**。唯一例外：对照 E4/E5/E37.1 原文确认是实现缺陷，
   并在提交信息里写明条文依据。
2. 模块依赖方向由 `ArchitectureTest` 强制（见 README 的模块表）；反向依赖会直接红。
3. **禁止 `--enable-preview`**：会把 class 绑死到具体 JDK，且与 native-image 不兼容。
4. **曲线是时间的纯函数**（ADR-0003）：曲线内部不得累加状态。
5. **模板图是纯函数图**（ADR-0004）：`Template.evaluate` 无副作用，一个 SVID 只能有一个生产者。
6. 前端**不写死颜色与间距**：一律取 `secs-simulator-ui/src/styles/tokens.css` 的令牌
   （canvas 曲线也一样），否则深色/浅色与密度切换会破。
7. 界面文案过 `secs-simulator-ui/scripts/check-ui-words.ps1`：写"用户能做的事/能看到的结果"，不写实现细节。

## 3. 文件与编码约定

- 代码注释、文档、提交信息一律**中文**；标识符保持英文。
- **含非 ASCII 的 `.ps1` 必须带 UTF-8 BOM**（PowerShell 5.1 会按 ANSI 读无 BOM 文件，中文乱码；
  CI 的 contract job 会逐个文件检查）。新建/重写 `.ps1` 时别把 BOM 弄丢。
- **`*.sh` 必须 LF**（`.gitattributes` 已钉住）；打 tar 包用 Python 的 `tarfile`
  写入权限位，别用 shell `tar`（Windows 宿主会丢可执行位）。
- 版本号、产物名、目录结构是**约定**，改动要同步所有引用点（见 §4、§7）。

## 4. 版本号：一处改动，16 处同步

单一来源是 `secs-simulator-service/pom.xml` 的顶层 `project/version`，其余必须相等：

- 9 个 POM（根 + 8 个模块）
- `secs-runtime/.../runtime/BuildInfo.java` 的 `VERSION`
- `secs-simulator-ui/package.json` + `package-lock.json`
- `secs-simulator-gui/package.json` + `package-lock.json`
- `secs-simulator-gui/src-tauri/tauri.conf.json`
- `secs-simulator-gui/src-tauri/Cargo.toml` + `Cargo.lock`

漏一处：安装包文件名、应用版本与服务端产物会悄悄对不上，且**装得上、跑得起来**——
只有用户来问才暴露。CI 的 contract job 与两个打包脚本都会先校验。

## 5. 改接口的连带改动

1. `secs-simulator-service/scripts/openapi.yaml` —— 唯一权威契约，改接口必须同步；
   path 清单快照（`openapi-paths.txt`）用 `python scripts/check-openapi.py --snapshot` 再生成。
2. 前端 `secs-simulator-ui/src/api/` 的类型与客户端（`types` / 各域模块），再改页面。
3. README 的「HTTP API」分组表（路径 + 方法 + 一句说明）。
4. 会改变设备/配置状态的操作要落审计（`actor/action/target/detail`）。
5. 破坏性语义变更（响应形状、废弃端点）写在发版说明里，历史端点按 `Deprecation`/`Sunset` 头
   过渡，不要静默改形状。
6. 改完跑 `python scripts/check-docs.py`：活文档（根 README、`docs/README.md`、`docs/guides/`）
   里提到的接口必须能在 openapi.yaml 里找到，产物名必须是当前形态（改包名要连文档一起改）。
   发版说明与 ADR 记的是当时的状态，不参与核对、也不要为了过门禁去改它们。

## 6. 数据与运行态

- `config.db` 是设备/主机/模板/配置版本与界面偏好（区域分组）的**真相**；`runtime.db` 是可丢弃的运行态
  （钉值、计划启用态、目录编辑、链路相位、执行台账、周期运行态），`--reset-runtime` 能重建。
- 改库结构必须递增 schema 版本，并在 `Schema` 的 `CONFIG_MIGRATIONS` /
  `RUNTIME_MIGRATIONS` 补一条对应 `Migration`（只写变化、语句幂等、整链单事务）；
  不要静默就地 ALTER。`--allow-schema-reset` 只是「没有迁移路径或迁移失败」时的
  兜底（备份后重建），旧程序打开新库仍直接拒绝启动。
- 设备**不自动启动**（ADR-0019）：进程起来后界面里都是「停止」，点「启动」才监听 HSMS。
  `--config` 是"导入并立即启动"的显式动作，别把它改成默认行为。
- 内置模板的播种数据在 `secs-runtime/src/main/resources/seed/*.json`，只补缺失项；
  改字段要同时考虑已存在的库（升级路径）与原生镜像的 classpath 资源。

## 7. 打包与发版

- **Windows**：`scripts/package.ps1` → `scripts/out/SECS Simulator_<版本>_x64-setup.exe`
  （内含原生 `secs-sim.exe`，打包前会真跑一遍 READY + `/api/v1/health` 冒烟）。
- **Linux**：`scripts/package-linux-native.sh` → `scripts/out/secs-sim-<版本>-linux-<arch>.tar.gz`
  （自包含可执行文件，目标机**不需要 JDK**）。曾经的"模块 jar + 目标机装 JDK"包已下线，
  不要再把它加回来。
- **发版**：推 `v<版本>` tag 触发 `.github/workflows/release.yml`；不要本地打包手传。
  发版说明固定在 `docs/reports/release-notes-<版本>.md`，缺了流水线直接失败——
  这个路径不要挪。

## 8. 文档

- 活文档：根 `README.md`、`docs/README.md`、`docs/guides/`、`docs/adr/`。
  **代码行为变了就同步它们**，别让 README 描述一个不存在的接口或脚本。
- 发版说明：`docs/reports/release-notes-*.md`，只追加不改写（发出去的正文要能对得上）。
- 一次性产物（评审报告、QA 截图、脚本输出）**不入库**；要留证据就写进提交信息或发版说明，
  历史版本看 git 历史。
- 新决策写 ADR（`docs/adr/NNNN-title.md`），并在 `docs/README.md` 的 ADR 小节里加一行。

## 9. 不要做的事

- 不要提交构建产物与本地状态：`target/`、`scripts/out/`、`node_modules/`、`dist/`、
  `secs-simulator-gui/src-tauri/resources/`、`.run/`、日志与 `*.jsonl`（`.gitignore` 已覆盖）。
- 不要为了过测试而放宽断言（尤其跨线程顺序、时序相关用例）；
  这类用例的红通常是真 bug 或真实不确定性，先定位再改。
- 提交与推送由任务明确要求时才做；提交信息用 conventional commits（如 `fix(package): …`）。

## 10. 异常处理口径

2026-12-17 全仓空 catch 审计（89 处仅注释/空体）后的分类约定，新增与改动代码一律照此执行：

1. **必须上抛**：领域/配置/存储/协议错误（`ConfigException`、`StoreException`、`IOException`、
   `Secs*Exception` 等）交给调用方映射成响应或结果；不要在底层转成 `null`/空值吞掉。
2. **捕获后记录并降级**：日志落盘、监听器回调、后台线程循环、SSE 推送失败——至少记一条
   `Log.warn/error`（或记入 `lastError` 供状态接口暴露），再继续/降级。
3. **可忽略（必须写注释说明「为什么没有更安全的去处」）**：`close()` 的二次失败、停机收尾、
   对端已断开、测试收尾，以及冻结的 `secs-protocol` 既有实现。禁止无注释空 `catch`；
   `catch (Exception ignored)` 只允许出现在这一类里。

存量例外：`secs-protocol`（冻结模块）的既有空 catch 不因注释缺失而修改；
其余生产代码仅剩 `AuditLog.rotate` / `MessageLog.rotate` 关闭旧流两处，已注明失败由下一次写入暴露。

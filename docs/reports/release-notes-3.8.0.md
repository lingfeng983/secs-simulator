# 3.8.0 发布说明

发布日期：2026-12-26
类型：功能版（远程更新检查与桌面一键安装、首次体验/连接诊断/协作提示；并入原定 3.7.1 的修复与工程加固；无数据库迁移）

这一版让程序自己知道"有没有新版本"，桌面版把更新做成"两次点击"；同时补上首次进入的引导、
配置与运行态不一致的就地修正、一屏看懂的连接诊断，以及"谁在改这台设备"的协作提示。
3.7.0 之后原定 3.7.1 的修复（新建设备/主机不自动启停、安全响应头、版本/契约/文档门禁、
覆盖率护栏）一并随本版发布。

## 一、远程更新检查（ADR-0022）

- 后端新增 `GET /api/v2/system/update`：代理读取 GitHub Releases 最新发布，与当前版本比较，
  返回最新版本、更新说明、发布页与按文件名归类的产物（`windows` / `linux` / `macos` / `other`）。
- 更新源固定 `lingfeng983/secs-simulator`，可用系统属性 `secssim.update.repo=owner/name` 覆盖；
  API 根地址默认 `https://api.github.com`，可用 `secssim.update.apiBase` 覆盖（镜像）。
- 成功结果缓存 10 分钟，`refresh=1` 强制刷新；GitHub 不可达、配额受限或响应异常回 502，
  正文带 `error=update-check-failed` 与可读原因。检查走 HTTP 层慢请求池（连接 5 秒 / 整请求 10 秒超时）。
- 版本比较：去掉前导 `v`，核心段逐段按数字比较，`-` 后缀为预发布（旧于同核心正式版）。
- 顶栏新增更新入口：后端可用时启动检查一次，有新版本时出现提示点；弹窗展示当前/最新版本、
  更新说明、**版本差异摘要**（当前版本与最新版之间的各个正式发布，新→旧）与按当前平台排序的下载项。
- 桌面壳新增 `open_external` 命令，外链交给系统浏览器打开，避免 webview 被导航走。
- 检查只提示、失败不弹全局提示、不阻塞启动；内网访问不了 GitHub 时不影响任何既有功能。

## 二、桌面一键安装与 Linux 升级脚本（ADR-0024）

- 后端新增 `POST /api/v2/system/update/download`：只接受这次发布里的产物、只接受 Windows 安装包、
  文件名不含目录或空格、单个产物上限 300 MiB；落盘到 `<work-dir>/updates/`，返回路径、大小与
  SHA-256，下载动作落审计。
- 桌面壳 `install_update` 再卡三道：父目录必须叫 `updates`、文件名必须以 `-setup.exe` 结尾且只含
  字母数字与 `._-`、文件必须真实存在。
- 不自动下载、不静默安装：弹窗先给「下载安装包」，下完再给「启动安装程序并退出」，两步都由用户点；
  启动后先停本机后端再退出应用，安装位置与选项在向导里确认。
- **边界写明**：没有产物签名校验，保证是 HTTPS + 主机白名单（`github.com` / `*.githubusercontent.com`
  或显式配置的更新源）+「必须是这次发布里的文件」+ 大小与发布页一致；只在 Windows 桌面版可用，
  浏览器里仍只有下载链接。
- 新增 `scripts/upgrade-linux-native.sh`：Linux 服务端升级与回滚，只换程序文件、`work/` 下数据不动、
  健康检查不过自动回滚；支持 `--check` 只查新版本、`--rollback` 回到最近一次备份。

## 三、首次体验

- 后端新增 `POST /api/v2/devices/demo` 与工作台「创建演示设备」入口：内置 `demo-etch` / `demo-cvd`
  两套演示配置，名字与端口自动避开已占用，**只入库、不启动**。
- 首次进入给出三步引导；SVID / CEID / RPTID / ECV / Trace 等术语支持悬浮解释。

## 四、配置生效与连接诊断

- 配置保存成功但运行中的设备还没按新配置跑时，配置页就地给「应用到运行中 / 重载这台设备」，
  不用再回工作台找按钮。
- 设备清单行尾新增「诊断」：一屏给出 启动 → 端口监听 → 主机连接 → 上线 四步的状态与下一步，
  能直接点的动作就放在对应项旁边。

## 五、协作：署名与编辑提示（ADR-0023）

- 界面可声明用户名（顶栏用户名按钮）：`X-Secs-Actor` 请求头，值为百分号编码的 UTF-8，后端
  规整（去控制字符、压缩空白、截断 40 字符）后写入审计；未声明仍记 `local`。
  **定位是"知道是谁"而不是"证明是谁"**：可冒名、无权限跟随。
- 编辑占用提示（不是锁）：配置页打开期间每 15 秒 `POST /api/v2/devices/{id}/editing` 续期、
  离开时 `DELETE` 撤销，45 秒不续期自动失效；`GET /api/v2/devices/editing` 供清单给被他人
  编辑的设备打「他人编辑中」标记。登记表只在内存，不进数据库、无需迁移；并发保护仍由
  `If-Match`（409）负责，不拦保存。

## 六、帮助、文档与门禁

- 按 `?` 的帮助卡片上半张改为**当前页面的情境帮助**，按所在页面给出能做的事。
- 用户手册修正已下线的 Linux 包名与"目标机需 JDK"的过期说明。
- 新增 `scripts/check-docs.py` 文档一致性门禁（活文档提到的接口必须在 `openapi.yaml` 里、
  产物名必须是当前形态），接入 CI 契约 job 与 README。
- 修复本机 npm 配代理时 Playwright `webServer` 就绪探测走代理导致 120 秒超时的问题：
  把回环地址钉进 `NO_PROXY`（不放宽任何断言）。
- 新增 ADR-0022（远程更新检查）、ADR-0023（用户名声明与编辑占用）、ADR-0024（桌面端一键安装）。

## 七、并入的 3.7.1 修正（原定 2026-12-23，未单独发布）

- **新建设备/主机只落记录、不自动启停**（承接 Issue #1）：单台与批量新建只保存配置
  （`startNow: false`），主机清单与模板套用新建停在断开态（`connect: false`），启动/连接在
  动作列操作；设备模板 E2E 先等首轮渲染再统计行数，修复夜间流水线偶发失败；
  `release.yml` 手动触发的 tag 改为经环境变量传入脚本。
- **访问控制语义与响应头**（ADR-0021 修订 ADR-0018 第 2、3 条）：无鉴权但不放行不可信来源的
  浏览器跨站写（403 `cross-origin-write-blocked`），可信来源才回显 `Access-Control-Allow-Origin`；
  所有响应统一带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、
  `Referrer-Policy: no-referrer`；绑定非回环地址且未启用 TLS 时启动输出 `WARN`。
- **版本与契约门禁**：新增 `scripts/check-version.py` 统一校验 16 处版本同步点（9 个 POM、
  `BuildInfo`、两个 `package.json` + lock、`tauri.conf.json`、`Cargo.toml` + `Cargo.lock`），
  CI 与打包脚本共用；`check-openapi.py` 新增扫描前端 `apiUrl(...)` 模板字面量，端点形状必须
  存在于契约内；`.security/` 加入 `.gitignore`。
- **测试与覆盖率护栏**：新增 25 条运行时/接口用例与安全响应头断言；后端新增
  `scripts/check-coverage.py` + `coverage-baseline.json` 按模块行覆盖下限校验（只升不降），
  前端 `vitest.config.ts` 设覆盖率下限。
- **大类拆分**：`types.ts` 拆出 `typesClient.ts`（入口不变）、`ConfigHandler` 拆出
  `RegionsCodec`、`Log` 拆出 `LogFormat`。
- **测试稳定性**：消除监听器同步应答在关停时的中断吞噬竞态（`SessionManualSendTest` 等）。

## 八、升级须知

- 版本号为 **3.8.0**；**无数据库迁移**，`package.json` / `package-lock.json` / `Cargo.lock` 已对齐。
- **新建设备/主机不再自动启动/连接**（Issue #1 的预期行为变化）：升级后在清单动作列手动启动/连接。
- **远程更新检查需要访问 `api.github.com`**：内网不可达时只影响更新弹窗，不影响既有机能；
  可用 `-Dsecssim.update.repo=...` / `-Dsecssim.update.apiBase=...` 切换更新源。
- **桌面一键安装仅 Windows 桌面版可用，且无签名校验**；不自动下载、不静默安装；回退靠重装旧安装包。
  Linux 服务端使用 `scripts/upgrade-linux-native.sh --dir <安装目录>` 升级或 `--rollback` 回滚。
- **未鉴权定位不变**：非浏览器客户端仍可读写设备控制、报文历史与审计；远程部署请配合防火墙/网段控制
  或 `--tls-keystore`。

## 九、新增与变更接口

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/v2/system/update` | 检查 GitHub 最新发布（`refresh=1` 跳过缓存）；带更新说明与版本差异摘要 |
| `POST` | `/api/v2/system/update/download` | 把本次发布的 Windows 安装包下到工作目录（只下载不安装） |
| `POST` | `/api/v2/devices/demo` | 创建演示设备（内置演示配置；名字与端口自动避让；只入库不启动） |
| `GET` | `/api/v2/devices/editing` | 查询谁正在编辑哪些设备（协作提示，45 秒不续期自动失效） |
| `POST` / `DELETE` | `/api/v2/devices/{id}/editing` | 声明 / 撤销「我在编辑这台设备」（不拦保存） |

## 十、验证

| 项目 | 结果 |
|---|---|
| 后端门禁 `check.ps1` | 9 个模块 `mvn -B test` 全过（1047 条用例，0 失败 0 跳过）；覆盖率基线校验通过（合计 59.3%，`secs-runtime` 55.0%）；Checkstyle 与 SpotBugs 告警模式随门禁执行 |
| OpenAPI 契约 | 85 个 path，`$ref` 全部可解析，path 快照一致；前端 63 个端点形状全部在契约内 |
| 前端门禁（tsc + ESLint + 文案 + Vitest） | 通过；Vitest 77 个文件 / 509 条用例通过 |
| Mock E2E | 86 passed / 24 skipped |
| 版本与文档一致性 | 16 处版本同步点全部 3.8.0；`check-docs.py` 通过（6 个活文档 / 63 处接口引用 / 85 条 path） |
| 桌面壳 | `cargo check` 通过 |

产物由 `.github/workflows/release.yml` 在推送 tag `v3.8.0` 后自动构建并挂到同一个 GitHub Release：

| 产物 | 平台 | 前置 |
|---|---|---|
| `SECS Simulator_3.8.0_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-3.8.0-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

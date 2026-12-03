# 3.5.4 发布说明

发布日期：2026-12-03
类型：缺陷修复版（全量评审 P0/P1 落地 + 开发期噪音治理 + 发版流程上流水线）

这一版有两类内容。一是 3.5.3 之后合入的全量评审 P0/P1 修复（7 条 P0、71 条 P1，
逐条记录见 [全量评审报告](../reports/full-review-2026-12-03.md)）。二是**开发与发版体验**：
后端没启动时 Vite 终端被代理错误刷屏的问题从根上断掉，发版改由 GitHub Actions
产出两个平台的安装包。

## 一、升级须知（行为变更）

| 变化 | 之前 | 现在 | 影响面 |
|---|---|---|---|
| 超限请求体状态码 | `400 bad-body` | `413 body-too-large` | 依赖状态码的脚本/前端分支 |
| 浏览器跨站写请求 | 照常执行 | `403 cross-origin-write-blocked` | 只影响带 `Origin` 的跨站请求；curl / 无 `Origin` 的脚本不变 |
| 集合端点路径 | 前缀匹配，`/api/v1/sessionsabc` 回 200 空集合 | 精确匹配，回 404 | 拼错路径的调用方 |
| 值定义变量名写错 | 能保存、能启动，运行期只留一行日志 | 保存时拒绝（`UNKNOWN_EXPR_VARIABLE` / `UNKNOWN_CURVE_VARIABLE`） | 已有配置可能需要修正 |
| 事件计划 id 重复 / AfterEvent 成环 | 能保存，运行期静默异常 | 保存时拒绝 | 同上 |
| SML 报文头 | 语法上无法表达"不带 W 的 primary" | 新增 `NW`（no wait） | 主动发送不需要回复的 primary 时可用 |
| 事件计数 `emitted` | 发送完成即累加 | 入队投递后异步累加 | 只看计数做同步断言的脚本要改为等收包 |
| 链路事件台账 | 无上限 | 每实体保留 2000 条 / 7 天 | 长期运行实例的历史台账会被裁剪 |
| 并发请求 | 无上限 | 512 并发门，超出回 503 | 极端压测时可能见到 503 |
| 全局 `readJson` 空正文 | 返回 `undefined` | 非 204 的空正文抛 `empty-body` | 依赖静默空值的调用方 |

配置文档格式、数据库 schema、HTTP API 形状不变，无需迁移。

## 二、开发期：后端没启动时终端刷屏

后端停着的时候界面每 2 秒轮询一次，每次都要过 Vite 代理。以前有两个问题叠在一起，
终端一分钟能滚出上百条 `http proxy error: /api/v1/templates`：

- **自激循环**（主因）：`useToasts` 返回的通知对象此前是
  `useMemo(..., [toasts, ...])`——每弹一条提示就换一个新引用。而调用方普遍把
  `notifier` 写进 effect 依赖（如模板清单加载的 `useEffect(..., [client, notifier])`），
  于是"请求失败 → 弹错误提示 → notifier 换引用 → effect 重跑 → 再请求"形成闭环。
  **修复**：`toasts` 改为 getter 从 ref 取最新值，对象本身引用稳定，`useMemo`
  依赖只剩三个动作函数。提示条照常显示，不再触发依赖它的 effect 重跑。
- **逐条打印**：Vite 默认把每条代理错误连堆栈一起打出来。**修复**：挂
  `customLogger`，只对「代理错误 + 连接类错误码」做 10 秒窗口折叠，并带上被折叠
  的条数；构建失败、插件异常等其它错误原样交给 Vite，不会被吞掉。

实测 65 次代理错误从"65 段堆栈"降到 2 行（每 10 秒一行）。两个回归用例
（`useToasts.test.tsx`、`TemplatePage.test.tsx`）做了反向验证：把修复改回旧写法后
全部失败（模板页那个直接超时，正是死循环的表现）。

## 三、发版：走 GitHub Actions

以前发版只能在 Windows 本机跑 `scripts/package.ps1`，Linux 包还得手工传。现在
`.github/workflows/release.yml` 一条流水线出全部产物：

| 产物 | 平台 | 目标机要求 |
|---|---|---|
| `SECS Simulator_<版本>_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-server-<版本>-linux.tar.gz` | Linux | 需 JDK 25+ |
| `secs-sim-<版本>-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

```bash
# 1. 版本号同步到 14 处（pom / BuildInfo / 两个 package.json / tauri.conf.json / Cargo.toml+lock）
# 2. 写 docs/reports/release-notes-<版本>.md（Release 正文取自它，缺了流水线直接失败）
# 3. 打 tag 推送
git tag v3.5.4 && git push origin v3.5.4
```

流水线依次做：版本一致性校验（tag 必须与 `pom.xml` 相等）→ 后端双平台测试 +
前端测试 → 原生镜像冒烟（READY + `/api/v1/health`）→ 打两个平台的包 → 挂到同一个
GitHub Release。重发/补包用 `workflow_dispatch` 并填 tag，不必删 tag 重推。

配套加了 `scripts/package-linux.sh`（JVM 包，Linux 侧入口）与
`scripts/package-linux-native.sh`（原生包），本地能用同一条命令复现 CI 产物。

**发版过程中修掉的四个"包打得出来但用不了"的缺陷**：

1. `.sh` 被检出成 CRLF → 目标机 `bad interpreter`。加 `.gitattributes`
   固定 `*.sh text eol=lf`。
2. Windows 的 Git Bash 会把 `secs-sim` 补成 `secs-sim.exe`，"Linux 原生包"里
   装进 MZ 头的 Windows 程序。加 ELF 魔数校验拦截。
3. NTFS 不保存 Unix 权限位，`chmod +x` 在 Windows 上是空操作，归档里
   `start-server.sh` 是 `-rw-r--r--`。改用 Python `tarfile` 显式写 `TarInfo.mode`。
4. `tar | grep -q` 配合 `pipefail` 时，grep 提前退出触发 SIGPIPE（141），
   好包被判成坏包。改成先落盘再 grep。

## 四、全量评审 P0/P1（3.5.3 之后合入）

7 条 P0 与 71 条 P1 的完整清单、每条的文件位置与守卫用例见
[全量评审报告](../reports/full-review-2026-12-03.md)。摘要：

- **P0（会丢数据 / 拖垮进程）**：opener 线程泄漏、集合端点前缀匹配、跨站写防护
  可被 DNS rebinding 绕过、日志轮转失败风暴、压测 `AbortSignal` 未透传、
  `localStorage` 抛异常打死所有请求、换配置后保存按钮永久 loading。
- **P1**：功能正确性 16 条、API 契约 14 条、性能与内存 15 条、样式 2 条、
  可访问性 14 条、测试有效性 10 条。
- **集成阶段补修**：`TrustedOrigins` 的 IPv6 前缀误判（会把 `fd.evil.com`
  当内网地址放行，等于重新打开 DNS rebinding）、`FieldRow` 的 `aria-labelledby`
  挂错位置导致 Playwright 命中两个元素、批量建设的问题列表被前端丢弃、
  后端新增的 `DISCONNECTED` 状态未纳入前端四态判据。

## 五、验证

| 检查 | 结果 |
|---|---|
| 后端 `mvn -B test` | 通过 |
| 前端 `tsc --noEmit` | 通过 |
| 前端文案门禁 `check-ui-words.ps1` | 通过（145 文件 / 7459 条文案） |
| 前端 Vitest | 57 文件 / 365 用例全过 |
| 打包冒烟（原生 exe） | READY + `/api/v1/health` 回 `ok=true` |
| Windows 安装程序 | 19.9 MB，`SECS Simulator_3.5.4_x64-setup.exe` |
| Linux JVM 包 | 16 MB，`start-server.sh` 权限 `-rwxr-xr-x` |
| Vite 代理降噪 | 65 次错误 → 2 行日志 |

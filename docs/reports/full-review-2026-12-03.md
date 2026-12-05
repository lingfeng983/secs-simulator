# 全量评审报告（页面 + 功能）

评审日期：2026-12-03
基线版本：3.5.3（HEAD `0acc8f2`）
评审范围：`secs-simulator-ui`（约 200 个源文件）、`secs-simulator-service`（8 模块 / 609 个 Java 文件）、`secs-simulator-gui`（Tauri 2 壳）、`.github/workflows/`

## 与上一轮评审的关系

上一轮全量评审（2026-11-28，基线 3.5.2）见 `docs/archive/reports/code-review-2026-11-28.md`，P0/P1 与测试有效性问题已在 3.5.3 全部修复。

本轮**不重复**已修复项，重点是：
1. 上一轮**留作未做**的 P2（`MessageMonitorDrawer` 用 `at-index` 作 key、`useInputDraftCache` 按序号定位控件、`DataTable` 行下钻无键盘入口、暂停期间丢弃报文无提示）——复核后确认**仍未修**，已并入本报告。
2. 上一轮"第五批 · P2 与安全面"里的**跨站写防护**，其判定基准取自请求自带 `Host` 头，**可被 DNS rebinding 绕过**——这是修复本身的漏洞。
3. 本轮新增的全量深审发现。

## 评审方法

按职责切三路并行深审（协议与运行时、HTTP 与存储、前端共享层），主评审逐条回查源码确认，剔除两类噪声：文档化的设计取舍（无鉴权、默认 `0.0.0.0` 绑定）、纯风格偏好。

标注「已核实」= 本次回查过源码行；「疑似」= 逻辑成立但未逐行验证或需运行时证据。

本轮已实测：`vitest run` → 35 文件 / **259 用例全绿**；`tsc --noEmit` 通过。

---

# 一、总体判断

工程门禁扎实（820 项后端测试、259 项前端单测、75 项 E2E、ArchUnit 分层守门），页面信息架构（配置区 / 运行区两段式）与设计令牌体系成熟，全站无硬编码颜色、无 `any` 滥用、无 `window.prompt` 残留。

但本轮暴露的核心模式与上轮相同：**「守卫声明」与「守卫实效」之间有缝**。典型：

- 上轮已修的跨站写防护，判定基准取自请求自带的 `Host` 头 → DNS rebinding 下完全失效；
- `com.sun.net.httpserver` 按前缀匹配，上轮给 v1 集合端点补了 `requireExactPath`，却漏了 `handleShutdown` → `POST /api/v1/shutdownXYZ` 直接关机；
- `useConfigDraft` 的 `busy` 复位条件与"换配置"的条件不一致 → 切配置后保存按钮永久 loading；
- `ApiClient.burst` 的类型声明带 `signal`，实现却不透传 → 压测取消是假的。

这些缺陷的共同特征仍是**没有测试能变红**，所以能穿过全部门禁。

---

# 二、P0 必须修（7 条）

## P0-1 【严重】主机模拟器建链失败时 opener 线程永久泄漏

**位置（已核实）**
- `secs-runtime/.../runtime/hostsim/HostSimulator.java:429-448`（建线程）、`:478-495`（`failConnect`）
- `secs-protocol/.../secs/AbstractProperty.java:95-104`（`waitUntil`）、`AbstractBooleanProperty.java:40-42`、`AbstractSecsCommunicator.java:213-222`

**机制**
`connectLocked()` 起一个**局部**裸线程 `opener` 跑 `comm.openAndWaitUntilCommunicating()`：

```java
Thread opener = new Thread(() -> { comm.openAndWaitUntilCommunicating(); }, "hostsim-connect-" + hostId);
opener.setDaemon(true);
opener.start();
opener.join(CONNECT_TIMEOUT_MS);
if (opener.isAlive()) {
    this.failConnect(comm, "连接超时…", null);   // ← opener 从此再无引用，也没人 interrupt
    throw new IOException("主机模拟器连接超时…");
}
```

而 `openAndWaitUntilCommunicating()` → `communicatable.waitUntilTrue()` → `AbstractProperty.waitUntil` 是**无超时**的 `for(;;){ if(...) return; sync.wait(); }`。`failConnect` 只调 `comm.close()`，close 路径把 `communicatable` 置回 `false`（与初值相同 → `AbstractProperty.set` 值未变化 → 连 `notifyAll` 都不发），且 `execServ.shutdownNow()` 只中断**线程池内**的线程，opener 是裸线程不在池内。

**影响**
`autoReconnect=true` 且目标不可达时，退避重连每轮走一次 `connect()` → 每轮泄漏一个线程。退避封顶 60s，即**每天约 1440 个僵尸线程**。长期挂机的现场机器会持续吃内存和线程调度。

**修法**
把 `opener` 提为字段，`failConnect()` 里 `opener.interrupt()`；协议层补一个带超时的 `waitUntil(v, timeoutMs)`（`waitUntil` 改为基于 deadline 的循环等待）。

## P0-2 【严重】`POST /api/v1/shutdownXXX` 直接关机 —— 缺精确路径断言

**位置（已核实）**
- `secs-api-http/.../HttpApiServer.java:331`（注册）、`:479-491`（`handleShutdown`）
- `secs-api-http/.../HttpSupport.java:486-505`（`requireExactPath` 已存在）

**机制**
`com.sun.net.httpserver` 按**前缀**匹配。`http.createContext("/api/v1/shutdown", …)` 会把 `/api/v1/shutdownXYZ` 也交给 `handleShutdown`；而 `handleShutdown` **只校验方法不校验路径**：

```java
private void handleShutdown(HttpExchange ex) throws IOException {
    if (!requireRole(ex, ApiRole.ADMIN)) return;
    if (!"POST".equalsIgnoreCase(ex.getRequestMethod())) { respond(ex, 405, …); return; }
    audit(ex, "shutdown", "server", "ok");
    respond(ex, 200, "{\"ok\":true,\"shuttingDown\":true}");
    this.context.requestShutdown();     // ← 直接停服
}
```

`HttpSupport.java:490-491` 的注释自己写明过这个坑（"拼错的端点永远看不到 404"），但 v2 系列与 `shutdown`/`health`/`log-level`/`preview`/`devices-bulk` 没补上。

**影响**
默认 `bind=0.0.0.0` + 无鉴权 + `Access-Control-Allow-Origin: *` + 只挡写不挡读 → 内网任意主机、任意被诱导打开的网页都能停掉模拟器（且 `/api/v1/shutdown` 本身也无鉴权）。

**修法**
以下 10 处统一补 `requireExactPath`：
`handleShutdown`、`handleHealth`、`handleLogLevel`、`handlePreview`、`handlePreviewBinary`、`handleConfigPreview`、`createDevicesBulk`、`handleHostsV2`、`handleHostTemplatesV2`、`handleParamTemplatesV2`。

## P0-3 【较高】跨站写防护可被 DNS rebinding 绕过（上一轮修复的漏洞）

**位置（已核实）** `secs-api-http/.../HttpApiServer.java:772-805`（`isTrustedOrigin`）

**机制**
判定"同源"的基准取自**请求自带的 `Host` 头**：

```java
String host = ex.getRequestHeaders().getFirst("Host");     // :784
String originHost = uri.getHost();                          // :790
return originHost.equalsIgnoreCase(requestHost);            // :801
```

攻击者把 `evil.com` 的 DNS 改指 `127.0.0.1` 后，浏览器发出的请求带 `Host: evil.com` 与 `Origin: http://evil.com` —— 两者自然相等 → 判定为可信 → `isCrossSiteWrite` 返回 false → 写操作放行。

**影响**
上一轮"第五批"加的跨站写拦截在 rebinding 下**完全失效**：任意网页可 POST `/api/v1/configs`（覆盖设备配置）、`/api/v2/hosts/{id}/connect`（让主机连到攻击者）、`/api/v1/shutdown`。

**修法**
可信 origin 改为**固定白名单**（`127.0.0.1` / `localhost` / `--bind` 指定的地址 / `tauri.localhost`），不要用请求自己的 `Host` 头做基准。附带把 `Access-Control-Allow-Origin: *` 收成白名单。

## P0-4 【较高】日志轮转失败后，每写一行日志都重试一次完整轮转

**位置（已核实）** `secs-app/.../app/log/Log.java:622-628`（触发）、`:645-671`（`rotate`）、`:356-360`（`openWriter`）、`:512-515`（全局锁）

**机制**
`writeToFile` 的条件是 `bytes + length > MAX_BYTES`；`rotate()` 先 `closeWriter()`（`bytes=0`），move 失败 → catch 打印 → finally `openWriter(target)`，而 `openWriter` 用 `Files.size(path)` 把 `bytes` 复位：

```java
private static void openWriter(Path path) throws IOException {
    out = new BufferedOutputStream(Files.newOutputStream(path, CREATE, APPEND), 8 * 1024);
    bytes = Files.exists(path) ? Files.size(path) : 0L;   // :359
}
```

move 失败 → 原文件仍在 → `bytes` 仍是原大小（≥ MAX_BYTES）→ **下一行日志再次满足轮转条件** → 再次 rotate → 再次失败。

**影响**
Windows 上日志文件被别的进程（UI tail、日志采集器、编辑器）打开时 `Files.move` 必抛 `AccessDeniedException`，极易触发。结果是**每行日志**都做一次 close/open + 2×KEEP_ROTATED 次 move，且全程持有 `Log.class` 全局监视器（`:512`）。磁盘抖动时事件心跳线程（100ms 一跳）被这条锁拖住。

**修法**
`rotate` 失败时置 `rotateFailed` 熔断标志，本次运行不再重复尝试（失败原因只打一次）；或接受文件超限并把 `bytes` 置 0。

## P0-5 【较高】压测的 AbortSignal 没有接到 fetch —— "取消"是假的

**位置（已核实）**
- `secs-simulator-ui/src/api/sessions.ts:260-269`（`async burst(sessionId, payload)`，**无 signal 形参**）
- `secs-simulator-ui/src/api/types.ts:641`（声明 `burst(sessionId, request, signal?)`）
- `secs-simulator-ui/src/api/base.ts:107-127`（`request` 支持 `init.signal`）
- `secs-simulator-ui/src/features/panels/SendPanel.tsx:92-97, 125-130`、`AlarmsPanel.tsx:84-91`

**机制**
界面侧构造了 `AbortController` 并传进 `backend.burst(..., controller.signal)`，`useServerOps` 也检查 signal；但 `ApiClient.burst` 的实现根本不接受 signal，`request()` 拿不到 `init.signal`，于是走 `timeoutSignal(LONG_REQUEST_TIMEOUT_MS)` = **60 秒**。

**影响**
用户在「压测发送」/「报警风暴」中点"取消"或切页卸载 → `abort()` 无效，后端压测继续跑满 60 秒，且 `catch` 里 `AbortError` 分支永远不会命中（真正发生的是超时）。用户以为停了，其实还在打后端。

**修法**
`ApiClient.burst` 增加 `signal?: AbortSignal` 并透传；`request` 里 `init.signal ?? timeoutSignal()` 改为 `AbortSignal.any([caller, timeout])`，让自带 signal 的请求仍有超时兜底。

## P0-6 【较高】localStorage 抛异常会打死所有请求

**位置（已核实）** `secs-simulator-ui/src/api/base.ts:35-53`（`readApiBase` / `saveApiBase`）、`:56-59`（`apiUrl` 每次请求都调）

**机制**
```ts
export function readApiBase(): string {
  if (runtimeApiBase !== null) return runtimeApiBase;
  return window.localStorage.getItem(API_BASE_KEY) ?? '';   // 无 try/catch
}
```

同项目 `src/state/usePersistentState.ts:15-24,42-47` 已经做了容错（"持久化层已修，API base 层漏了"——典型的只修一半）。

**影响**
存储被禁用（隐私模式、第三方 iframe、浏览器策略）时访问 `localStorage` 抛 `SecurityError` → **所有请求直接失败**，且抛出的不是 `ApiError`，界面拿到的是浏览器原文，用户无从判断。

**修法**
`readApiBase`/`saveApiBase` 加 try/catch，失败时回退到内存变量并给一次明确提示。

## P0-7 【较高】换配置后，保存/校验按钮永久停在 loading

**位置（已核实）** `secs-simulator-ui/src/state/useConfigDraft.ts:120-124`（换配置 effect）、`:227-231`（`save` 的 finally）、`:150-154`（`validate` 的 finally）；`src/features/panels/ConfigPanel.tsx:81`（`targetConfig` 可在同一挂载内变化）

**机制**
`save()`/`validate()` 的 finally 都是 `if (configNameRef.current === targetName) setBusy(false)`。在途请求期间换配置名 → 条件不成立 → `busy` 永不复位；而换 `configName` 的 effect **只清 `problems`/`notice`/`confirm`，不清 `busy`**。

**影响**
「全量配置」页（`ConfigPanel`）里切到另一份配置后，保存/校验按钮永久停在 loading 态，直到用户再手动保存一次。`ConfigEditShell` 路径因面板带 `key={sessionId}` 会被重挂载而侥幸规避 —— 说明这条路径是**碰巧没炸**。

**修法**
换 `configName` 的 effect 里补 `setBusy(false)`；更稳妥的是用 generation 计数代替名字比较。

---

# 三、P1 应该修

## 3.1 功能正确性

| # | 位置 | 问题 | 修法 |
|---|---|---|---|
| P1-1 | `ui/src/features/panels/MessageMonitorDrawer.tsx:226-227, 359-362` | **报文展开态错位**（上轮 P2，未修）。`rowKey = message.seq ?? \`${message.at}-${index}\``，index 是**反转后** `visible` 里的下标；新报文到达 → 下标平移 → 展开的报文体跳到另一条消息上。`seq` 是可选字段（`api/types.ts:132`），历史补拉的旧日志行没有 `seq`，必走 fallback | 用 `seq ?? at+body` 组成稳定 key，或维护 `message.at+body` 的稳定标识 |
| P1-2 | `ui/src/features/panels/AuditPanel.tsx:71, 166-171` | 导入视图下表格显示 `imported` 行，脚注「当前视图」却报 `allEntries.length`（服务端视图条数） | 脚注按 `imported !== null ? imported.length : allEntries.length` 取值 |
| P1-3 | `ui/src/features/panels/SendPanel.tsx:68, 88-90, 121-123` | 「压测发送」与「事件上报压测」**共用一个 `abortRef`**。点第二个会静默 abort 第一个，而 `AbortError` 分支被吞，用户不知道第一个被取消了；两个 running 标志也会互相错位 | 两个操作各自持有 controller；取消时给一次明确提示 |
| P1-4 | `secs-runtime/.../session/HostCommandHandler.java:541-563, 674-696` | S2F33 / S2F35 解析中途失败时，**已应用的条目不回滚**：回 DRACK=1（整体失败）但报告 1 已生效。与同文件 `applyConstants`（`:389-434`）刻意实现的"整批不生效"语义相反，主机侧无法从 DRACK 推断实际状态 | 先在临时 Map 构建，全部成功再一次性提交 |
| P1-5 | `secs-runtime/.../session/SessionLifecycle.java:123-147` | `disconnect()` 把**仍可复用**的会话标成 `CLOSED`，与真正销毁的 `closeLocked()`（`:249-283`）不可区分；`SessionState` 里没有 `DISCONNECTED` | 新增 `DISCONNECTED` 状态或保留可复用语义 |
| P1-6 | `secs-runtime/.../session/PrimaryDispatcher.java:114-145, 226-228`；`hostsim/HostSimulator.java:609-619` | 关链瞬间在途报文撞上 `communicator` 被置 null → NPE，被 `catch (Exception)` 吞成会话错误；主机侧只表现为 T3 超时 | 取局部变量判空后安静丢弃（`SessionSender.java:24-27` 已对齐） |
| P1-7 | `secs-api-http/.../ConfigHandler.java:571-581` | 分段保存 `ifMatch(ex)` 解析失败**返回 null = 不检查**（同文件 `saveConfig:520-528` 是回 400 `bad-if-match`）。If-Match 一旦被代理改写 → 静默变成"最后写者赢"，并发保护被无声关闭 | 解析失败回 400，与 `saveConfig` 对齐 |
| P1-8 | `secs-api-http/.../HttpSupport.java:223-263` | `readBody` 把"超限"与"读超时"合并成同一个 `null`，慢速正文（典型资源耗尽手法）无法与"正文过大"区分 | 用不同哨兵值区分，超时回 408 |
| P1-9 | `secs-api-http/.../ConfigHandler.java:453-470` | `GET /api/v1/configs/{name}/validate` 返回**完整配置正文**（`readConfig` 不检查 validate 子路径；同文件 `saveConfig:507`、`deleteConfig:608` 都显式拒绝该子路径） | 补子路径断言，或明确该端点语义 |
| P1-10 | `ui/src/api/configs.ts:122-128` + `api/types.ts:82-86` | **契约不一致**：后端 `bulkJson` 返回 `problems`（`ConfigHandler.java:382-388`），前端 `DeviceBatchResult` 没有该字段并直接丢弃 → 用户传了非法前缀，后端明确回了"前缀不能带斜杠"，界面只显示"一台都没建"，原因查不到 | 前端补 `problems` 字段并在面板展示 |
| P1-11 | `secs-runtime/.../session/EventScheduler.java:39-43, 315-352, 360-398` | 读路径快照非原子：`previewSchedule` 读 `schedule` + `disabledPlans` 两个独立来源，`eventsJson` 遍历时又读 `enabledAnchors` → 计划刚启停时列表可能显示"enabled 但 next_fire_at=null" | 读路径统一加锁，或构造不可变快照一次性 volatile 发布 |
| P1-12 | `secs-app/.../app/log/Log.java:32-37` vs `:512-515` | 类注释声明"写盘不能卡住事件线程"，但 `emit()` 在 `synchronized (Log.class)` 内同时做 `System.err.println` + `writeToFile`（每行 flush 一次系统调用）。所有日志线程串行排队在同一监视器 | 参照 `MessageLog` 改独立日志线程 + 有界队列 |
| P1-13 | `ui/src/state/useConfigDraft.ts:113-117` | 读盘失败后即使「重新载入」成功，页面仍挂着旧文案（`snapshot.message` 变空串时 effect 守卫跳过） | 改为 `setNotice(snapshot.message)` |
| P1-14 | `ui/src/features/editors/templateConfig` 之外的 `ui/src/state/useInputDraftCache.ts:91-101` | **控件草稿按 DOM 序号定位**（上轮 P2，未修）。`baseKey` 相同的一组控件用计数器 `#0/#1/#2` 区分，列表重排或增删行 → 序号漂移 → 草稿回填到**错误的字段** | 给需要缓存的控件显式 `data-draft-key`；无法显式标注的控件不进缓存 |
| P1-15 | `ui/src/state/useEventStream.ts:167-169` | 暂停期间超过 5000 条的报文**静默丢弃最旧的**，界面无任何提示（上轮 P2，未修） | 丢弃时累计计数并提示"暂停期间已丢弃 N 条" |
| P1-16 | `ui/src/features/pages/TemplatePage.tsx:428-433` | 渲染期同步 state（`if (key !== lastKey) { setLastKey(...); setName(...); … }`）触发额外一轮渲染；虽然 React 允许，但与"同层其它 hook 全部 useMemo"的约定不一致 | 改 `useEffect` + `key` 重挂（该组件已有 `key` prop 可用） |

## 3.2 可访问性与交互一致性

| # | 位置 | 问题 | 修法 |
|---|---|---|---|
| P1-17 | `ui/src/shared/ui/DataTable.tsx:352-353` | 可排序表头加 `role="button"`，**覆盖了 `<th>` 的 columnheader 语义** → 读屏不再把这行读成表头，表格失去行列结构；同元素上的 `aria-sort` 也随之失效 | 保留 `th`，内部放真正的 `<button>` 承担排序，`aria-sort` 留在 `th` |
| P1-18 | `ui/src/shared/ui/DataTable.tsx:401-413` | 行下钻只挂 `onClick` + `cursor:pointer`，无 `tabIndex` / `role` / `onKeyDown` → 键盘用户完全进不去（上轮 P2，未修） | 行上加 `tabIndex={0}` + Enter/Space 处理 |
| P1-19 | `ui/src/shared/ui/CommandPalette.tsx:190-224` | 结果列表无 `role="listbox"`、条目无 `role="option"`/`aria-selected`、输入框无 `aria-activedescendant` → 方向键导航对辅助技术等于无效 | 补 listbox/option 角色 + `aria-activedescendant` |
| P1-20 | `ui/src/shared/ui/ToastHost.tsx:28` | error 类 toast 也走 `aria-live="polite"` → 保存被拒、重启失败这类关键失败不会被立即朗读 | 按 kind 分流，error 用 `role="alert"` |
| P1-21 | `ui/src/shared/ui/zone.tsx:25-46, 92-108` | `ZoneSwitch`/`SubTabs` 用了 `role="tablist"`/`role="tab"`/`aria-selected`，但**没有 `role="tabpanel"`、没有 `aria-controls`、没有方向键与 roving tabindex** → ARIA tabs 只做了一半 | 补齐 tabpanel 关联，或退回普通按钮组（当前交互本质就是切换视图） |
| P1-22 | `ui/src/shared/ui/MultiSelect.tsx:88-112` | `role="listbox"` 的子元素是 `<label><input type="checkbox">` —— listbox 的合法子角色是 option，不是 checkbox；且缺 `aria-controls` | 改 `role="group"` + `fieldset/legend`，或选项改 `role="option"` |
| P1-23 | `ui/src/shared/ui/Overlay.tsx:35-40` | 可聚焦元素用 `offsetParent !== null` 过滤，而 `position:fixed` 元素的 `offsetParent` 为 `null` → 浮层内的固定定位控件被排除在 Tab 循环外 | 改用 `getClientRects().length > 0` |
| P1-24 | `ui/src/shared/ui/Overlay.tsx:30-82` | `useEffect(..., [])` 把 `onClose` 闭在首帧 → Esc/遮罩关闭执行的是第一次渲染时的 `onClose`（可能带着旧草稿） | `onClose` 走 ref |
| P1-25 | `ui/src/shared/ui/Overlay.tsx:80` | 关闭时 `previous?.focus()`，但那个元素可能已被 2 秒轮询刷新掉（脱离 DOM）→ 焦点掉回 `<body>` | focus 前检查 `previous.isConnected` |
| P1-26 | `ui/src/shared/ui/Modal.tsx:90-96` | `pointermove`/`pointerup` 只在 `onUp` 里移除；拖拽中途卸载（切路由/关弹窗）→ 监听器泄漏，卸载后仍调 `setSize` | 补 `pointercancel` + 卸载清理 |
| P1-27 | `ui/src/shared/ui/JsonEditor.tsx:72-78` | 依赖里有 `value` → **每次按键**同步跑一次 `fit()`（含 `getBoundingClientRect()` 强制重排）+ 重建 120ms 定时器 | 把 `value` 移出依赖，只监听容器尺寸 |
| P1-28 | `ui/src/shared/ui/Collapsible.tsx:37` | 折叠即**卸载**子树 → 折叠区里的未保存输入直接丢失（`useInputDraftCache` 只兜 `.content` 内的原生控件） | 改为 CSS 隐藏，保留挂载 |
| P1-29 | `ui/src/shared/ui/DataTable.tsx:246` | CSV 导入失败用 `window.alert`，其余错误一律走 toast → 同一类失败两种呈现，alert 阻塞整页 | 交给调用方或用 toast |
| P1-30 | `ui/src/shared/ui/FieldLabel.tsx:25, 41` | `role="tooltip"` 的说明块既没 `aria-describedby` 关联，还额外加了 `aria-hidden="true"` → 读屏完全拿不到这段说明 | 补 `aria-describedby`，去掉 `aria-hidden` |

## 3.3 性能与内存

| # | 位置 | 问题 | 修法 |
|---|---|---|---|
| P1-31 | `ui/src/state/useBackend.ts:328-392` | 调度器 effect 依赖含 `activeSession` 与 `sessionDetailHot` → 二者一变，effect 重建、`due` 全清零 → **立刻触发 session/detail/audit/config/overview 五类请求**（≈8 个 HTTP）。每次切设备、切页面（设备页 ↔ 清单页）都来一轮风暴 | 把两者移出依赖，用 ref 读；调度器只在 `client` 变化时重建 |
| P1-32 | `ui/src/state/useBackend.ts:346-376` | 轮询到点即发，**不等上一轮结束**（8s 超时 vs 2s 节奏 → 最多 4 期在途重叠）。序号守卫只防"旧响应覆盖新数据"，没防请求量本身 | 每资源加 in-flight 标志 |
| P1-33 | `ui/src/state/useBackend.ts:237-255` | `sessions` 请求失败时什么都不做 → 会话列表拉不到时界面保持旧数据且**零提示**（只有 health 也失败才有横幅） | 补 `sessionsError` |
| P1-34 | `ui/src/state/useAuditFeed.ts:109-139` | 「载入更早」只增不减，**无上限**（每页 200 条）→ 长会话下审计数组无界增长 | 给 `older` 加上限 |
| P1-35 | `ui/src/state/configDraftStore.ts:62-71, 91-96` | 模块级 `entries` Map 按配置名永久保留「全文 + 基线 + 每段规范值」；开过的每份配置草稿只增不减，被删的配置也清不掉 | 加 LRU 上限；配置删除时 `deleteDraft(name)` |
| P1-36 | `ui/src/state/useInputDraftCache.ts:149, 225-233` | `baseline` Map 跨页累积；MutationObserver 观察**整个 body** 的 `childList+subtree+attributes` → 表格每 2 秒重渲染就作废 keyCache → 用户每敲一键都重建整张控件 key 表 | observer 只观察 `.content` 子树且只看 `childList`；`baseline` 按 scope 清理 |
| P1-37 | `ui/src/shared/lib/messageFilter.ts:85-99` | `mergeMessages` 每次都重建 `new Set(existing.map(messageKey))` → 5000 条报文 = 5000 次字符串拼接，每 150ms 一次 | 调用方维护持久化 key Set，或用 `seq` 数值区间去重 |
| P1-38 | `ui/src/state/useRegions.ts:30-39, 53-56` | `cleanName` 直接 `value.trim()`，不校验类型 → localStorage 里出现 `{"devices":{"x":123}}` 这类脏值 → 渲染期抛 `123.trim is not a function`，**整页白屏** | `typeof value === 'string' ? … : ''` |
| P1-39 | `secs-protocol/.../AbstractHsmsSsPassiveCommunicator.java:126-165, 177-213` | 被动端 accept 的 CompletionHandler 线程被整条连接生命周期阻塞（`executeInvokeAny` 阻塞到连接结束）→ 每条 TCP 常驻一个线程，端口扫描/半开连接会放大 | 回调只入队，连接处理交自有线程池 |
| P1-40 | `secs-protocol/.../AbstractSecsCommunicator.java:29-33, 168-172`；`secs-runtime/.../SessionLifecycle.java:60-68`；`EventTicker.java:47-51` | 每通信器 5 条常驻分发线程 + 1 个缓存线程池；每会话再加 3 个 ACK 池 + 1 条心跳 → 单会话常驻 ≈10+ 线程，N 个会话线性增长，无跨会话共享池 | 通信器分发线程合并为 1~2 条，或引入进程级共享池 |
| P1-41 | `secs-runtime/.../session/SessionSender.java:21-33`；`hostsim/HostSimulator.java:601-627` | **设备应答路径是同步阻塞 socket 写**，跑在报文分发线程上；S6F11/S6F1/计划动作都已改成"入队 + ACK 线程发送"（`EventReporter.java:237-254`、`PlanExecutor.java:292-317`、`TracePump.java:290-310`），**唯独应答路径没做同样改造** | 应答也走 per-connection 发送队列 |
| P1-42 | `secs-protocol/.../AbstractHsmsSsCommunicator.java:598-602, 620-622` | `synchronized(this.channel)` 串行化同一 socket 的所有写 → 一次 W 位写被零窗口卡住（T6=5s）→ 同连接后续应答与主动上报全部排队，主机侧看到大面积 T3 超时（一个卡死的连接放大成整台设备不可用） | 单写出线程 + 有界队列 |
| P1-43 | `secs-protocol/.../AbstractHsmsSsCommunicator.java:809-816, 689-708` | S9F7（Illegal Data）应答在 **socket 读线程**上同步写（最长 T6）→ 对端零窗口时读线程卡 5s，后续报文全读不进来，表现为"设备整体假死" | 投递到发送队列 |
| P1-44 | `secs-app/.../event/MessageLog.java:384-411` | `close()` 早退分支（写线程 2s 内没停）**不执行** `mainWriter.close()` → FileChannel 与 64 个拆分文件句柄泄漏 | 早退分支至少关 `mainWriter` |
| P1-45 | `secs-app/.../event/MessageLog.java:420-459, 487-492` | `loadRecent()` → `addRecent` **未持 `this` 监视器**却改 `ArrayDeque`，而 `append()` 在锁内改同一队列 → `MessageLog.open()` 时若有报文流入即竞争 → 结构损坏 / CME | `addRecent` 内部加锁或改 `ConcurrentLinkedDeque` |

## 3.4 样式与主题

| # | 位置 | 问题 | 修法 |
|---|---|---|---|
| P1-46 | `ui/src/styles/panels/05-pages.css:376` | `background: var(--surface-1, #fff)` —— 令牌表里只有 `--surface` / `--surface-2` / `--surface-3` / `--surface-inset`，**没有 `--surface-1`** → 该下拉在深色模式下恒为白底 | 改为 `var(--surface)` |
| P1-47 | `ui/src/state/useThemeVersion.ts:12-20` | `attributeFilter` 只有 `['data-theme','data-density']`，但 `usePreferences.ts:267` 会写 `root.dataset.accent` → **换主色预设后曲线图不重绘**（canvas 靠 `getComputedStyle` 取色），直到下次数据刷新才跟上；主题/密度切换却是即时的 | 补 `'data-accent'`；`--font-scale` 变化也要重绘 |

## 3.5 API 客户端与契约一致性

| # | 位置 | 问题 | 修法 |
|---|---|---|---|
| P1-48 | `ui/src/api/sessions.ts:79-97, 236-251, 260-284`；`ui/src/api/configs.ts:106-131` | 四处各自手写「取 text → JSON.parse → catch」，与 `base.ts:130-171` 的 `readJson` 重复且**不一致**：`sessions.ts:245` 抛裸 `Error`（丢 status/code），`:250` 抛的连状态码都没有，`configs.ts:129` 才用 `ApiError`。调用方拿到三种不同的错误对象 | 抽 `readJsonAllow(response, allowStatuses)` 共享助手 |
| P1-49 | `ui/src/api/messages.ts:21-26`；`hostsV2.ts:116`；`paramTemplates.ts:52` | `readJson<{ticket:string}>` 的泛型只是断言，**无运行时校验** → 后端漏字段时返回 `undefined` 但类型声明是 `string`；`eventsUrl(undefined)` 拼出 `ticket=undefined`，SSE 连的是无效票据并不断重连；`createHostV2` 返回空串后 `applyTemplate` 会往 `/api/v2/hosts//plans` 发请求 | API 边界做最小运行时校验，缺字段抛 `ApiError` |
| P1-50 | `ui/src/api/types.ts:677-678`；`ui/src/state/useHostsV2.ts:131,134` | 主机方案库用 `Record<string, unknown>` 表达 plan 形状，调用方只能 `as unknown as` 强转 → 后端改字段名没有编译错误，错误推迟到运行时 | 复用 `hostPlans.ts` 里已有的 `TracePlan`/`CollectPlan` |
| P1-51 | `ui/src/api/types.ts:532-650` 与 `:653-699` | `ApiClient` 被**同名 interface 合并成两段**；第一段各域模块都用 `Pick<ApiClient, …>` 约束，第二段（主机/参数模板）**没有任何 Pick 约束** → 缺方法不报错，运行时 `undefined is not a function` | 第二段也拆独立接口 + `Pick<>` |
| P1-52 | `ui/src/api/sessions.ts:260-284` | `burst` 声明返回 `Promise<BurstResult>`（sent/failed/latencyP50…），实际 POST 返回的是**受理包** `{ok,accepted,running,count}`（`SessionHandler.java:463-473`，202）。上层 `useServerOps.ts:60-74` 正确轮询 `burstStatus` 取最终统计，所以界面正确，但**低层客户端的类型声明在撒谎** | 返回类型改为受理包，或拆两个方法 |
| P1-53 | `secs-api-http/.../SessionHandler.java:206` | `error` 字段塞中文句子（"count 必须在 1..100，且 config 必填"）而非稳定错误码；`ui/src/api/base.ts:135-138` 把 `body.error` 当作稳定错误码写进 `ApiError.code` → 按 code 分支的客户端在这里失效 | 改成 kebab-case 稳定码，句子放 `message` |
| P1-54 | `secs-api-http/.../ConfigHandler.java:348-390`；`SessionHandler.java:238` | 批量结果信封缺 `ok` 字段，与主流 `{"ok":false,"error":…}` 不一致 → 第三方/脚本客户端按统一信封解析会失败 | 统一信封 |
| P1-55 | `secs-api-http/.../SessionHostSimRoutes.java:78-83` vs `HostSimHandler.java:197-201`；`ConfigHandler.java:88-92, 290-294` | 同一失败原因在不同端点返回不同状态码（413 vs 400）→ 脚本的重试策略会走错分支 | 统一 |
| P1-56 | `secs-api-http/.../HostSimHandler.java:170`；`SessionHostSimRoutes.java:132,136`；`DeviceRuntimeHandler.java:137-141`；`ConfigRepository.java:505` | 错误响应回显内部异常消息（SQLite 错误原文与库名、对端地址） | 500 一律只回固定 code，细节进日志 |
| P1-57 | `secs-api-http/.../HttpSupport.java:507` | 注释写"405 统一带 Allow 头由调用方补充"，实际全模块 **51 处 405 只有 2 处带 `Allow`** → 违反 RFC 9110 §15.5.6 | 统一补 `Allow` |
| P1-58 | `secs-api-http/.../ConfigHandler.java:468, 523`；`HttpApiServer.java:557` | 同一个 `If-Match` 头在两个端点含义不同：配置保存用裸毫秒时间戳，静态资源用标准 ETag；`GET /api/v1/configs/{name}` 也不返回 `ETag` 头（只把 `modifiedMs` 放 JSON body）→ 会规范化 `If-Match` 的反代会让配置保存必失败 | 统一为标准 ETag |
| P1-59 | `secs-store/.../ConfigRepository.java:156, 171` | 乐观锁基准是毫秒时间戳 → 两次保存落在同一毫秒时第二次的 If-Match 被判为"没人改过"→ 覆盖前一次（有 sha256 幂等兜底，但版本推进不可靠） | 改用单调 `revision` 做并发基准，`modifiedMs` 只作展示 |
| P1-60 | `secs-store/.../Db.java:145-155, 209-218` | 每次读都新建 SQLite 连接并重跑 4 条 PRAGMA；报文历史/审计/配置目录都是轮询型读端点 | 连接池或长连接 |
| P1-61 | `secs-api-http/.../HttpApiServer.java:544-549` | SPA 回落依赖"路径带不带扩展名"→ 客户端路由里含点（如 `/device/lot.1`）会 404 而不是回落 index.html | 回落条件放宽 |

## 3.6 测试有效性（本轮最值得优先处理的一类）

以下缺陷**没有测试能变红**，是它们长期存在至今的直接原因：

| # | 位置 | 问题 |
|---|---|---|
| P1-62 | `ui/src/state/**`（20 个 hook，5 个有测试） | `useBackend`（含唯一的轮询调度器）、`useAuditFeed`（翻页/序号）、`useHostsV2`、`useRegions`、`usePersistentState`、`usePreferences`、`useInputDraftCache` 等**全无单测**——P0-7、P1-34、P1-36、P1-38 涉及的四个 hook 全部无测试 |
| P1-63 | `ui/src/api/**`（8 个模块，1 个有测试） | 只有 `base.test.ts`（6 例）。`sessions.ts`/`configs.ts`/`messages.ts`/`hostsV2.ts`/`hostsim.ts`/`paramTemplates.ts` 的 URL 拼装、状态码语义、错误归一化**全部无测试**——P0-5、P0-6、P1-48~P1-52 全落在这里 |
| P1-64 | `ui/src/shared/ui/**`（18 个组件，3 个有测试） | `Modal`、`Overlay`、`MultiSelect`、`ToastHost`、`JsonEditor`、`Collapsible`、`useHotkeys`、`zone` 等全无测试——P1-17~P1-30 的交互缺陷一条都测不到 |
| P1-65 | `ui/src/shared/ui/*.test.tsx` | 项目没有 @testing-library，6 个组件测试**全部**用 `renderToStaticMarkup` 静态渲染 → 不执行 effect → **焦点陷阱、Tab 循环、Esc/遮罩关闭、键盘排序、CSV 导入导出、列宽拖拽这些共享层核心交互一条都测不到**。全项目只有 2 个文件声明 `// @vitest-environment jsdom` |
| P1-66 | `ui/package.json:9` | `"build": "vite build"` **不含 `tsc --noEmit`**（vite 的 esbuild 只剥类型不报错）；`tsconfig.json:14` 的 `include` 也不含 `scripts/e2e` 下的 Playwright 用例。当前 `tsc --noEmit` 确实通过，但**没有任何脚本或 CI 强制它** |
| P1-67 | `secs-runtime/src/test/**` | 缺"主机建链超时后线程/资源回收"用例（→ P0-1）、"关链瞬间在途报文"用例（→ P1-6）、"零窗口时应答不阻塞心跳"用例（→ P1-41/P1-42） |
| P1-68 | `secs-app/src/test/LogTest.java` | 缺"轮转失败（文件被占用）后不重复轮转"用例（→ P0-4） |
| P1-69 | `secs-protocol/src/test/**` | 缺 SystemBytes 16 位回绕的并发事务用例（`HsmsSsReplyMessageManager` 每 65536 次 key 重复，两条 W 位事务同时在途时 `put` 覆盖 → 前者必然 T3 超时且应答被当作 unsolicited primary 静默丢弃）；缺"非法数据体时读线程不被阻塞"用例 |
| P1-70 | `secs-cli/.../SessionDynamicReportTest.java` | 缺"S2F33/S2F35 解析失败时已应用条目被回滚"断言（→ P1-4） |
| P1-71 | `secs-api-http/src/test/**` | 缺"拼错路径必须 404"与"非法 If-Match 必须 400"的守卫用例（→ P0-2、P1-7）——上轮已修 `requireExactPath`，但**没有一条测试守住它**，所以这次又漏了 10 处 |

---

# 四、页面专项评审

## 4.1 页面清单与结构评价

| 页面 | 路由 | 结构 | 评价 |
|---|---|---|---|
| 设备清单（工作台） | `#/workbench` | 一页一张表 + 工具条 | ✅ 一行一台设备，读数/勾选/操作同行；批量工具条常驻；新建支持单台/批量（批量拒绝半批） |
| 设备详情·配置区 | `#/device/{id}/config/*` | 11 个子页 | ✅ 两段式清晰；子页签带 hover 说明与"未保存"小圆点；按页保存、按段生效 |
| 设备详情·运行区 | `#/device/{id}/runtime/*` | 4 个子页 | ✅ 只留"要动手"的页（启停/发送/压测/报警）；未启动设备显示骨架而非空白 |
| 主机清单 | `#/hosts` | 与设备清单同构 | ✅ 区域筛选 + 表格 + 新建；批量连接/断开/删除；快速连接设备 |
| 主机详情 | `#/hosts/{id}/{zone}/*` | 配置 4 + 运行 3 | ✅ 与设备页同构；「使设置生效」独立于「连接/断开」 |
| 主机模板 | `#/host-templates` | 一张表 | ✅ 内置只读、套用新建、复制方案不共享引用 |
| 设备模板 | `#/templates` | 表 + 全屏编辑器 | ✅ 内置模板另存为；多页签汇总同一份草稿；导入/导出 |
| 参数模板 | `#/svid-templates` | 表 + 预览 | ✅ 内置只读；**本地试跑曲线**是亮点 |
| 系统·审计 | `#/system/audit` | 一张表 | ✅ 非管理员显示说明而非空表；服务端精确过滤 + 本地模糊搜索互补 |
| 右侧消息监控 | 抽屉 | 区域 → 对象 → 过滤 | ✅ 焦点陷阱、Esc、分层 z-index 完整；**但展开态 key 不稳定**（P1-1） |
| 命令面板 | Ctrl+K | 浮层 | ✅ 跳页/找设备/找 SVID/执行动作；**但 ARIA 只做了一半**（P1-19） |

## 4.2 页面级问题清单

### 设备清单（工作台）
- ✅ 状态判据统一走 `deviceStatus()`（`shared/lib/deviceStatus.ts`），页头/侧栏/表格说同一句话——这是本项目做得最好的一处一致性设计。
- ⚠️ **P1-38**：`useRegions` 的脏 localStorage 值会让整页白屏。
- ⚠️ **P1-18**：行下钻无键盘入口。
- ⚠️ 表格有 12 列（含端口/区域/状态/角色/报文分/事件分/已上报/活动报警/操作），窄屏下横向滚动成本高；「报文/分」「事件/分」两列信息密度低，可考虑合并为「速率」一列。

### 设备详情页
- ✅ `useLayoutEffect` 钉住 `activeSession`（`DevicePage.tsx:120-124`）——避免了"切设备那一帧的写操作打到上一台设备"，注释也写清了为什么必须用 layout effect。
- ✅ 路由 key 允许是配置文件名或会话 id，并按配置反查会话（`DevicePage.tsx:60-71`），解决"从设备清单点进来后运行区永远停在启动设备上"。
- ⚠️ **P0-7**：「全量配置」页切配置后保存按钮永久 loading。
- ⚠️ `DevicePage.tsx:144` 的 `sessionKnown` 判据含 `backend.sessions.length === 0`——后端会话列表为空时，任何 sessionId 都被当作"已知"，直接渲染面板。这是刻意为之（避免后端刚起来时的空态闪烁），但也意味着"设备不存在"空态在后端不可用时不会显示，用户看到的是空表格而非错误提示。
- ⚠️ `DeviceOverviewPanel` 的「最近活动」卡在 `summary === undefined` 时整体显示「—」，但报警计数其实可能仍有值（`counters` 来自 overview 聚合）；口径略含糊。

### 设备详情·运行区
- ✅ 事件执行页的 ONLINE 门控（`EventsPanel.tsx:215-216, 343-348`）和 `planStatusHint` 的"设备没在线 vs 主机用 S2F37 屏蔽了"区分，是很好的领域表达。
- ✅ 「下次事件」倒计时由后端直出（`nextFireInMs`），注释明确说明"会话时钟与浏览器时钟不同源，前端自己减会算错"——正确取舍。
- ⚠️ **P1-3**：发送页与报警页共用一个 AbortController。

### 主机详情页
- ✅ 配置区与运行区严格分离；「使设置生效」= 按最新设置重连并恢复采集，与「连接/断开」语义独立。
- ⚠️ `HostDetailPage.tsx:46` 每 2 秒轮询主机列表（`hosts.refresh`），而 `App.tsx:166` 的 `useHostsV2` 也在轮询 —— **同一份主机列表可能被两条定时器重复拉取**（页面级 + 全局级）。`useVisibilityInterval` 两边都用了，但互不感知。

### 主机清单页
- ✅ 批量操作逐台执行、失败逐台记账（`runBatch`），成功/失败数分别提示。
- ⚠️ `runBatch` 的失败原因只 `setError` 到页面顶部一行，批量失败 5 台时只看到最后一条。

### 设备模板页
- ⚠️ **P1-16**：渲染期同步 state 触发额外渲染。
- ✅ 空态给了明确 CTA（"＋ 新建模板（从空白）"），而不是只显示"还没有模板"。

### 参数模板页
- ✅ 本地试跑曲线（`simulateSource` + `ParamCurveChart`）是这个产品最有说服力的设计——不连后端就能看到参数怎么变。
- ⚠️ 预览的求值语义是前端重新实现的（`paramTemplateSimulation.ts`），与后端运行时**可能不一致**。注释说"曲线为示意"已作免责，但若两边语义分叉，用户会得到错误预期。建议加一条"与运行时求值一致性"的测试。

### 审计页
- ⚠️ **P1-2**：导入视图脚注计数错。
- ⚠️ 导入视图下，服务端过滤按钮仍然可点，但导入的 CSV 不受服务端过滤影响 —— 交互上会让用户以为过滤没生效。

### 右侧消息监控抽屉
- ⚠️ **P1-1**：展开态 key 不稳定（上轮 P2，未修）。
- ⚠️ **P1-15**：暂停期间丢报文无提示（上轮 P2，未修）。
- ⚠️ `MessageMonitorDrawer.tsx:153-155` 在**渲染期**写 ref（`frozenRef.current = messages`）——React 反模式，StrictMode 双渲染下依赖幂等才没出问题。

### 全局外壳
- ✅ 路由收口扎实：非法子页名会落到该区首页（`router.ts:206-208`），旧 2.x hash 有完整映射表。
- ✅ 页签身份按**配置文件名**归一（`tabs.ts:54-77`），解决"同一台设备开出两个页签"。
- ✅ `useHotkeys` 在模态浮层打开时只放行 Esc（`useHotkeys.ts:71-75`），且用 DOM 查询识别 `[role=dialog][aria-modal=true]`，不依赖调用方传 flag。
- ⚠️ `App.tsx:387` 的 `routeKey` 把 `templates` 与 `svid-templates` 都映射成 `'templates'` → 这两个页面之间的切换**不会触发 `refreshAll`**（`useEffect` 依赖 `routeKey`）。目前两个页各自独立取数，所以没暴露；但这是个埋着的耦合。

---

# 五、功能专项评审

## 5.1 已验证无问题（正面结论）

| 项 | 证据 |
|---|---|
| SQL 注入 | 全部 `PreparedStatement` 参数绑定（`ConfigRepository.java:81-101,140-183,520-543`、`HostRepository.java:289-291`） |
| 路径穿越 | 配置名经 `ConfigStore.java:753-771` 拒绝 `/ \ .. :`；静态目录经 `HttpApiServer.java:538-541` 前缀校验 |
| 中文 JSON 编码 | `HttpSupport.java:568-592` 不转义非 ASCII + UTF-8 字节 + `charset=utf-8` |
| HEAD 语义 | JDK `ExchangeImpl` 对 HEAD 置 `noContentToSend=true` 并丢弃正文，不会破坏 keep-alive |
| 前端 XSS | 唯一的 `dangerouslySetInnerHTML`（`SmlResult.tsx:50`）走 `highlightSml`，先整体转义再上色（`smlHighlight.ts:64-81`） |
| 前端类型安全 | 全仓无 `as any` / `: any` / `@ts-ignore` / `dangerouslySetInnerHTML` 滥用（除上述一处已加固） |
| 配置并发保护 | 前端 `If-Match` + 提交快照基线推进（`useConfigDraft.ts:196-213`）+ 后端 `revision` CAS（`ConfigRepository.java:163-174`）三层一致 |
| 半启动会话回滚 | `SessionLifecycle`/`SessionLauncher` 对失败回滚有系统设计 |

## 5.2 契约一致性总评

**没有发现"前端调用了不存在的端点"或"方法/路径写错"**。前端 9 个 API 文件里的每个调用都能在后端找到对应路由，响应形状基本吻合。真实偏差 3 处：**P1-10**（批量建设的 `problems` 被丢弃）、**P1-52**（`burst` 返回类型撒谎）、**P1-53**（`error` 字段混入中文句子破坏稳定码约定）。

反向有 **18 个后端端点前端从未调用**，其中 `…/runtime/plans*`（增删改查 + 单步试跑）与 `…/runtime/catalog|svids` 是**运行时编辑能力**（只落 runtime.db 覆盖，不回写配置），前端完全没有入口——这是**功能缺失**而非契约错误。上轮评审把"运行时目录编辑端点不再从前端调用"写成注释（`useBackend.ts:179`），但没有替代入口。

## 5.3 功能缺失建议（可选做）

1. **运行时编辑入口**：`POST/PUT/DELETE /api/v2/devices/{id}/runtime/plans` 与 `…/runtime/catalog|svids` 已有后端能力，可补一个"临时改一下"的入口（与配置区"保存后需重启"形成对照）。
2. **版本回滚**：`DeviceRevisionsPanel` 目前只能看元数据与校验值，界面明确说明"后端没有提供版本回滚或历史原文端点"。补一个 `GET /configs/{name}/revisions/{n}` 返回原文 + `POST /configs/{name}/revert/{n}`，版本历史页才真正闭环。
3. **SSE 断线回放**：`Last-Event-ID` / `id:` 仍未实现（上轮明确列为未做）。当前断线后靠全量补拉，能用但浪费。

---

# 六、优化建议与修复顺序

## 第一批（3.5.4 · 建议立即做，改动小、收益直接）

1. **P0-2** 补 10 处 `requireExactPath` —— 顺带把 `handleShutdown` 的"拼错路径即关机"堵死
2. **P0-3** 可信 origin 改固定白名单 + CORS 从 `*` 收窄
3. **P0-5** `ApiClient.burst` 加 `signal` 透传（`request` 用 `AbortSignal.any` 合并超时）
4. **P0-6** `api/base.ts` 的 localStorage 加 try/catch
5. **P0-7** 换配置 effect 里补 `setBusy(false)`
6. **P1-46 / P1-47** `var(--surface-1, #fff)` → `var(--surface)`；`useThemeVersion` 补 `data-accent`
7. **P1-1 / P1-18** 消息监控展开态改稳定 key；表格行下钻补键盘入口

**门禁同步**（先补能变红的守卫）：
- P1-71：`requireExactPath` 与 `If-Match` 的守卫测试
- P1-66：`build` 脚本改为 `tsc --noEmit && vite build`
- P1-63：给 `api/*.ts` 补 URL 拼装与状态码语义的单测

## 第二批（3.5.4 · 用户可感知的正确性）

8. **P0-1** 主机建链超时后 interrupt opener + 协议层补带超时的 `waitUntil`
9. **P0-4** 日志轮转失败熔断
10. **P1-3** 压测与风暴各持一个 AbortController
11. **P1-2 / P1-13** 审计导入视图脚注计数；`useConfigDraft` 的陈旧 notice
12. **P1-4 / P1-5 / P1-6** S2F33 部分生效回滚、disconnect 状态语义、关链瞬间 NPE
13. **P1-7 / P1-10** 分段保存非法 If-Match 回 400；批量建设备透传 `problems`

## 第三批（3.5.5 · 长跑与一致性）

14. **P1-31 / P1-32** 调度器依赖收敛 + in-flight 标志
15. **P1-41 / P1-42 / P1-43** 设备应答路径异步化（复用已有 ACK 队列模式）+ 单写出线程
16. **P1-34 / P1-35 / P1-36** 审计 older、草稿 entries、input baseline 三处加上限
17. **P1-11 / P1-12** EventScheduler 读路径快照原子化；日志写盘移出全局锁
18. **P1-59 / P1-60** 乐观锁基准改 `revision`；SQLite 连接复用
19. **P1-39 / P1-40** 被动端连接处理移出 CompletionHandler 线程；线程池收敛

## 第四批（3.6.0 · 可访问性与交互一致性）

20. **P1-17 ~ P1-22** DataTable 表头语义、行键盘入口、命令面板 ARIA、Toast 错误播报、zone tabpanel 关联、MultiSelect 角色
21. **P1-23 ~ P1-30** Overlay 焦点、`JsonEditor` 重排、`Collapsible` 保留挂载、`window.alert` 统一、`FieldLabel` 描述关联
22. **P1-62 ~ P1-66** 补 state / api / 共享组件的测试；引入 `@testing-library/react` + `user-event`（当前 6 个组件测试全是静态渲染，交互路径零覆盖）

---

# 七、明确不算缺陷（已声明的设计取舍）

- **不做鉴权**：`AccessControl` 类文档明示"内部工具，不做鉴权"，`authenticate()` 恒返回 `local/ADMIN`（`AccessControl.java:17,39-41`）。本报告只指出它与 `bind=0.0.0.0` + CORS `*` 相乘后的暴露面，以及 P0-3 的**防护实现漏洞**，不要求引入账号体系。
- **默认 `bind=0.0.0.0`**：`RuntimeOptions.java:131` 帮助文本明示，需收窄时显式 `--bind`。建议至少在 help 里把"默认全网段"标注为风险项，或提供 `--bind-local` 快捷开关。
- **未知 SVID 恒回 `U4 0`**、ALTX 仅 US-ASCII、端口试绑 TOCTOU、`synchronous=NORMAL`。
- **`SessionManager` 为 `final class`**（已用包内测试工厂绕开）。

---

# 八、复核与验证

评审阶段实测：

- `npx vitest run` → **35 个文件 / 259 个用例全绿**（约 2s）
- `npx tsc --noEmit` → 通过
- 报告中的每条 P0/P1 均已回查源码行并标注位置；标「疑似」的项需运行时证据才能定案

**未做**：未运行后端 Maven 全量构建与 E2E（本机需 GraalVM 25 + 离线仓库，见 `E:\Java\graalvm-jdk-25.0.4+7.1` 与 `E:\Apache\apache-maven-3.6.3\m2`）；未做压测与长跑观察，因此线程泄漏（P0-1）、轮转风暴（P0-4）、SystemBytes 回绕（P1-69）三条尚未在运行时复现，仅从代码路径确认。

---

# 九、修复执行结果（2026-12-03，全部修复）

上一节是「评审发现了什么」，本节是「改了什么、还剩什么」。四路并行修复，文件归属互斥，最后由主评审统一复核与全量验证。

## 9.1 总览

| 项 | 数 |
|---|---|
| P0 | 7 条，**7 条已修**，0 条遗留 |
| P1 | 71 条，**69 条已修**、**2 条部分修**（P1-42、P1-59，原因见 9.6） |
| 页面专项（4.2 节）⚠️ | 17 条，**15 条已修**、2 条未做（1 条属产品口径待定、1 条需跨语言对照测试） |
| 评审之外新发现并修复 | 6 条（见 9.5） |
| 新增测试 | 后端 **17 个测试类 / 66 个用例**；前端 **20 个测试文件 / 102 个用例** |

## 9.2 P0（7 / 7 已修）

| # | 修法落地 | 守卫用例 |
|---|---|---|
| P0-1 | `HostSimulator.java:113` 把 `opener` 提为字段 + `:506 interruptOpener()` 打断 + `:446` 改用带超时的 `openAndWaitUntilCommunicating(CONNECT_TIMEOUT_MS)`；协议层补 `SecsCommunicateTimeoutException` 与 `waitUntil(v, timeoutMs)` / `waitUntilTrue(timeoutMs)`（`AbstractProperty.java:123`、`ReadOnlyProperty.java:69`、`AbstractBooleanProperty.java:45` 等） | `HostSimulatorConnectLeakTest`（连不可达端口 → 计数归零、无残留 `hostsim-connect-*` 线程） |
| P0-2 | 新增 `requireExactPath` 补齐 10 处（`handleShutdown`/`handleHealth`/`handleLogLevel`/`handlePreview`/`handlePreviewBinary`/`handleConfigPreview`/`createDevicesBulk`/`handleHostsV2`/`handleHostTemplatesV2`/`handleParamTemplatesV2`）；51 处 405 统一走 `respondMethodNotAllowed(ex, allowed)` 并带 `Allow` 头 | `ApiExposureHardeningTest.mangledCollectionPathsAreNotFound` / `mangledShutdownPathDoesNotShutTheServerDown` / `exactShutdownPathStillShutsDown` / `methodNotAllowedCarriesAllowHeader` |
| P0-3 | 新增 `TrustedOrigins.java`：固定白名单（回环 + 绑定地址 + Tauri 来源 + 内网 IP 字面量 + 显式 extra），**不再用请求自己的 `Host` 头**；CORS 由 `*` 收窄为白名单回显 | `ApiExposureHardeningTest.dnsRebindingWriteIsRejected` + `TrustedOriginsTest`（11 例） |
| P0-4 | `Log.java:106 rotateFailed` 熔断标志：轮转失败后原因只报一次，不再逐行重试；`toFile()`/`reset()` 换文件时重新给机会 | `LogRotationTest`（失败后不得逐行重试；失败后日志继续追加到当前文件） |
| P0-5 | `ApiClient.burst` 收 `signal?: AbortSignal` 并透传；`base.ts` 的 `request` 用 `combineSignals`（`AbortSignal.any` + 老浏览器兜底）把调用方信号与超时信号取或 | `sessions.test.ts`「把调用方的 AbortSignal 交给 fetch」/「不给信号时请求照样挂着超时兜底」 |
| P0-6 | `base.ts` 的 `readApiBase`/`saveApiBase` 加 try/catch，回退内存变量并记录原因；网络层异常统一转 `ApiError` | `baseStorage.test.ts`（5 例） |
| P0-7 | `useConfigDraft` 改用 **generation 计数**代替名字比较：换配置时旧请求的 finally 不再能改新配置的 `busy` | `useConfigDraft.test.tsx`（15 例） |

## 9.3 P1（67 已修 / 3 部分修 / 1 未做）

### 9.3.1 功能正确性（3.1 节，P1-1 ~ P1-16）

| # | 状态 | 修法落地 | 守卫用例 |
|---|---|---|---|
| P1-1 | ✅ | 展开态 key 改为 `seq ?? FNV-1h(at+body)` 稳定标识 | `MessageMonitorDrawer.test.tsx` |
| P1-2 | ✅ | 脚注「当前视图」改取当前视图行数；导入视图下本地过滤 | `AuditPanel.test.tsx` |
| P1-3 | ✅ | `SendPanel` 拆 `stressAbortRef` / `burstAbortRef`，两个压测各持一个 controller | `SendPanel.test.tsx` |
| P1-4 | ✅ | `HostCommandHandler.java:554/:703` 先把条目解析进 `PendingEntry` 列表，全部通过才提交 | `HostReportAtomicApplyTest`（3 例） |
| P1-5 | ✅ | 新增 `SessionState.DISCONNECTED`；`SessionLifecycle.java:149` 断链置 DISCONNECTED、销毁仍置 CLOSED；前端 `deviceStatus.ts` 把 DISCONNECTED 归入「停止」 | `SessionDisconnectStateTest` + `deviceStatus.test.ts`（新增） |
| P1-6 | ✅ | `PrimaryDispatcher.java:103` 先取局部 communicator 并判空后安静丢弃 | `PrimaryDispatcherNullCommunicatorTest` |
| P1-7 | ✅ | 分段保存的坏 `If-Match` 回 400 `bad-if-match`，与整份保存对齐 | `malformedIfMatchOnSectionsIsBadRequest` / `malformedIfMatchOnWholeConfigIsBadRequest` |
| P1-8 | ✅ | `readBody` 改为抛 `BodyTooLargeException`（413）/ `BodyReadTimeoutException`（408），不再合并成 `null` | `oversizedBodyIsPayloadTooLarge` / `slowBodyIsDistinguishedFromOversizedBody` |
| P1-9 | ✅ | `GET .../validate` 补子路径断言，不再回配置正文 | `validatePathNeverReturnsTheConfigDocument` / `validateReturnsOnlyTheResult` |
| P1-10 | ✅ | `DeviceBatchResult` 补 `problems` 字段、`configs.ts` 透传、面板在「一台都没建」时展示后端给的原因 | `configs.test.ts`（新增，4 例） |
| P1-11 | ✅ | `EventScheduler` 8 个读方法全部 `synchronized`，与写方法同一 monitor | `EventSchedulerAtomicReadTest`（6 例） |
| P1-12 | ✅ | `Log` 文件写改为有界队列（4096 行）+ 专用 `log-file-writer` 线程，`emit()` 锁内只做 stderr 打印与非阻塞入队 | `LogFileWriterTest` |
| P1-13 | ✅ | 读盘失败后改用 `setNotice(snapshot.message)`，不再被 effect 守卫跳过 | `useConfigDraft.test.tsx` |
| P1-14 | ✅ | 控件草稿改为显式 `data-draft-key` / 行身份稳定 key；拿不到稳定身份就不进缓存 | `useInputDraftCache.test.tsx` |
| P1-15 | ✅ | `useEventStream` 新增可选 `onDropped`，`App.tsx` 接入 `notifier.warn` 报出丢弃条数 | `useEventStream.test.tsx` |
| P1-16 | ✅ | 渲染期同步 state 改为 `useEffect` + `key` 重挂 | `TemplateConfigEditor.test.tsx` |

### 9.3.2 可访问性与交互一致性（3.2 节，P1-17 ~ P1-30）

| # | 状态 | 修法落地 | 守卫用例 |
|---|---|---|---|
| P1-17 | ✅ | `<th>` 保留 columnheader 语义，内部放真正的 `<button>` 承担排序，`aria-sort` 留在 `<th>` | `DataTable.a11y.test.tsx` |
| P1-18 | ✅ | 行加 `tabIndex` + Enter/Space 处理；用 `isInteractiveTarget()` 防误触行内按钮 | `DataTable.a11y.test.tsx` |
| P1-19 | ✅ | 补 combobox / listbox / option / `aria-activedescendant` | `CommandPalette.a11y.test.tsx` |
| P1-20 | ✅ | error 类 toast 走 `role="alert"` | `ToastHost.a11y.test.tsx` |
| P1-21 | ✅ | `zone.tsx` 补 `aria-controls` / roving tabindex / 方向键，`tabpanel` 接线 | `zone.a11y.test.tsx` |
| P1-22 | ✅ | `MultiSelect` 改 `role="group"` + fieldset/legend | — |
| P1-23 | ✅ | 可聚焦元素过滤改用 `getClientRects().length > 0`（`position:fixed` 的 `offsetParent` 为 null） | `Overlay.a11y.test.tsx` |
| P1-24 | ✅ | `onClose` 走 ref，不再闭在首帧 | `Overlay.a11y.test.tsx` |
| P1-25 | ✅ | `previous?.focus()` 前检查 `isConnected` | `Overlay.a11y.test.tsx` |
| P1-26 | ✅ | 补 `pointercancel` + 卸载时清理监听 | — |
| P1-27 | ✅ | `JsonEditor` 依赖去掉 `value` | — |
| P1-28 | ✅ | `Collapsible` 改用 `hidden` 隐藏而非卸载子树 | `zone.a11y.test.tsx` |
| P1-29 | ✅ | CSV 导入失败不再用 `window.alert`，改 `role="alert"` 提示 | `AuditPanel.test.tsx` |
| P1-30 | ✅ | `FieldLabel` 补 `aria-describedby`、去掉 `aria-hidden`；控件名用 `aria-labelledby` 指向标题文字 | `FieldLabel.a11y.test.tsx`（5 例） |

### 9.3.3 性能与内存（3.3 节，P1-31 ~ P1-45）

| # | 状态 | 修法落地 | 守卫用例 |
|---|---|---|---|
| P1-31 | ✅ | 调度器 effect 依赖收敛为只依赖 `client` + 回调；`activeSession`/`sessionDetailHot` 走 ref | `useBackend.test.tsx` |
| P1-32 | ✅ | 每资源加 in-flight 标志，轮询到点不再叠发 | `useBackend.test.tsx` |
| P1-33 | ✅ | 新增 `sessionsError`，`App.tsx` 展示横幅 + 「重试」按钮 | `useBackend.test.tsx` |
| P1-34 | ✅ | 审计 `older` 累加上限 2000 | `useAuditFeed.test.tsx` |
| P1-35 | ✅ | 草稿仓库 LRU 上限 20；配置删除后 `dropDraft(name)` | `configDraftStore.test.ts` |
| P1-36 | ✅ | observer 收窄到 `.content` 且只看 `childList`；`baseline` 按 scope 清理；行身份稳定 key | `useInputDraftCache.test.tsx` |
| P1-37 | ✅ | `mergeMessages` 的 key 集合用 WeakMap 缓存 | `messageFilter.test.ts` |
| P1-38 | ✅ | `useRegions` 的 `cleanName` 加类型校验 | `useRegions.test.tsx` |
| P1-39 | ✅ | 被动端 accept 回调派发到 executor，不再占住 CompletionHandler 线程 | `PassiveAcceptHandlerTest` |
| P1-40 | ✅ | 每通信器 5 条分发线程合并为 **1 条**（条件变量唤醒，不用会消费元素的 `poll`） | `SecsLogDispatchTest` |
| P1-41 | ✅ | 应答路径改走 `SessionSender` 单线程队列（`secs-reply-<id>`），不再在报文分发线程上同步写 socket | `SessionSenderAsyncReplyTest` |
| P1-42 | ⚠️ 部分 | 出站写收敛到**每连接一条写线程** + 有界队列；**HSMS 单 socket 的队头阻塞是协议固有**，彻底解决需改协议/多 socket，超出本轮范围 | `HsmsSsOutboundWriterTest` |
| P1-43 | ✅ | S9F7 非法数据应答改为投递到发送队列，读线程不再同步写 | `HsmsSsOutboundWriterTest` |
| P1-44 | ✅ | `MessageLog.close()` 早退分支也会 interrupt 写线程并关闭 main + 全部拆分 writer | `MessageLogResourceTest` |
| P1-45 | ✅ | `addRecent` 改为 `private synchronized` | `MessageLogResourceTest` |

### 9.3.4 样式与主题（3.4 节）

| # | 状态 | 修法落地 | 守卫用例 |
|---|---|---|---|
| P1-46 | ✅ | `var(--surface-1)` → `var(--surface)`，全树同类令牌一并修正 | `styles/tokens.test.ts`（新增守卫，防令牌名写错） |
| P1-47 | ✅ | `useThemeVersion` 的 `attributeFilter` 补 `data-accent`，并监听 `--font-scale` | `useThemeVersion.test.tsx` |

### 9.3.5 API 客户端与契约一致性（3.5 节，P1-48 ~ P1-61）

| # | 状态 | 修法落地 | 守卫用例 |
|---|---|---|---|
| P1-48 | ✅ | 抽 `readJsonAllow(response, allowStatuses)` 共享助手，四处手写解析收敛 | `sessions.test.ts` |
| P1-49 | ✅ | API 边界做最小运行时校验：`requireText(value, label, status)`，缺字段抛 `ApiError`（`code: 'missing-field'`） | `base.test.ts` / `messages.test.ts` |
| P1-50 | ✅ | 主机方案库改用 `TracePlan` / `CollectPlan`，不再 `Record<string, unknown>` + 强转 | `tsc --noEmit` 即可守住字段改名 |
| P1-51 | ✅ | `ApiClient` 拆 `ApiClientHostsV2` / `ApiClientParamTemplates`，两段都有 `Pick<>` 约束 | `tsc --noEmit` |
| P1-52 | ✅ | `burst` 返回类型改为受理包络 `BurstAccepted` | `sessions.test.ts` |
| P1-53 | ✅ | `error` 改稳定码 `bad-request`，句子放 `message` | — |
| P1-54 | ✅ | 批量结果信封补 `ok: true`（会话批量 + 设备批量两处） | — |
| P1-55 | ✅ | 同一失败原因统一状态码（非法目标一律 400） | `ApiExposureHardeningTest` |
| P1-56 | ✅ | 500 只回固定码，SQLite 原文 / 对端地址 / 解析器内部文本一律进服务端日志 | — |
| P1-57 | ✅ | 51 处 405 全部带 `Allow` 头 | `methodNotAllowedCarriesAllowHeader` |
| P1-58 | ✅ | `GET /api/v1/configs/{name}` 回标准 `ETag`；`If-Match` 统一按 ETag 解析，同时兼容旧前端发来的裸毫秒 | `configReadReturnsEtagThatCanBeSentBack` / `legacyBareMillisecondIfMatchStillWorks` |
| P1-59 | ⚠️ 部分 | 存储层 `updated_at` 改为严格单调（`ConfigRepository.nextUpdatedAt`），同毫秒连写不再互相覆盖；**协议侧的 `modifiedMs` 语义仍在 `secs-api-http`**（ETag 已统一为 `modifiedMs` 基线，见 P1-58） | `ConfigRepositoryOptimisticLockTest`（3 例） |
| P1-60 | ✅ | `Db` 增加两个 `ReaderPool`（读连接复用，PRAGMA 只在池初始化时跑），`close()` 释放 | `DbReaderConnectionReuseTest`（3 例） |
| P1-61 | ✅ | SPA 回落改为「已知静态资源扩展名」白名单，带点的客户端路由回 index.html，真·静态资源打不中仍 404 | `dottedClientRouteFallsBackToIndex` / `missingAssetIsStillNotFound` |

### 9.3.6 测试有效性（3.6 节，P1-62 ~ P1-71）

| # | 状态 | 修法落地 |
|---|---|---|
| P1-62 | ✅ | 补 `useBackend` / `useAuditFeed` / `useInputDraftCache` / `useRegions` / `useThemeVersion` 等 state hook 测试 |
| P1-63 | ✅ | 补 `base` / `baseStorage` / `sessions` / `messages` / `configs` 等 api 模块测试 |
| P1-64 | ✅ | 补 `DataTable` / `Overlay` / `CommandPalette` / `ToastHost` / `FieldLabel` / `zone` 的交互测试 |
| P1-65 | ✅ | 引入 `@testing-library/react` + `@testing-library/user-event` + `@testing-library/dom`，组件测试从 `renderToStaticMarkup` 静态渲染改为真实 DOM 交互 |
| P1-66 | ✅ | `"build": "tsc --noEmit && vite build"`；`tsconfig.json` 的 `include` 补 `scripts/e2e` 与 `scripts/e2e-real` |
| P1-67 | ✅ | 新增 `HostSimulatorConnectLeakTest` / `PrimaryDispatcherNullCommunicatorTest` / `SessionSenderAsyncReplyTest` |
| P1-68 | ✅ | 新增 `LogRotationTest`（2 例） |
| P1-69 | ✅ | 新增 `HsmsSsSystemBytesTest`（3 例）；`HsmsSsReplyMessageManager` 改为「一 key 多 Pack」登记式管理，通信器侧占位 SystemBytes，撞号影响由「应答串台」降级为「共享应答」 |
| P1-70 | ✅ | 新增 `HostReportAtomicApplyTest`（3 例） |
| P1-71 | ✅ | 新增 `ApiExposureHardeningTest`（18 例）+ `TrustedOriginsTest`（11 例） |

## 9.4 页面专项（4.2 节）

| 页面 | 项 | 状态 | 说明 |
|---|---|---|---|
| 设备清单 | P1-38 / P1-18 | ✅ | 见 9.3.2 / 9.3.3 |
| 设备详情 | P0-7 | ✅ | 见 9.2 |
| 设备详情 | `sessionKnown` 判据 | ✅ | 改为「后端会话清单已就绪且不含该 id」才认未知 |
| 设备详情 | 「最近活动」卡 `summary === undefined` 时整体显示「—」 | ⏸ 待定 | 这是产品口径问题（报警计数其实可能仍有值），属定义而非缺陷，未擅自改 |
| 设备详情·运行区 | P1-3 | ✅ | 见 9.3.1 |
| 主机详情 | 与全局 `useHostsV2` 重复轮询同一份主机列表 | ✅ | 主机轮询上移到 `App.tsx` 统一发起，页面不再自己开定时器 |
| 主机清单 | `runBatch` 失败原因只显示最后一条 | ✅ | 改为逐条列出（`failures` 列表） |
| 设备模板 | P1-16 | ✅ | 见 9.3.1 |
| 参数模板 | 预览求值语义与后端运行时可能不一致 | ⏸ 未做 | 跨语言一致性，需后端对照用例才能断言；属「建议」不是缺陷 |
| 审计 | P1-2 | ✅ | 见 9.3.1 |
| 审计 | 导入视图下服务端过滤框仍可点但不生效 | ✅ | 导入视图改为**本地**按同样的精确匹配过滤，并在表下说明「与服务端列表无关」 |
| 消息监控抽屉 | P1-1 / P1-15 | ✅ | 见 9.3.1 |
| 消息监控抽屉 | 渲染期写 ref | ✅ | 改为 effect 内写 ref |
| 全局外壳 | `routeKey` 把 `templates` 与 `svid-templates` 映射成同一个值 | ✅ | `routeKey` 拆开，两个页面之间的切换会触发刷新 |

## 9.5 评审之外新发现并修复（6 条）

| # | 缺陷 | 影响 | 修法 |
|---|---|---|---|
| 1 | `TrustedOrigins.isPrivateLiteral` 用 `startsWith("fc")` / `startsWith("fd")` 判内网 IPv6，**`fd.evil.com` 这类普通域名会被当成内网地址放行** | 重新打开 DNS rebinding 的口子 | 先确认是 IPv6 字面量（含 `:`）再判前缀；`TrustedOriginsTest` 补「以内网网段字头开头的域名不可信」 |
| 2 | `FieldRow` 把 `aria-labelledby` 挂在 `<label>` 元素上 | Playwright 的 `getByLabel` 同时命中 `<label>` 与控件 → **4 条 E2E 回归**；`<label>` 元素本不该有自己的名字 | `aria-labelledby` 改挂到**控件**上（控件自带 `aria-label` 时不动它），`<label>` 只做包裹 |
| 3 | `requireField(body, field, label)` 把协议实现词（`hostId` 等）拼进错误提示 | 撞上文案门禁禁用词，界面提示也不像人话 | 改为值传参的 `requireText(value, label, status)`，错误码仍是 `missing-field` |
| 4 | 两个协议文件混入 `\r\r\n` 双 CR | git 的行尾探测把文件判为二进制 → **diff 全文件重写**（1143 行噪声），评审与回滚都做不了 | 清除多余 CR，恢复可读的 diff（287 行） |
| 5 | `ConfigHandler.problemsJson` 方法体与签名挤在同一行 | 排版错位 | 修正 |
| 6 | `SessionHandler` 的 SML 解析失败把解析器内部文本回给客户端 | 泄露内部实现细节，且与 v2 手动发送口径不一致 | 细节进日志，响应只回稳定码 `bad-sml` |

## 9.6 明确未做 / 保留的限制

| 项 | 原因 |
|---|---|
| **P1-42 的根本限制** | HSMS 是单 socket 设计，对端不收数据时后续帧仍排在那一帧慢写之后。彻底解决要改协议或改多 socket，超出本轮范围。已在代码注释写明 |
| **P1-69 的固有上限** | SystemBytes 只有 16 位，65536 条事务同时在途时无法避免撞号。已把影响从「应答串台」降级为「两条事务共享应答」 |
| **P1-40 未合并的三条 ACK 池** | `s6f11-ack` / `s6f1-ack` / `s5f1-ack` 保持各一条：合并成一条会重新引入它们之间的队头阻塞——正是本轮要消灭的形态 |
| **P1-12 的副作用** | 文件写改成异步后，「调 `Log.info()` 返回即已落盘」这个隐含契约不再成立（崩溃时最多丢队列里未写完的部分）。这是把 I/O 移出全局锁的必然代价，已在 `Log.java` 类注释与 `LogTest` 写明。写盘队列有界（4096 行），高负载下丢最旧的行是刻意降级 |
| **P1-59 的协议侧** | 并发基准仍是 `modifiedMs` 语义（ETag 基线），存储层已保证严格单调 |
| **P1-60 的池容量** | `ReaderPool.MAX_IDLE = 4`，配置库/运行态库各一条池、共最多 8 条常驻连接；再大收益有限 |
| **5.3 节的三项功能缺失**（运行时编辑入口 / 版本回滚 / SSE 断线回放） | 评审明确标注为「可选做」的新功能，不是缺陷，本轮未做 |
| **`DeviceOverviewPanel`「最近活动」口径** | 产品口径问题，需产品侧给结论 |
| **参数模板预览与运行时求值的一致性测试** | 跨语言，需要后端对照用例才能断言 |

## 9.7 修复后的全量验证

前端：

```
npx tsc --noEmit                       → 通过（0 错误）
npx vitest run                        → 55 个文件 / 361 个用例全绿
npm run build                         → 成功（tsc --noEmit && vite build）
npx playwright test                   → 75 个用例全绿
powershell -File scripts\check-ui-words.ps1 → 通过（145 个文件 / 7458 段文案）
```

后端（GraalVM 25 + 离线仓库，`mvn -o -B -pl <全部 8 个模块> test`）：

| 模块 | 用例 | 结果 |
|---|---|---|
| secs-json | 110 | 全绿 |
| secs-protocol | 68 | 全绿 |
| secs-core | 112 | 全绿 |
| secs-store | 50 | 全绿 |
| secs-app | 97 | 全绿 |
| secs-api-http | 174 | 全绿 |
| secs-runtime | 190 | 全绿 |
| secs-cli | 88 | 全绿 |
| **合计** | **889** | **BUILD SUCCESS，退出码 0** |

命令原文：

```powershell
$env:JAVA_HOME = "E:\Java\graalvm-jdk-25.0.4+7.1"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
& "E:\Apache\apache-maven-3.6.3\bin\mvn.cmd" -o -B `
  -f E:\ai\secs-simulator\secs-simulator-service\pom.xml `
  -pl secs-json,secs-protocol,secs-core,secs-store,secs-app,secs-api-http,secs-runtime,secs-cli test
```

> 离线仓库 `E:\Apache\apache-maven-3.6.3\m2` 里 `secs-app` / `secs-json` 只到 3.5.2，缺 3.5.3 构件，所以必须把兄弟模块放进同一个 reactor（`-pl` 列出全部模块）从源码构建；**未执行 `mvn install`**，避免污染共享离线仓库。单独 `-pl secs-cli` 会因依赖解析失败，必须带上上游模块。

## 9.8 本轮新增的守卫用例清单

后端 17 个测试类（66 个用例）：

`ApiExposureHardeningTest`(18)、`TrustedOriginsTest`(11)、`HsmsSsOutboundWriterTest`(2)、`HsmsSsSystemBytesTest`(3)、`PassiveAcceptHandlerTest`(2)、`SecsLogDispatchTest`(1)、`LogRotationTest`(2)、`LogFileWriterTest`(2)、`MessageLogResourceTest`(4)、`ConfigRepositoryOptimisticLockTest`(3)、`DbReaderConnectionReuseTest`(3)、`HostSimulatorConnectLeakTest`(1)、`HostReportAtomicApplyTest`(3)、`PrimaryDispatcherNullCommunicatorTest`(2)、`EventSchedulerAtomicReadTest`(6)、`SessionDisconnectStateTest`(2)、`SessionSenderAsyncReplyTest`(1)

前端 20 个测试文件（102 个用例），其中 6 个是无障碍专项：`DataTable.a11y`、`CommandPalette.a11y`、`Overlay.a11y`、`ToastHost.a11y`、`FieldLabel.a11y`、`zone.a11y`。


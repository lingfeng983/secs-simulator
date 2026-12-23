# ADR 0021 · 来源收窄与跨站写防护（修订 ADR-0018）

- 日期：2026-12-23
- 状态：已接受
- 修订：[ADR 0018](0018-intranet-open-access.md) 第 2、3 条（跨域全放行、删除来源白名单）；
  默认监听 `0.0.0.0`、不做鉴权、不加账号体系的定位不变

## 背景

ADR 0018 为了让内网工具"零配置"可用，移除了 Host 白名单与写请求 Origin 校验，
CORS 一律回 `Access-Control-Allow-Origin: *`。但在 2026-12-03 的全量评审中确认：
服务端没有凭据可校验，任意恶意网页只要让受害者浏览器访问一个页面，就能向
`http://127.0.0.1:<端口>` 发简单请求，改配置、关停服务或读取报文与审计。
内网工具的威胁面里，这一条与部署便利性可以同时兼顾，不必二选一。

实现已在该次评审加回（发版说明 3.5.4 有记录），但 README 与 ADR 0018 未同步，
导致文档仍宣称"写请求 Origin 校验已移除、响应统一带 CORS *"。本 ADR 把现行行为
写成明确决策，消除文档与实现的矛盾。

## 决策

1. **不做鉴权、默认监听 `0.0.0.0` 的定位不变**。局域网内的 curl / 脚本 / SDK 仍可直连读写；
   需要收窄暴露范围时显式 `--bind 127.0.0.1`，并用防火墙/网段控制。TLS 仍为可选。
2. **CORS 按来源分流**：
   - 请求没有 `Origin` 头（curl / 脚本 / SDK）：响应带 `Access-Control-Allow-Origin: *`；
   - `Origin` 属于可信来源：回显该 `Origin`；
   - `Origin` 不可信：不发 `Access-Control-Allow-Origin`，浏览器自行阻止页面读取响应。
   预检（`OPTIONS`）一律 204，放行 `If-Match` 等保存所需请求头。
3. **可信来源判定**（`TrustedOrigins`）：
   - 本机回环：`127.0.0.1` / `localhost` / `::1`；
   - 服务端绑定地址（非通配地址时）；
   - 内网 / 链路本地地址字面量：`10/8`、`172.16/12`、`192.168/16`、`127/8`、`169.254/16`，
     IPv6 `fe80::/10`、`fc00::/7`（只认地址字面量，域名经 DNS 重绑定到内网地址仍不可信）；
   - Tauri 桌面壳来源：`tauri://localhost`、`http(s)://tauri.localhost`；
   - 系统属性 `-Dsecssim.http.trustedOrigins=a.example,b.example` 追加的额外来源。
4. **浏览器跨站写拦截**：`POST/PUT/DELETE` 等写方法带不可信 `Origin` 时回
   `403 {"ok":false,"error":"cross-origin-write-blocked"}`；`Origin: null` 或无法解析时
   退回 `Sec-Fetch-Site`：只有 `same-origin` 才豁免。没有 `Origin` 头的客户端不受影响。
5. **安全响应头**：所有响应统一带 `X-Content-Type-Options: nosniff`、
   `X-Frame-Options: SAMEORIGIN`、`Referrer-Policy: no-referrer`。
6. **暴露面提示**：绑定非回环地址且未启用 TLS 时，启动日志给出 `Log.warn`；
   README 与用户手册同步说明"内网任意非浏览器客户端仍可读写"。

## 后果

- 浏览器里的跨站写被挡住，跨站读取受 CORS 限制；正常的局域网界面（内网 IP 字面量）与
  Tauri 桌面壳不受影响。
- 非常规来源（例如公网域名上的前端）需要显式 `-Dsecssim.http.trustedOrigins` 放行。
- 非浏览器客户端仍能读写——这是内网工具定位的既定取舍，部署时应配合网络隔离。
- 来源判定与 CORS 回显继续共用同一份白名单（`TrustedOrigins`），避免两边口径不一致。

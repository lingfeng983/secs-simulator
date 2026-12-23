# 3.7.1 发布说明

发布日期：2026-12-23
类型：缺陷修复与工程加固版（无数据库迁移）

这一版修正 3.7.0 之后合入的行为变更与一份过期文档，补齐来源/安全响应头、
版本与契约门禁，并把 `secs-runtime` 核心路径的测试覆盖从 44.0% 提到 54.7%。

## 一、新增设备/主机只落记录、不自动启停（承接 Issue #1）

- 设备新增移除「立即启动」开关：单台与批量（`createDevicesBatch`）只保存配置，
  批量显式传 `startNow: false`；启动在清单动作列操作。
- 主机清单与主机模板套用新建移除「立即连接」开关，创建显式传 `connect: false`，
  停在断开态；连接在动作列操作。
- 设备模板 E2E 先等首轮表格渲染再统计行数，修复 2026-12-20 夜间流水线偶发失败。
- `release.yml` 手动触发 tag 改为经环境变量传入脚本，避免直接插值。

## 二、安全语义文档与响应头

- **文档同步**：README「访问控制」、`openapi.yaml`、用户手册改为描述现行行为——
  无鉴权但不放行不可信来源的浏览器跨站写（403 `cross-origin-write-blocked`）、
  可信来源才回显 `Access-Control-Allow-Origin`；新增
  [ADR 0021](../adr/0021-origin-and-cross-site-guard.md) 修订 ADR-0018 第 2、3 条。
- **安全响应头**：所有 HTTP 响应统一带 `X-Content-Type-Options: nosniff`、
  `X-Frame-Options: SAMEORIGIN`、`Referrer-Policy: no-referrer`。
- **启动提示**：绑定非回环地址且未启用 TLS 时输出 `WARN`，提示局域网内任意
  非浏览器客户端均可读写；启动横幅中过期的「CORS 白名单未配置，仅允许本机来源」
  改为现行访问控制口径。

## 三、版本与契约门禁

- **版本一致性**：新增 `scripts/check-version.py`，统一校验 16 处同步点
  （9 个 POM、BuildInfo、两个 `package.json` + lock、`tauri.conf.json`、
  `Cargo.toml` + `Cargo.lock`）；`ci.yml`、`release.yml`、两个打包脚本共用同一份判据，
  补上了此前未校验的 `package-lock.json` ×2 与 `Cargo.lock`。
- **前端调用路径同步**：`check-openapi.py` 新增扫描 `secs-simulator-ui/src/api/*.ts`
  的 `apiUrl(...)` 模板字面量，当前 57 个端点形状必须全部存在于 OpenAPI 契约内。
- `.security/`（安全扫描工具的本地状态）加入 `.gitignore`。

## 四、测试与覆盖率护栏

- 新增 25 条用例：`SectionsJsonTest`、`PreviewSupportTest`、`PlanActionResolverTest`、
  `RuntimeContextFacadeTest`（真实双库装配 RuntimeContext，覆盖配置生命周期、
  批量设备动作、主机实例/方案/变量/模板、观测接口与缺失资源路径），
  并在 `ApiExposureHardeningTest` 补安全响应头断言。
- 后端测试 955 → **980 条**（0 失败 / 0 跳过）；`secs-runtime` 行覆盖
  **44.0% → 54.7%**，后端合计 **54.8% → 58.5%**。
- 后端新增 `scripts/check-coverage.py` + `coverage-baseline.json`：按模块行覆盖下限
  （只升不降，容差 0.2），本地 `check.ps1` 与 CI Linux 腿执行。
- 前端 `vitest.config.ts` 设覆盖率下限：Statements 37%、Branches 75%、
  Functions 46%、Lines 37%（只升不降）。

## 五、大类拆分

- `types.ts`：`ApiClient` 与 v2 域接口拆到 `api/typesClient.ts`，由 `types.ts` 类型重导出，
  导入入口不变。
- `ConfigHandler`：区域分组清洗/归一化拆到 `RegionsCodec`。
- `Log`：行格式化、截断与堆栈策略拆到 `LogFormat`。

## 六、升级须知

- 版本号为 3.7.1；无数据库迁移；`package-lock.json` 与 `Cargo.lock` 已对齐。
- 新增设备/主机不再自动启动/连接（Issue #1 的预期行为变化），升级后需在动作列手动启动/连接。
- 未鉴权的内网工具定位不变；非浏览器客户端仍可读写，远程部署请配合防火墙/网段控制或 `--tls-keystore`。

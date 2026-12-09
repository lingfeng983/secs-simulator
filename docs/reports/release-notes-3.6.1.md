# 3.6.1 发布说明

发布日期：2026-12-09
类型：缺陷修复版（界面修复与可访问性加固，无后端与契约变更）

这一版把 2026-12-08 的 UI 全量评审（`docs/reports/ui-review-2026-12-08.md`）落地：2 条 P0、13 条 P1
与 P2 backlog 全部修到"可验证地关闭"，并把走查基线与样式守卫一起入库。
**不改后端、不改 `openapi.yaml`、不改数据库结构**，升级不需要迁移。

## 一、两条 P0

- **主机方案「编辑」保存后不落库**：`syncHostPlans` 原来只对"新 id"POST、对"被删 id"DELETE，
  编辑保持 id 不变就既不 POST 也不 DELETE，刷新即回到旧名。现在增加内容变化分支
  （同 id 改内容也走 upsert），顺序仍是"先 POST 新增/变更，再 DELETE 移除"；
  落库失败逐条回滚乐观更新（成功的保留），并在方案表上方显示失败原因。
- **配置页加载期误报「配置原文不是合法 JSON」**：`ConfigEditShell` / `ConfigPanel` 现在先看
  `draft.status` 再解析——读取中显示"正在读取配置…"，读不到时提示文件可能不存在，
  只有真的解析失败才报 JSON 错误；全量配置页在读取中把编辑器置为只读，避免"空编辑器 + 保存可点"。

## 二、加载与错误态

表格与列表不再把"还没回来"和"真的没有"混为一谈：

- `DataTable` 新增 `loading` / `error` / `emptyTitle` / `emptyHint` / `emptyAction`；
  骨架只在**首轮未返回**且无行时出现，避免轮询闪烁；
- 设备清单、主机清单、主机方案、审计四页接上首轮标志与失败重试；
  主机详情页在读取中显示"正在读取主机…"而不是"主机不存在"；
- 周期页挂载即取首帧，`loaded` 随设备切换重置，首帧失败给一行内联红字。

## 三、窄窗口与导航（900×600）

桌面壳最小窗口是 900×600，这一版补齐了它的可达性：

- 导航条溢出时给出边缘渐隐提示，子页签改为单行横向滚动；
- 「操作」列支持 `sticky: 'end'`：设备清单、主机清单、事件执行计划三张表在窄窗口下
  不横向滚动也能点到按钮；
- 表格末列拖拽手柄不再越出右缘，1440 宽下四个主表不再常驻横向滚动条。

## 四、视觉令牌与一致性

- 区域切换、弹窗遮罩、卡片阴影、主按钮高光全部令牌化：**除 `tokens.css` 外样式树不再出现颜色字面量**；
- 字号收敛为六档（新增 `--fs-lead` 18px），显式字号只允许 `var(--fs-*)` 或六档内的
  `calc(Npx * var(--font-scale))`，不再有 rem 字号；
- 琥珀 / 玫瑰两个主色预设与 `--warn` / `--danger` 拉开色相（≥ 25°），主按钮不再像告警；
- 窗口控制按钮的焦点环修复（原先 `outline` 引用了 box-shadow 字符串，整条声明被丢弃）；
- 弹窗改为垂直居中（命令面板保持靠上）；消息监控抽屉默认宽度 620 → 440，「恢复默认」一并复位；
- 断点收敛为四档（1280 / 1180 / 960 / 680），`z-index` 收敛为 12 级 `--z-*` 阶梯。

## 五、图标与键盘可达性

- `Icon` 补齐 close / chevron / zone / check / alert 等图元，全站不再回退到 `▣ ◉ ▾ ▸ ×` 这类 Unicode 字形；
- 列宽拖拽与侧栏拖拽共用 `useDragResize`（指针捕获 + 方向键 / Home / End + `aria-valuenow`），键盘也能改宽度；
- 页签批量关闭菜单支持 Shift+F10 / ContextMenu 打开，焦点进入第一个可用项、上下键循环、Esc 归还；
- 补齐表格无障碍名、面板说明的 `aria-describedby`、侧栏 `aria-current`、选中行底色、未保存圆点 `role="img"`。

## 六、文案与危险操作

- 术语统一：「链接配置」→「连接配置」、「会话 id」→「会话 ID」、「offset」→「偏移」；
  命令面板显示中文状态而不是原始 `controlState`；
- 「停止设备」「下线」与报警风暴（次数 > 100）加确认；报警风暴可中途停止并显示已发计数；
- 不能点时说明为什么不能点（还没有选中 / 启动的设备、主机未连接）；
- 表单型配置页的「保存」统一收到表单末尾右下；内部错误只显示稳定中文原因 + 下一步动作，
  原始异常进 console 并给「复制详情」。

## 七、新增守卫与走查基线

- 守卫（`tokens.test.ts` 等）：颜色字面量清零、字号六档与禁 rem、`outline` 不得引用 `--ring` / `--shadow-*`、
  断点只有四档、`--z-*` 阶梯单调且禁裸数字、图标禁 Unicode 回退；
- 新增 `scripts/e2e/ui-sheet.spec.ts`：12 页 × 浅/深 = 24 张走查截图，默认跳过、`UI_SHEET=1` 才跑
  （人工前后对比，不做像素 diff）。

## 八、升级须知

- **无数据库结构变化**：`config.db` / `runtime.db` 不需要迁移，旧库直接可用。
- **无 HTTP API 变化**：`openapi.yaml` 未改，已有端点路径与响应形状不变。
- 消息监控抽屉宽度存在独立偏好键里：**老用户不点「恢复默认」仍是原来的宽度**（刻意尊重已有偏好）；
  新装或清空 localStorage 后是 440px。
- 字号新增 18px 一档，默认字号下的观感不变。

## 九、验证

| 检查 | 结果 |
|---|---|
| 后端门禁 `secs-simulator-service/scripts/check.ps1` | `mvn -B test` 全模块通过；openapi 契约校验通过（80 个 path） |
| 前端 `tsc --noEmit` | 通过 |
| 前端文案门禁 `check-ui-words.ps1` | 通过（153 文件 / 7978 段文案） |
| 前端 Vitest | 66 文件 / 431 用例全过 |
| 前端 Playwright（mock e2e） | 87 passed / 24 skipped（24 条是默认跳过的走查基线） |
| e2e-real（真实后端 3.6.1） | 12 passed |
| 原生链路 `mvn -B -Pnative verify` | 通过：native-image 产出 `secs-sim.exe`（3.6.1），`NativeRuntimeIT` 3 条全过 |
| 版本一致性（9 个 pom / BuildInfo / 两个 package.json+lock / tauri.conf.json / Cargo.toml+lock） | 全部 3.6.1 |

## 十、产物

| 产物 | 平台 | 目标机要求 |
|---|---|---|
| `SECS Simulator_3.6.1_x64-setup.exe` | Windows | 无（前端内嵌 + 原生 `secs-sim.exe`） |
| `secs-sim-3.6.1-linux-x64.tar.gz` | Linux | **无需 JDK**（自包含原生可执行文件） |

由 `.github/workflows/release.yml` 在推送 tag `v3.6.1` 后自动构建并挂到同一个
GitHub Release。重发/补包用 `workflow_dispatch` 并填 tag，不必删 tag 重推。

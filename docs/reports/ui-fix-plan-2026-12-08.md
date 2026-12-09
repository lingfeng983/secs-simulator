# UI 评审修复计划（2026-12-08）

> 依据：2026-12-08 对 `secs-simulator-ui` 的 UI 全量评审（已归档为
> `docs/reports/ui-review-2026-12-08.md`）。本文件是**执行计划**，不是发版说明；五项待决策已于同日拍板（见第 6 节）。
>
> 证据标记沿用评审：✅ = 浏览器实测复现；📖 = 源码确认；👁 = 仅视觉观察。
> 基线：`master`，工作区干净；`secs-simulator-ui` 版本 3.6.0；本次**不改后端、不改 openapi 契约**。

## 0. 目标 / 范围 / 不做

**Goal**：把评审里的 2 条 P0、13 条 P1 修到"可验证地关闭"，并把 P2 中成本低、收益高的项一并收掉；
所有改动不破坏现有门禁（`tsc --noEmit` / `check-ui-words.ps1` / Vitest / Playwright mock e2e）。

**Scope**：16 个工作包（W0–W16），见第 2 节。

**Non-goals**

- 不做视觉重设计：不改信息架构、不换配色体系、不引入组件库。
- 不改后端与 `secs-simulator-service/scripts/openapi.yaml`：P0-1 只需前端改
  （`POST /api/v2/hosts/{hostId}/plans` 的语义本来就是 upsert，见 `openapi.yaml:1308-1325`）。
- 不动 `docs/archive/`；不做版本号变更（无发版动作）。
- 不把"轮询在途"当成加载态：所有新增 loading 只反映**首轮是否已返回**。

## 1. 走查基线（W0，其余视觉改动的护栏）

> 2026-12-08 拍板：**入库**（`secs-simulator-ui/scripts/e2e/ui-sheet.spec.ts`，默认 skip、`UI_SHEET=1` 才跑）。

**为什么先做**：本项目没有自动视觉回归，而 W6/W9/W12/W13/W14 都是纯视觉改动。

- 新增 `secs-simulator-ui/scripts/e2e/ui-sheet.spec.ts`：复用 `scripts/e2e/fixtures.ts` 的 `mockApi(page)`，
  按固定清单截图到 `test-results/ui-sheet/`（gitignored）：12 页 × 浅/深 = 24 张
  （工作台、设备配置概览/变量配置/全量配置、运行区事件执行/报警、主机清单、主机概览/报文模板、
  主机模板、审计、通用设置弹窗）。
- 默认跳过：`test.skip(process.env.UI_SHEET !== '1', ...)`，不拖慢门禁；需要时
  `UI_SHEET=1 npm --prefix secs-simulator-ui run test:e2e -- scripts/e2e/ui-sheet.spec.ts`。
- 截图前后对比用（人工看图），不做像素 diff。

**验收**：脚本能产出 24 张图；`npm test`（Vitest）不受影响。

## 2. 工作包总览

| 包 | 主题 | 评审条目 | 批次 | 依赖 | 预估 |
|---|---|---|---|---|---|
| W0 | 走查基线截图 | — | 0 | — | 0.5d |
| W1 | 主机方案编辑落库 | P0-1 ✅ | 1 | — | 0.5d |
| W2 | 配置页加载 / 缺失态 | P0-2 ✅ | 1 | — | 0.5d |
| W3 | 禁用态按钮语义 | P1-1 ✅ | 1 | — | 0.25d |
| W4 | 表格 3px 溢出 | P1-2 ✅ | 1 | — | 0.25d |
| W5 | 窗口控制按钮焦点环 | P1-6 📖 | 1 | — | 0.25d |
| W6 | 区域切换令牌化 + 颜色字面量清零 | P1-3 📖👁 | 2 | W0 | 1d |
| W7 | 图表坐标轴文字与高度 | P1-4 📖 + P2 | 2 | W0 | 0.5d |
| W8 | 主色预设与语义色（只调琥珀 / 玫瑰） | P1-5 ✅ | 2 | W0 | 0.5d |
| W9 | 字号档位落地（六档）+ 守卫 | P1-7 📖 | 2 | W0 | 1.5d |
| W10 | 表格 / 列表加载与错误态 | P1-8 📖 | 2 | — | 1.5d |
| W11 | 图标图元补齐 | P1-9 📖👁 | 2 | — | 0.5d |
| W12 | 弹窗垂直居中 | P1-10 📖👁 | 2 | W0 | 0.25d |
| W13 | 监控抽屉默认宽度 | P1-11 ✅📖 | 3 | W0 | 0.5d |
| W14 | 900×600 导航 + 粘性操作列 | P1-12 👁 | 3 | W0、W4 | 2d |
| W15 | 一致性收敛（6 个子项） | P1-13 📖👁 | 3 | W2、W10 | 2d |
| W16 | P2 backlog | P2 | 4 | — | 按条 |

**批次含义**：批次 1 = 可以立刻开工、互不依赖；批次 2 = 需要 W0 基线；批次 3 = 侵入性较大；
批次 4 = 机会性清理。**每个工作包一个独立 PR**（W15 的 6 个子项各自成 PR）。

## 3. 工作包明细

### W1 主机方案「编辑」保存后不落库（P0-1）✅

**现状**：`syncHostPlans` 只对"新 id"POST、对"被删 id"DELETE；编辑保持 id 不变 → 既不 POST 也不 DELETE。
实测：新增「方案A」→ 编辑为「方案B-已改名」→ 表格立刻显示新名 → 刷新 → 回到「方案A」。

**涉及文件**

- `secs-simulator-ui/src/state/hostPlans.ts:105-136`（`syncHostPlans`）
- `secs-simulator-ui/src/state/hostPlans.test.ts`（新增）
- `secs-simulator-ui/scripts/e2e/host.spec.ts`（追加一条用例）

**步骤**

1. `syncHostPlans` 增加"内容变化"分支：对 `next` 中 id 已存在于 `previous` 的方案，比较
   `JSON.stringify(plan)`（键顺序稳定：编辑分支是 `{ ...plan, ...body }`）；不同则 `saveHostPlanV2`
   （后端 POST 即 upsert）。顺序保持"先 POST 新增/变更，再 DELETE 移除"。
2. 失败仍只记控制台（错误呈现放到 W10，避免一个 PR 塞两件事）。
3. 新增 `hostPlans.test.ts`（首行 `// @vitest-environment jsdom`，用 `src/test/renderHook.tsx` +
   `vi.mock('../api')` 桩 `createClient`）：① 新增 → save 一次；② 同 id 改内容 → save 一次；
   ③ 删除 → delete 一次；④ 内容未变 → 不调用。
4. e2e：新增方案 → 编辑改名 → `page.reload()` → 表格仍是新名。

**验收**：4 条单测绿；e2e 绿；评审里的手工复现路径不再丢改动。

**风险**：低。若担心键顺序，比较前按 `Object.keys` 排序再序列化。

### W2 配置页加载 / 缺失态（P0-2）✅

**现状**：`loadDraft` 只提交 `status:'loading'` 而不动 `text`（初值 `''`），`ConfigEditShell` 不读 `status`，
直接解析空串 → 整段加载期显示"配置原文不是合法 JSON：Unexpected end of JSON input"。
`status:'missing'` 也落进同一分支，同时 notice 又显示"读不到 xxx"。

**涉及文件**

- `secs-simulator-ui/src/features/panels/ConfigEditShell.tsx:67,91-96`
- `secs-simulator-ui/src/features/panels/ConfigPanel.tsx:156-229`（全量配置页补 loading）
- `secs-simulator-ui/src/features/panels/ConfigEditShell.test.tsx`（新增）

**步骤**

1. `ConfigEditShell` 读 `draft.status`（`ConfigDraftState.status` 已存在，`useConfigDraft.ts:52-53`），
   按四分支渲染：
   - `configName === ''` → 现有"无配置来源"（不变）
   - `status === 'idle' | 'loading'` → `<p className="hint" role="status">正在读取配置…</p>`，不渲染 children
   - `status === 'missing'` → `读不到 {configName}，请确认文件是否存在`（不再走 JSON 报错）
   - `status === 'ready' && !parsed.ok` → 现有 JSON 报错（保留）
2. `ConfigPanel`（全量配置）：`status === 'loading'` 时编辑器 `readOnly` + 顶部一行"正在读取配置…"，
   避免"空编辑器 + 保存按钮可点"。
3. 新增 `ConfigEditShell.test.tsx`：用 `src/test/renderComponent.tsx` + 只实现
   `sessions/activeSession/readConfig` 的假 backend（照 `useConfigDraft.test.tsx:93-119` 的 `fakeBackend` 写法）：
   ① `readConfig` 未 resolve 时显示"正在读取配置…"且**不含**"不是合法 JSON"；② resolve 后渲染 children；
   ③ `readConfig` 返回 `null` 时显示"读不到"。

**验收**：把 `GET /api/v1/configs/{name}` 放慢后进入任一配置子页，不再出现 JSON 报错；
8 个走外壳的子页（链接配置 / 结构配置 / 设备常量 / 晶圆属性 / 变量配置 / 事件与报告 / 工艺周期 / 事件计划）都覆盖。

**风险**：低。`idle` 与 `loading` 的区别：`idle` 是"还没发起读盘"，按现有分支处理即可。

### W3 禁用态按钮语义（P1-1）✅

**现状**：实测禁用态 `color: rgb(194,38,38)`（`--danger`）+ `opacity .42`，与可点状态只差不透明度；
深色下像可点的危险按钮。

**涉及文件**：`secs-simulator-ui/src/styles/controls/01-buttons.css:36-39,63-65`；
`secs-simulator-ui/scripts/e2e/ui-polish.spec.ts`（追加断言）

**步骤**

1. 禁用时先掉色再掉不透明度（保持 `--btn-*` 变量驱动，不新增颜色字面量）：
   ```css
   button:disabled { --btn-fg: var(--faint); --btn-bg: transparent; --btn-line: var(--line-soft); opacity: 0.55; cursor: not-allowed; }
   button.danger:disabled { --btn-fg: var(--muted); }
   ```
2. 复核 `.panel-actions button.danger`（`panels/01-containers.css:159-163`）等变体——它们都走 `--btn-fg`，
   统一规则即可覆盖。
3. e2e：工作台未勾选时「批量删除」的计算色与「删除」不同，且 `opacity < 1`。

**验收**：浅色下「批量停止 / 批量删除」呈中性灰；深色下不再像可点的危险按钮。

**风险**：低。

### W4 表格横向滚动条常驻（P1-2）✅

**现状**：实测 `.table-scroll` 的 `scrollWidth 1111 / clientWidth 1108`（3px 溢出）——末列拖拽手柄
`.col-resize { right: -3px; width: 7px }` 越出表格右缘，被 `overflow: auto` 计入可滚动溢出。

**涉及文件**：`secs-simulator-ui/src/styles/panels/01-containers.css:583-592`（`.col-resize`）、
`:460-467`（`.table-scroll`）、`:779-786`（`scrollbar-gutter` 的 5 层 `>` 覆盖）；
`secs-simulator-ui/scripts/e2e/ui-polish.spec.ts`

**步骤**

1. 末列手柄不越界：`.data-table th:last-child .col-resize { right: 0; width: 4px; }`
   （或 `inset-inline-end: 0` + 外层 `overflow: clip` 包裹）。
2. 复核 `scrollbar-gutter: stable` 的默认值与那条 5 层 `>` 覆盖：把 `stable` 改成"仅在需要防布局抖动的容器上"，
   避免"内容放得下也留槽"。
3. e2e（1440×900）：`#/workbench`、`#/hosts`、`#/host-templates`、`#/system/audit` 的 `.table-scroll`
   满足 `scrollWidth - clientWidth <= 1`；并补一条"拖末列手柄仍能改列宽"。

**验收**：四个主表在 1440 下不再出现横向滚动条；1024 下仍可横向滚动。

**风险**：中。手柄改窄后要确认仍可拖（e2e 覆盖）。

### W5 窗口控制按钮焦点环失效（P1-6）📖

**现状**：`layout.css:490` 写 `outline: 2px solid var(--ring)`，而 `--ring` 是 box-shadow 字符串
（`tokens.css:112`）→ `outline-color` 在 computed-value time 无效 → 整条声明被丢弃；
桌面壳里最小化 / 最大化 / 关闭键盘聚焦没有可见焦点。

**涉及文件**：`secs-simulator-ui/src/styles/tokens.css:112,240`；`secs-simulator-ui/src/styles/layout.css:489-492`；
`secs-simulator-ui/src/styles/tokens.test.ts`（新增守卫）

**步骤**

1. 拆令牌：`--ring-color: color-mix(in srgb, var(--accent) 18%, transparent)`（深色 24%），
   `--ring: 0 0 0 3px var(--ring-color)`。
2. `layout.css:490` 改 `outline: 2px solid var(--ring-color)`。
3. 复核其余 `var(--ring)` 用法都是 `box-shadow`（`shell.css:154`、`panels/01-containers.css:640`、
   `controls/02-inputs.css:29`）——保持不变。
4. `tokens.test.ts` 加守卫：任何 `outline` 声明不得引用 `--ring` / `--shadow-*`。

**验收**：Tauri 壳里 Tab 到窗口控制按钮有可见焦点环（需在桌面壳目视一次；浏览器里没有这组按钮）。

**风险**：低。

### W6 区域切换令牌化 + 颜色字面量清零（P1-3）📖👁

**现状**：`panels/07-zones.css` 里区域切换与"待生效横幅"写死 `#4457c7` / `#0f8a6a` 及 rgba，
无深色覆盖；深色下 `#4457c7` 叠 8% 底色对比度约 2.8:1。全仓另有 7 个文件共 25 处颜色字面量
（含 2 处 `var(--x, #兜底)`）。

**涉及文件**

- `secs-simulator-ui/src/styles/tokens.css`（新增令牌）
- `secs-simulator-ui/src/styles/panels/07-zones.css:91-103,144,160-180`
- `secs-simulator-ui/src/styles/layout.css:115,496-502`
- `secs-simulator-ui/src/styles/controls/01-buttons.css:46,50`
- `secs-simulator-ui/src/styles/controls/06-overlays.css:13`
- `secs-simulator-ui/src/styles/controls/11-modal-form.css:88`
- `secs-simulator-ui/src/styles/panels/05-pages.css:362,377`
- `secs-simulator-ui/src/styles/panels/08-monitor.css:25`
- `secs-simulator-ui/src/styles/tokens.test.ts`（新增守卫）

**步骤**

1. `tokens.css` 新增（浅 / 深各一套）：`--zone-config` / `--zone-runtime`（先与 `--tab-device` / `--tab-host` 同值，
   深色用 `#9aa8f7` / `#34d399`）、`--chrome-close` / `--chrome-close-active`、`--scrim`、`--shadow-card`、
   `--shadow-drawer`、`--btn-highlight`（主按钮顶部高光，浅 `rgba(255,255,255,.14)` / 深 `.18`；
   或写成 `color-mix(in srgb, var(--accent-ink) 14%, transparent)`）。
2. `07-zones.css` 全部改令牌 + `color-mix`（边框 35%、底色 8% / 6%）；删掉 `var(--warn, #b45309)` 的兜底字面量。
3. 其余 6 个文件的字面量逐个替换（清单见上）。
4. `tokens.test.ts` 新增守卫：**除 `tokens.css` 外，样式树里不得出现 `#hex` / `rgb(` / `hsl(`**
   （`var(--x, #fff)` 兜底也算）。先让测试红，再改到绿。
5. 用 W0 基线做浅 / 深各 12 页的前后对比。

**验收**：`npm test -- tokens` 绿；深色下「配置区」激活态对比度 ≥ 4.5:1；浅色视觉无变化。

**风险**：中。阴影 / 遮罩令牌化会动到弹窗、抽屉、卡片投影，需逐页目视；`--chrome-close` 是"系统红"，
要保持与 `--danger` 不同族。

### W7 图表坐标轴文字与高度（P1-4 📖 + P2）

**现状**：`VariableChart` 的 `palette.axis` 读 `--line-strong`（线条令牌当文字色：浅 ≈1.5:1、深 ≈1.8:1），
刻度字号写死 `10px` 且不随 `--font-scale`；图表高度默认 180px，1920 宽下成为 1300×180 的细条。

**涉及文件**：`secs-simulator-ui/src/features/charts/VariableChart.tsx:61,98,267,357`；
`secs-simulator-ui/src/features/charts/EventCurveChart.tsx`、`ParamCurveChart.tsx`（先确认是否自绘坐标轴）；
`secs-simulator-ui/src/styles/panels/02-visuals.css:292,370`（画布容器）

**步骤**

1. `palette.axis` 从 `--line-strong` 改 `--muted`（浅 `#5f6f85` / 深 `#8a9aad`，对底色 ≥ 4.5:1）；网格线继续用 `--line`。
2. 刻度字号从 `10px` 改为按 `--font-scale` 计算（读 `getComputedStyle(root).getPropertyValue('--font-scale')`，
   与 `readFontFamily` 同一套做法；`useThemeVersion` 已在 `--font-scale` 变化时 +1，会触发重绘）。
3. 高度：未传 `height` 时按视口取 `clamp(180, round(innerHeight * 0.24), 380)`（组件已在监听容器尺寸）。
4. 三张图统一（先 grep `context.font` / `fillText` 确认各自是否自绘坐标轴）。

**验收**：浅 / 深两套下刻度文字对比度 ≥ 4.5:1；字号 18px 时刻度随之变大；1920×1080 下图表高度 ≥ 240px。

**风险**：低–中。canvas 字号变化会改变标签宽度，需确认时间轴标签不重叠（`02-visuals.css` 的标签抽稀逻辑一起看）。

### W8 主色预设与语义色撞色（P1-5）✅ — 只调琥珀 / 玫瑰

**现状**：深色 amber 预设 `#fbbf24` 与 `--warn` 同值；rose 预设 `#fb7185` 与 `--danger #f87171` 只差几级
（实测深色 + 玫瑰下"事件执行"激活态与"FAILED"胶囊同色）。

**涉及文件**：`secs-simulator-ui/src/styles/tokens.css:254-336`；`secs-simulator-ui/src/styles/tokens.test.ts`；
`secs-simulator-ui/src/app/layout/GeneralSettingsModal.tsx`（可选：预设旁加一句说明）

**步骤**

1. （已拍板）只调整琥珀 / 玫瑰两个预设的色相，使与 `--warn` / `--danger` 的 HSL 色相差 ≥ 25°；
   蓝 / 靛 / 紫 / 翠绿 / 石墨不动（蓝、翠绿与 info / ok 同色相属正向语义）。
2. `tokens.test.ts` 加断言：每个 `[data-accent]` 预设（含深色）的 `--accent` 与 `--warn`、`--danger`
   的色相差 ≥ 25°；与 `--ok` / `--info` 不设阈值。
3. 具体色值：浅色琥珀 `#b45309`（hue≈32°，warn≈25°）要往黄移、深色 `#fbbf24` 与 `--warn` 同值必须换；
   浅色玫瑰 `#be123c`（hue≈345°，danger≈0°）要往品红移、深色 `#fb7185`（hue≈351°）同理。
   定值前用 W0 基线各截一张"预设色卡 + 警告 / 危险徽标"对比图确认可区分。

**验收**：8 个预设 × 2 主题下，主按钮与警告 / 危险徽标可一眼区分；`npm test -- tokens` 绿。

**风险**：中（色值需目视确认）。

### W9 字号档位落地（六档）+ 守卫（P1-7）📖

**现状**：`tokens.css:143-149` 声明"显式字号只从这五档取"，实际有 48 处档外字号
（10 / 10.5 / 11.5 / 12.5 / 14.5 / 15 / 18px）与 5 处 rem（0.88~0.98rem；根字号基准是 16px 而非 13px，
实际落在 14.1~15.7px），另有 1 处 `11px` 字面量（`04-pills.css:94`）虽在档内但没走令牌。

**涉及文件**（档外字号所在文件）

`controls/02-inputs.css:59`、`controls/03-fields.css:121,161`、`controls/04-pills.css:11,193`、
`controls/05-toasts.css:61,89,101,112`、`controls/06-overlays.css:79,89,120`、`controls/07-palette.css:15,32,87,107`、
`controls/08-blocks.css:115`、`controls/10-json-editor.css:25`、`controls/11-modal-form.css:83,117`、
`panels/02-visuals.css:70,190,304,393`、`panels/03-forms.css:13,18,45,83,96,147,181,278,385,438`、
`panels/04-events-hostsim.css:52,175,193,206,210,258,274`、`panels/07-zones.css:33,55,123,157`、
`panels/08-monitor.css:199,227,274,300,357,404,408,416`；守卫：`styles/tokens.test.ts`

**步骤**

1. 先加守卫测试（红）：`font-size` 只能是 `var(--fs-*)` 或 `calc(Npx * var(--font-scale))` 且
   N ∈ {11,12,13,16,18,20}（已拍板新增 18px 一档）；不允许 rem 字号。
2. `tokens.css` 补第六档 `--fs-lead: calc(18px * var(--font-scale))`，并把 `:143-149` 的注释从"五档"改成六档。
3. 机械替换（脚本辅助 + 人工复核）：
   - `10px` / `10.5px` / `11.5px` → `var(--fs-aux)`（11px）
   - `12.5px` → `var(--fs-body)`（12px）
   - `14.5px` / `15px` → `var(--fs-section)`（16px）
   - `18px` → `var(--fs-lead)`（18px，保持原大小，不并到 20px）
   - `0.88~0.98rem`（5 处）→ `calc(12px * var(--font-scale))` 或 `13px`
   - `04-pills.css:94` 的 `11px` 字面量 → `var(--fs-aux)`
4. 用 W0 基线做前后对比，重点看 Toast、命令面板、消息监控、事件执行明细（小字最密集的地方）。

**验收**：守卫测试绿；截图对比里没有"文字溢出 / 换行错位 / 标签重叠"。

**风险**：中。48 处 calc + 5 处 rem 的字号变化会改变信息密度，**单独一个 PR**，不要与 W6 / W14 混在一起。

### W10 表格 / 列表加载与错误态（P1-8）📖

**现状**：`DataTable` 没有 `loading` / `error`（首屏"暂无数据 + 0 条"与真的没数据不可区分）；
主机列表与方案库没有加载态（深链进详情页首帧显示"主机不存在"）；`useHostsV2` 的 `loading` 有人写没人用。

**涉及文件**

- `secs-simulator-ui/src/shared/ui/DataTable.tsx:41-125,349-350`、`src/shared/ui/EmptyState.tsx`
- `secs-simulator-ui/src/state/useBackend.ts`（加 `ready`）、`useHostsV2.ts:49,261`、
  `hostPlans.ts:71-103`（加 `loaded` / `error`）、`useAuditFeed.ts:30-43`（加 `loaded`）
- 调用方：`features/panels/DeviceOpsPanel.tsx:482`、`features/pages/HostListPage.tsx:296`、
  `features/panels/hostsim/HostTracePanel.tsx:218,323`、`HostCollectPanel.tsx:238,382`、
  `HostOverviewPanel.tsx:27-28`、`features/panels/AuditPanel.tsx:97`、`features/pages/HostDetailPage.tsx:37,45-52`

**步骤**

1. `DataTable` 加两个可选 prop（默认行为不变）：
   - `loading?: boolean` → `rows` 为空且 loading 时渲染 3 行骨架（`aria-busy="true"`），不显示 `emptyText`；
     已有行时不显示骨架（避免轮询闪烁）。
   - `error?: { message: string; onRetry?: () => void }` → 复用 `EmptyState` + "重试"按钮。
2. 数据源补"首轮是否已返回"标志（**只在首轮为 false**，之后恒为 true）：
   - `useBackend`：加 `ready: boolean`（首次 `sessions` 请求 settle 后置 true）。
   - `useHostsV2`：消费已有 `loading`（`:49`），区分"首轮未返回"与"刷新中"。
   - `useHostPlansDb`：返回 `[plans, setPlans, { loaded, error }]`（3 个消费方见上）；`catch` 里写 `error`，
     不再静默保持空列表。
   - `useAuditFeed`：加 `loaded: boolean`（已有 `error`）。
3. 接线：设备清单 `loading={!backend.ready}`；主机清单 `loading={hosts.loading && hosts.length === 0}`；
   主机方案表 `loading={!meta.loaded}` / `error={meta.error}`；审计 `loading={!feed.loaded}` / `error={feed.error}`；
   主机详情页在 `loading` 时显示"正在读取主机…"而不是"主机不存在"。
4. 配置区内的表格（晶圆属性 / 设备常量 / 事件与报告 / 变量配置）不单独接线——W2 的外壳加载分支已经挡住。
5. 测试：`DataTable.test.tsx` 加 2 例（loading 显示骨架且不显示 `emptyText`；error 显示重试并可点）；
   `useAuditFeed.test.tsx` 加 `loaded`；`hostPlans.test.ts`（W1 已建）加 `loaded` / `error`。

**验收**：后端未起 / 断网时，设备清单、主机清单、主机方案、审计四页显示"加载中 / 读取失败 + 重试"，
不再显示"暂无数据 / 还没有方案 / 主机不存在"。

**风险**：中。最大的坑是**轮询闪烁**——所有 `loading` 必须表达"首轮未返回"，不是"请求在途"。

### W11 图标图元补齐（P1-9）📖👁

**现状**：`IconName` 只有 20 个，缺 close / chevron / zone / check / alert；19 处回退到 Unicode 字形
（`▣ 配置区`、`◉ 运行区`、`×`、`▾`、`▸`），线宽与 1.8px SVG 体系不可比。

**涉及文件**：`secs-simulator-ui/src/shared/ui/Icon.tsx:11-31,170`；调用点：
`shared/ui/zone.tsx:104,121`、`app/layout/Sidebar.tsx:282,333,353,453,472`、`app/layout/TabBar.tsx:111`、
`shared/ui/ToastHost.tsx:51`、`shared/ui/ShortcutHelp.tsx:25`、`shared/ui/Modal.tsx:143`、
`shared/ui/MultiSelect.tsx:103`、`shared/ui/Collapsible.tsx:39`、
`features/panels/MessageMonitorDrawer.tsx:391,452`、`features/pages/DevicePage.tsx:214-215`、
`features/pages/HostDetailPage.tsx:92-93`

**步骤**

1. `IconName` 增补 `close`、`chevron-down`、`chevron-right`、`zone-config`、`zone-runtime`、`check`、`alert`
   （24×24、1.8px、圆角线帽，与现有风格一致）。
2. 逐处替换；纯装饰的保持 `aria-hidden`（`Icon` 默认已带）；`zone.tsx` 的 `▣ / ◉` 是按钮可访问名的一部分，
   替换后按钮仍需有可读名称（`aria-label="配置区"` / `"运行区"`）。
3. 守卫（推荐）：扫 `src/**/*.tsx`，不得出现 `▣ ◉ ▾ ▸`（`×` 需白名单，避免误伤文案）。
4. 目视检查页签关闭、Toast 关闭、弹窗关闭、折叠箭头在 16px 下清晰。

**验收**：全站关闭 / 箭头 / 区域图标统一为同一线宽的 SVG；`*.a11y.test.tsx` 全绿。

**风险**：低。

### W12 弹窗垂直居中（P1-10）📖👁

**现状**：`.overlay { align-items: flex-start; padding: 7vh 16px 16px }` → 所有弹窗顶对齐；
删除确认、命令面板、快捷键表这类矮弹窗悬在页面上部。

**涉及文件**：`secs-simulator-ui/src/styles/controls/06-overlays.css:5-17`；
`secs-simulator-ui/src/styles/controls/07-palette.css:2-5`

**步骤**

1. `.overlay { align-items: center; padding: 4vh 16px; }`；`.palette { align-self: flex-start; margin-top: 8vh; }`
   （命令面板保持靠上）。
2. 确认 `.modal { max-height: 82vh }` 在居中下不被裁切（82vh + 4vh×2 = 90vh < 100vh）。
3. e2e：删除确认框的垂直中心落在视口 40%~60%；命令面板顶部仍在视口 8%~20%。

**验收**：矮弹窗不再悬在页面顶部。

**风险**：低。

### W13 监控抽屉默认宽度（P1-11）✅📖

**现状**：`usePersistentState('secs.ui.monitor.width', 620)` → 1440 下占 43%，一展开就把主表挤到只剩 6 列；
「恢复默认」只重置 `preferences`，不含这个键。

**涉及文件**：`secs-simulator-ui/src/app/App.tsx:156,897`；
`secs-simulator-ui/src/app/layout/GeneralSettingsModal.tsx:44-58,86`

**步骤**

1. 默认值 `620` → `440`（1440 下约 30%，主表仍能显示 9~10 列）。
2. 「恢复默认」同时复位抽屉宽度：给 `GeneralSettingsModal` 加 `onResetMonitorWidth` 回调。
3. 可选：设置里加"消息监控宽度"滑杆（现在只有上下限）。
4. e2e（新 context、无 localStorage）：首次展开抽屉宽度 ≤ 460。

**验收**：新装 / 清空 localStorage 后抽屉 440px；老用户点「恢复默认」也能回到 440。

**风险**：低。老用户不点「恢复默认」仍是 620——这是预期（尊重已有偏好）。

### W14 900×600 导航可达性 + 粘性操作列（P1-12）👁

**现状**（桌面壳最小窗口 `tauri.conf.json:17-18` = 900×600）：

- 导航条右端把「参数模板」「审计」裁掉，且滚动条被隐藏（`responsive.css:75-80`），没有可见提示。
- 设备清单 / 主机清单的「操作」列整列出屏，需横向滚动才能点到。
- 设备详情页的导航 chrome（标题栏 + 导航条 + 页签栏 + 实例头 + 子页签）约占 45% 高度。

**涉及文件**：`secs-simulator-ui/src/styles/responsive.css:47-161`；`secs-simulator-ui/src/app/layout/Sidebar.tsx`；
`secs-simulator-ui/src/shared/ui/DataTable.tsx:20-38`（`Column`）；
`secs-simulator-ui/src/styles/panels/01-containers.css:460-512`

**步骤**

1. 导航条溢出提示：`≤960` 时 `.sidenav-nav` 去掉 `scrollbar-width: none` 改 `thin`；
   `Sidebar.tsx` 用 `ResizeObserver` 给 `.sidenav-nav` 加 `data-overflow="start|end|both"`，CSS 用 `mask-image` 做边缘渐隐。
2. 子页签：`≤960` 时 `.subtabs` 改 `flex-wrap: nowrap; overflow-x: auto`（现在换行占两行）。
3. 粘性操作列：`Column` 加 `sticky?: 'end'`；
   `.data-table td.sticky-end, th.sticky-end { position: sticky; right: 0; background: var(--surface); box-shadow: -1px 0 0 var(--line); }`；
   先在设备清单、主机清单、事件执行计划表三处开启。
4. chrome 压缩：`≤960` 时实例头与子页签的上下内边距各减 4px，把 45% 降到 ~38%。
5. e2e（900×600）：① 导航条最后一个入口可滚动到并可点击；② 设备清单「操作」列在未横向滚动时可见；
   ③ 页面无横向溢出（沿用 `ui-polish.spec.ts:30-38` 的断言方式）。

**验收**：900×600 下四个独立工具入口都可达；设备清单 / 主机清单的操作按钮无需横向滚动。

**风险**：高（本计划最侵入的一包）。粘性列与 `thead { position: sticky }`、列宽拖拽、选中行底色都有层叠关系，
需专门处理 z-index；单独 PR + 截图对比。

### W15 一致性收敛（P1-13）📖👁 — 6 个可独立合并的子项

**W15a 空态统一**

- 新增 `secs-simulator-ui/src/shared/ui/MissingSection.tsx`（标题 + 一句结果 + 一个 CTA，沿用 `.empty-state` 范式）。
- 替换：`features/editors/ConfigFormEditor.tsx:114-128`（session 段）、`features/panels/ConfigEditShell.tsx:113-133`
  （equipment 段）、`features/panels/CyclePanel.tsx:200-205`、`features/panels/PlanConfigPanel.tsx`（events 段）。
- `features/panels/ConstantsConfigPanel.tsx:127` 的 `emptyText`（一句话塞三件事）拆成
  `emptyTitle` / `emptyHint` / `emptyAction`（`DataTable` 加两个可选 prop）。

**W15b 保存槽位**（已拍板：统一为"表单末尾右下"）

- `ConfigEditShell` 增加 `footer` 槽（渲染在面板末尾、右对齐），表单型页面（链接配置 / 结构配置 /
  工艺周期 / 事件计划）把「保存」放进槽里，页面不再各自摆放；`ConnectionPanel.tsx:34-45` 现有的
  `editor-foot` 就是目标样式，结构配置与工艺周期需要从标题行挪下来。
- 表格型页面（设备常量）保持"行内确认即落盘"，但在表格上方加一行说明（"本页改动确认后立即保存"）。

**W15c 危险操作确认**

- `features/pages/DevicePage.tsx:252-283`：「停止设备」「下线」加 `ConfirmModal`（现在只有 title 说明）。
- `features/panels/AlarmsPanel.tsx:75-108,226-234`：报警风暴加确认（次数 > 100 时）+ 跑期间的「停止风暴」按钮
  + 已发计数（现在只有文案变"风暴中…"，且 `abortRef` 只在卸载时中止）。

**W15d 禁用原因**

- `AlarmsPanel`、`SendPanel`、`panels/hostsim/HostSendPanel.tsx:58-59` 在表单上方渲染一行 `hint`
  说明为什么不能点（"还没有选中 / 启动的设备""主机未连接"）。

**W15e 术语与大小写**

- `app/router.ts:87-99`：「链接配置」→「连接配置」（运行时用的是"连接 / 断开"）。
- `features/editors/ConfigFormEditor.tsx:142,163`：「会话 id」→「会话 ID」；`label="deviceId"` → 「Device ID」。
- `features/pages/HostListPage.tsx:220,376`：表头 / 导出列「Device ID」→「设备 ID」。
- `features/panels/CeidReportConfigPanel.tsx:320,374,573,613`：`header: 'offset'` → 「偏移」
  （`thead th` 有 `text-transform: uppercase`，`panels/01-containers.css:501`，所以现在显示成 "OFFSET"）。
- `app/App.tsx:563`：命令面板 hint 用 `DEVICE_STATUS_LABEL`（中文）而不是原始 `controlState`（"ONLINE"）。

**W15f 子页签激活态**

- 把 `styles/panels/04-events-hostsim.css:132` 的 `button.active:not(.segment):not(.segmented > button)`
  收窄为 `.config-toolbar button.active`（它本来是给配置编辑器的视图开关写的，却覆盖了全站 `button.active`）。
- 同时把 `styles/panels/07-zones.css:130-135` 的 `.subtab.active` 显式写成主色底（保持现有观感，避免视觉回退）。

**风险**：中。W15b / W15f 涉及观感与交互习惯，建议先决策再动手。

### W16 P2 backlog（按主题分组，逐条可独立认领）

| 主题 | 位置 | 一行修法 |
|---|---|---|
| 命令面板 ARIA | `shared/ui/CommandPalette.tsx:225-249` | `role="option"` 内嵌 `<button>` 不合法：行内改 `<span>`，或退回 `role="list"` + `listitem` |
| 列宽拖拽键盘 | `shared/ui/DataTable.tsx:418-439` | 抽 `useDragResize`（指针事件 + capture + 键盘 + `aria-valuenow`），与 `Sidebar.tsx:163-216` 共用 |
| 页签右键菜单键盘 | `app/layout/TabBar.tsx:118-167` | 打开时把焦点移入第一个可用 `menuitem`，实现上下键 + Esc 归还 |
| 非法输入静默回滚 | `shared/ui/CommitFields.tsx:22-30,70-85` | 加 `invalid` / `errorText` 通道：保留用户输入并标红，不静默回滚 |
| 表格无名 | `shared/ui/DataTable.tsx:353,527` | `<table>` 补 `aria-label`（用 `caption` 或新增 `tableLabel`） |
| 面板说明气泡 | `shared/ui/Panel.tsx:64-75` | `panel-title-wrap` 补 `aria-describedby`（复用 `FieldLabel` 的 `useFieldIds`） |
| 侧栏子页当前态 | `app/layout/Sidebar.tsx:345-354,464-473` | `nav-subpage` 补 `aria-current="page"`；未保存圆点统一成 `role="img"` 的 `<DirtyDot>` |
| 内部错误上屏 | `app/App.tsx:234,942,959,970` | 横幅 / toast 只显示稳定中文原因 + 下一步动作，原始异常进 console 或"复制详情" |
| 选中行无底色 | `styles/panels/01-containers.css:506-521` | 加 `tr[aria-selected='true'] { background: var(--accent-wash-strong) }` |
| 周期页首帧不取数 | `features/panels/CyclePanel.tsx:62-103,198-199` | 挂载时立刻取一次；`loaded` 随 `deviceId` 重置；失败写一行 `inline-note danger` |
| 方案保存失败静默 | `state/hostPlans.ts:122-134` | 失败回滚乐观更新 + toast（与 W10 的 `error` 一并做） |
| 「恢复默认」无确认 | `features/panels/hostsim/HostPresetsPanel.tsx:206-217` | 走 `ConfirmModal`，文案写清"将清空 N 条自定义模板" |
| 概览卡泄漏实现词 | `features/pages/DevicePage.tsx:505,513,534,552` | 改成结果式表述（"设备没启动时也是这个数""这三项来自已保存的配置"） |
| 常量空态过载 | `features/panels/ConstantsConfigPanel.tsx:127` | 拆成标题 + 说明 + 按钮（并入 W15a） |
| 审计标点与页脚 | `features/panels/AuditPanel.tsx:132,193` | 占位符半角逗号改全角；页脚"过滤 无"给分隔（"过滤：无"） |
| 快捷键表不准 | `app/App.tsx:127` | "1..9 / 0 跳到导航入口"改成实际键位（只有 6 个入口） |
| 主机 Trace 提示 | `features/panels/hostsim/HostTracePanel.tsx:640` | 半角逗号改全角；提示类文案不要套 `problems`（错误样式） |
| 监控抽屉对象下拉 | `features/panels/MessageMonitorDrawer.tsx` | 选项文案不显示完整 ULID（名称 + 缩略 id） |
| 浅色侧栏字面量 | `styles/layout.css:115` | 并入 W6 |
| 深色滚动条偏亮 | `styles/base.css:102-126` | 新增 `--scroll-thumb`（深色给 `rgba(148,170,196,.16)`），宽度降到 8px |
| 断点四套 | `styles/responsive.css:8,41,47,163`；`shell.css:324`；`layout.css:92` | 收成 `--bp-*` 四个变量；`.sidenav-resizer` 的隐藏条件与侧栏降级同阈值 |
| z-index 无登记 | `layout.css`、`shell.css`、`panels/01-containers.css` | tokens.css 加 `--z-*` 阶梯并逐处替换，文件头写层级表 |
| `.chip` 字号冲突 | `controls/01-buttons.css:133-139` vs `controls/04-pills.css:188-194` | 只留一处（建议 `04-pills.css`，归 `--fs-aux`） |
| 死代码 | `styles/responsive.css:64-66`（`.sidenav::before`） | 确认无定义后删除 |
| 报文模板表末行腰斩 | `styles/panels/01-containers.css:460-467` | 详情页子表也给 `max-height: none` + flex 传高，或加 `scroll-snap-type: y proximity` |
| 字号 18px 侧栏截断 | `styles/layout.css`（侧栏宽度写死 px） | 侧栏宽度按 `--font-scale` 折算，或 18px 时允许换行 |

## 4. 验证与门禁

| 目的 | 命令 | 期望 |
|---|---|---|
| 类型 + 构建 | `npm --prefix secs-simulator-ui run build` | `tsc --noEmit` 无错，vite 构建成功 |
| 单测（全量） | `npm --prefix secs-simulator-ui test` | 全绿 |
| 单测（按包） | `npm --prefix secs-simulator-ui test -- hostPlans ConfigEditShell tokens DataTable Icon` | 对应文件全绿 |
| 界面文案门禁 | `powershell -ExecutionPolicy Bypass -File secs-simulator-ui/scripts/check-ui-words.ps1` | 通过 |
| 前端全量门禁 | `powershell -ExecutionPolicy Bypass -File secs-simulator-ui/scripts/check.ps1` | tsc + 文案 + Vitest + Playwright 全绿 |
| 单条 e2e | `npm --prefix secs-simulator-ui run test:e2e -- scripts/e2e/ui-polish.spec.ts` | 通过 |
| 视觉对比 | `UI_SHEET=1 npm --prefix secs-simulator-ui run test:e2e -- scripts/e2e/ui-sheet.spec.ts` | 产出 `test-results/ui-sheet/` 24 张，人工对比 |
| 手工走查 | `node secs-simulator-ui/scripts/mock-ui-server.mjs` → 浏览器打开 `http://127.0.0.1:4199/` | 按各包"验收"逐条看 |

后端门禁本次不需要跑（不改后端）；若最终决定改 `openapi.yaml` 或后端，再跑
`powershell -ExecutionPolicy Bypass -File secs-simulator-service/scripts/check.ps1`。

## 5. 风险、回滚与并行

- **回滚**：每个工作包一个独立 PR，回滚 = revert 单个 PR；W15 的 6 个子项各自成 PR。
- **高风险**：W14（粘性列 / 层叠）、W9（字号）、W6（阴影 / 遮罩令牌化）、W8（预设色）。
- **共同风险**：CSS 改动没有自动视觉回归——W0 的截图基线是唯一护栏，**必须先做**。
- **轮询闪烁**：W10 的 `loading` 必须表达"首轮未返回"，不是"请求在途"。
- **不要混包**：W9 不要与 W6 / W14 放同一个 PR（视觉变化互相干扰，无法定位）。
- **并行**：批次 1 的 W1–W5 互不依赖，可并行；W6 / W7 / W12 / W13 只改 CSS 与图表，可并行但都要等 W0；
  W10 与 W15a（W2 之后）可并行。

## 6. 已拍板（2026-12-08）

| # | 决策 | 结论 | 影响 |
|---|---|---|---|
| 1 | W8 主色预设 | **只调整琥珀 / 玫瑰**两个预设的色相（与 `--warn` / `--danger` 拉开 ≥ 25°）；蓝 / 靛 / 紫 / 翠绿 / 石墨不动 | W8 步骤 1–3 |
| 2 | W9 的 18px | **新增一档 `--fs-lead: calc(18px * var(--font-scale))`**，令牌注释改成六档；守卫允许集合 = {11,12,13,16,18,20} | W9 步骤 1–3 |
| 3 | W15b 保存按钮 | **统一为"表单末尾右下"**：由 `ConfigEditShell` 提供 `footer` 槽；表格型页面（设备常量）保持行内确认即落盘 + 表格上方一行说明 | W15b |
| 4 | W0 截图基线 | **入库**：`secs-simulator-ui/scripts/e2e/ui-sheet.spec.ts`，默认 skip、`UI_SHEET=1` 才跑 | W0 |
| 5 | 评审报告归档 | **归档**：`docs/reports/ui-review-2026-12-08.md` | — |

以上五项已按结论写进对应工作包；后续实施不再需要额外决策，除非色值（W8 步骤 3）目视不通过。

## 7. 附录：评审条目 → 工作包对照

| 评审条目 | 工作包 |
|---|---|
| P0-1 主机方案编辑不落库 ✅ | W1 |
| P0-2 配置页加载期误报 JSON 错误 ✅ | W2 |
| P1-1 禁用态危险按钮仍红 ✅ | W3 |
| P1-2 表格横向滚动条常驻（3px 溢出）✅ | W4 |
| P1-3 区域切换写死色 / 深色对比度 2.8:1 📖👁 | W6 |
| P1-4 图表坐标轴 10px + 线条令牌当文字色 📖 | W7 |
| P1-5 主色预设与语义色撞色 ✅ | W8 |
| P1-6 窗口控制按钮焦点环失效 📖 | W5 |
| P1-7 字号档位未落地（48 处 calc + 5 处 rem）📖 | W9 |
| P1-8 表格 / 主机列表 / 方案库无加载错误态 📖 | W10 |
| P1-9 图标库缺基础图元，19 处 Unicode 回退 📖👁 | W11 |
| P1-10 模态框统一顶对齐 📖👁 | W12 |
| P1-11 监控抽屉默认 620px ✅📖 | W13 |
| P1-12 900×600 导航裁切 + 操作列出屏 👁 | W14 |
| P1-13 同类元素 3~4 套写法 📖👁 | W15（W15a–W15f） |
| P2 全部（可访问性 / 状态 / 文案 / 样式细节） | W16 |

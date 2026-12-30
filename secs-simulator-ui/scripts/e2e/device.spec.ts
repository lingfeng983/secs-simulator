import { expect, test } from '@playwright/test';
import { mockApi, openDeviceFromSidebar, openSubTab, switchZone } from './fixtures';

/**
 * 设备域：配置区 6 页 + 运行区 6 页，每页的关键控件都点一遍。
 *
 * <p>断言分两层：页面"该出现的东西在"（内容与空态），以及按钮"真的打到后端"
 * （可变 mock 的 calls / 状态）。只查 DOM 存在会把"点了没反应"放过去。</p>
 */

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

/** 从工作台进设备的运行区（侧栏树是最短路径）。 */
async function gotoDevice(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/');
  await openDeviceFromSidebar(page, 'LINE1');
}

/* ==================== 配置区 ==================== */

test('配置区·概览：设备定义摘要一眼读完', async ({ page }) => {
  await page.goto('/#/device/line1/config/overview');
  /* 子页签已说明是哪一页：面板不再有标题行，内容直接开始 */
  await expect(page.locator('#panel-overview')).toBeVisible();
  await expect(page.locator('#panel-overview .panel-head')).toHaveCount(0);
  const table = page.locator('#panel-overview table').first();
  await expect(table).toContainText('line1');
  await expect(table).toContainText('LINE1');
  await expect(table).toContainText('line1.json');
});

test('操作栏带监听端点：地址:端口 · Device ID', async ({ page }) => {
  await page.goto('/#/device/line1/runtime/plans');
  const tag = page.locator('.detail-bar .endpoint-tag');
  /* 监听地址取配置 session 段；没写 bindHost 时按后端默认的 0.0.0.0 */
  await expect(tag).toContainText('0.0.0.0:5000');
  await expect(tag).toContainText('Device ID 10');
});

test('配置区·连接配置：14 个字段，保存要确认重启会话', async ({ page }) => {
  const state = await mockApi(page);
  await page.goto('/#/device/line1/config/connection');

  const panel = page.locator('#panel-connection');
  await expect(panel).toBeVisible();
  /* 3.2 起一行一个配置项用 .modal-field：标题列对齐，说明收进标题悬浮气泡（默认隐藏但要挂在 DOM 上）。
     3.3 起 T3–T8 与 Trace 容量收进「高级」；2026-11-21 起高级段不再折叠，字段直接平铺；
     2026-12-15 起新增「协议」下拉（HSMS-SS / SECS-I over TCP），共 14 个字段。 */
  await expect(panel.locator('.modal-field-label', { hasText: '会话 id' })).toBeVisible();
  await expect(panel.getByLabel('协议', { exact: true })).toHaveValue('hsms-ss');
  await expect(panel.locator('.field-tip', { hasText: '唯一标识' })).toBeAttached();
  await expect(panel.locator('.modal-field')).toHaveCount(14);
  /* 2026-11-20 起顶部只留「保存」（重新载入/校验已删），未保存与否看页签小圆点 */
  await expect(panel.getByRole('button', { name: '重新载入' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '校验' })).toHaveCount(0);

  /* 先做一处真实改动：空改动点保存只会提示「本页没有改动」，验证不到保存链路。 */
  const port = panel.locator('.modal-field').filter({ hasText: 'HSMS 端口' }).locator('input');
  await port.fill('5011');
  await port.press('Enter');

  await panel.getByRole('button', { name: '保存' }).click();
  /* 设备正跑着，保存连接参数会重建会话，必须先确认再期望成功提示。 */
  await expect(page.getByRole('dialog')).toContainText('保存连接参数并重启会话');
  await page.getByRole('dialog').getByRole('button', { name: '保存并重启会话' }).click();
  await expect(page.locator('.toast').first()).toBeVisible();
  await expect.poll(() => state.calls.some((call) => call.startsWith('PUT /api/v1/configs/'))).toBe(true);
});

test('配置区·配置原文：JSON 高亮、格式化、校验、保存、导入导出', async ({ page }) => {
  const state = await mockApi(page);
  await page.goto('/#/device/line1/config/document');

  const panel = page.locator('#panel-config');
  const editor = panel.locator('.config-json-editor');
  await expect(editor).toBeVisible();
  await expect(editor.locator('pre .json-key').first()).toBeVisible();

  const textarea = panel.locator('textarea.config-editor');
  await expect(textarea).toHaveValue(/schemaVersion/);

  /* 格式化：压缩的 JSON 变成缩进格式 */
  await textarea.fill('{"a":1,"b":[2,3]}');
  await editor.getByRole('button', { name: '格式化' }).click();
  await expect(textarea).toHaveValue(/{\n  "a": 1,/);

  await panel.getByRole('button', { name: '校验' }).click();
  await expect(panel.getByText('校验通过')).toBeVisible();

  await panel.getByRole('button', { name: '保存' }).click();
  /* 整份保存成功后只在右下角提示：页面内不再重复写一句"已保存" */
  await expect(page.locator('.toast').first()).toContainText('已保存 line1.json');

  /* 导出走保存对话框（Chromium 无 API 时回落下载） */
  const downloadPromise = page.waitForEvent('download');
  await panel.getByRole('button', { name: '导出 JSON' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('line1.json');

  /* 重新载入：没有改动时不该弹确认 */
  await panel.getByRole('button', { name: '重新载入' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => state.calls.filter((call) => call.startsWith('GET /api/v1/configs/line1.json')).length)
    .toBeGreaterThan(1);
});

test('配置区·配置原文：改了再重新载入要确认丢改动', async ({ page }) => {
  await page.goto('/#/device/line1/config/document');
  const panel = page.locator('#panel-config');
  await panel.locator('textarea.config-editor').fill('{"draft":true}');
  await expect(panel.getByText('有未保存改动')).toBeVisible();

  await panel.getByRole('button', { name: '重新载入' }).click();
  /* 确认框由草稿统一提供（与结构化页同一套文案） */
  await expect(page.getByRole('dialog')).toContainText('放弃未保存的改动');
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
  await expect(panel.locator('textarea.config-editor')).toHaveValue('{"draft":true}');

  await panel.getByRole('button', { name: '重新载入' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '放弃并重新载入' }).click();
  await expect(panel.locator('textarea.config-editor')).toHaveValue(/schemaVersion/);
});

test('配置区·版本历史：列出快照与 SHA 前缀', async ({ page }) => {
  await page.goto('/#/device/line1/config/revisions');
  const table = page.locator('.tab-page table').first();
  await expect(table).toContainText('v2');
  await expect(table).toContainText('修改超时');
  await expect(table).toContainText('aabbccddeeff');
});

/* ==================== 运行区 ==================== */

test('设备清单：离线可手动上线，在线可下线（等价 S1F17 / S1F15）', async ({ page }) => {
  const state = await mockApi(page);
  await page.goto('/');

  /* line2 在夹具里是"端口开着但没建链"（启动态）。先停再启，拿到一次干净的建链：
     建链只到 COMMUNICATING（已连接、仍离线），上线要单独一步。 */
  const row = page.locator('#panel-sessions tbody tr', { hasText: 'line2' }).first();
  await row.getByRole('button', { name: '停止' }).click();
  await page.getByRole('dialog').locator('.modal-foot').getByRole('button', { name: '停止' }).click();
  await expect.poll(() => state.sessions.find((item) => item.id === 'line2')?.state).toBe('CLOSED');

  await row.getByRole('button', { name: '启动' }).click();
  await expect.poll(() => state.sessions.find((item) => item.id === 'line2')?.controlState)
    .toBe('COMMUNICATING');

  /* 已连接但离线：徽标是「离线」，行上出现「上线」而不是「下线」 */
  await expect(row.locator('.badge', { hasText: '离线' })).toBeVisible();
  await expect(row.getByRole('button', { name: '下线' })).toHaveCount(0);

  await row.getByRole('button', { name: '上线' }).click();
  await expect.poll(() => state.calls.some((call) => call.endsWith('/link/online'))).toBe(true);
  await expect.poll(() => state.sessions.find((item) => item.id === 'line2')?.controlState).toBe('ONLINE');
  await expect(row.locator('.badge', { hasText: '在线' })).toBeVisible();

  await row.getByRole('button', { name: '下线' }).click();
  await expect.poll(() => state.sessions.find((item) => item.id === 'line2')?.controlState).toBe('OFFLINE');
  await expect(row.getByRole('button', { name: '上线' })).toHaveCount(0);
});

test('设备页头的「停止设备」「下线」都要先确认（P1-13 W15c）', async ({ page }) => {
  const state = await mockApi(page);
  /* line1 夹具里是 ONLINE：页头会出「停止设备」与「下线」两个危险动作 */
  await page.goto('/#/device/line1/runtime/plans');
  await expect(page.locator('#panel-events')).toBeVisible();

  const actions = page.locator('.detail-actions');

  /* 下线：点下去先弹确认，取消则什么都不发生 */
  await actions.getByRole('button', { name: '下线' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('退出在线状态');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect.poll(() => state.sessions.find((item) => item.id === 'line1')?.controlState).toBe('ONLINE');

  /* 再点一次并确认：真的打到后端 */
  await actions.getByRole('button', { name: '下线' }).click();
  await page.getByRole('dialog').locator('.modal-foot').getByRole('button', { name: '下线' }).click();
  await expect.poll(() => state.sessions.find((item) => item.id === 'line1')?.controlState).toBe('OFFLINE');

  /* 停止设备：同样先确认，取消后端口仍开着 */
  await actions.getByRole('button', { name: '停止设备' }).click();
  await expect(page.getByRole('dialog')).toContainText('端口监听会停掉');
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
  await expect.poll(() => state.sessions.find((item) => item.id === 'line1')?.state).toBe('OPEN');

  await actions.getByRole('button', { name: '停止设备' }).click();
  await page.getByRole('dialog').locator('.modal-foot').getByRole('button', { name: '停止设备' }).click();
  await expect.poll(() => state.sessions.find((item) => item.id === 'line1')?.state).toBe('CLOSED');
});

test('运行区·事件计划：离线禁用启动（§2.2 门控），上线后启动即运行', async ({ page }) => {
  const state = await mockApi(page);
  /* line2 置成"已连接但离线"：严格 GEM 下这种状态不能上报 S6F11 */
  const line2 = state.sessions.find((item) => item.id === 'line2');
  if (line2 !== undefined) {
    line2.state = 'OPEN';
    line2.controlState = 'COMMUNICATING';
  }
  await page.goto('/#/device/line2/runtime/plans');

  const row = page.locator('#panel-events tbody tr', { hasText: 'beat' }).first();
  await expect(row.locator('.badge', { hasText: '已停止' })).toBeVisible();

  /* §2.2 ONLINE 门控：离线时启动按钮直接禁用（后端同样 409 not-online） */
  const start = row.getByRole('button', { name: '启动' });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAttribute('title', /设备离线/);
  /* 周期预览已归「工艺周期」页（M4 拆分） */
  await expect(page.locator('#panel-events')).not.toContainText('事件周期预览');

  /* 上线后可启动：周期计划启动即触发一次（D2），状态徽标直接进「运行中」 */
  if (line2 !== undefined) {
    line2.controlState = 'ONLINE';
  }
  await page.reload();
  const rowAfter = page.locator('#panel-events tbody tr', { hasText: 'beat' }).first();
  await rowAfter.getByRole('button', { name: '启动' }).click();
  await expect(rowAfter.locator('.badge', { hasText: '运行中' })).toBeVisible();
});

test('运行区·工艺周期：运行卡轮询 + 启动/停止（§2.4 M4）', async ({ page }) => {
  const state = await mockApi(page);
  /* 运行卡从配置区移到运行区「工艺周期」页：配置区只改定义，免得改配置时顺手停了周期。 */
  await page.goto('/#/device/line1/runtime/cycle');
  const run = page.locator('#panel-cycle-run');
  await expect(run).toBeVisible();
  /* 2026-11-20 用户反馈：停止态且一条片内事件都没发过时，不再摆
     「停止 / 待启动（值冻结）/ 已发片内事件 0 条 /（设备离线…）」这串描述——
     只留底部的启动/停止按钮（启停状态由按钮可点与否自明）。 */
  await expect(run.locator('.state-pill')).toHaveCount(0);
  await expect(run).not.toContainText('待启动');
  await expect(run).not.toContainText('已发片内事件');

  await run.getByRole('button', { name: '启动周期' }).click();
  await expect.poll(() => state.cycle.state, { timeout: 5_000 }).toBe('RUNNING');
  await expect(run.locator('.state-pill', { hasText: '运行中' })).toBeVisible();
  await expect(run).toContainText('第 1 片');
  await expect(run).toContainText('进度 1/25 片');
  await expect(run).toContainText('已发片内事件');

  await run.getByRole('button', { name: '停止周期' }).click();
  /* 停下后（且没发过片内事件）状态行整行收起，回到只有按钮的形态 */
  await expect(run.locator('.state-pill')).toHaveCount(0);
});

test('实时消息监控抽屉：单对象切换 + 报文折叠 + 收发配色', async ({ page }) => {
  await page.goto('/#/device/line1/runtime/plans');
  /* 运行区不再单独摆一块消息列表，子页里也没有「报文收发」 */
  await expect(page.locator('#panel-messages')).toHaveCount(0);
  await expect(page.locator('.subtabs')).not.toContainText('报文收发');

  const drawer = page.locator('.monitor-drawer');
  await expect(drawer).toHaveCount(0);
  await page.locator('.monitor-toggle').click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: '收起消息监控' })).toBeVisible();
  /* 顶栏按钮不再带消息条数 */
  await expect(page.locator('.monitor-toggle .monitor-count')).toHaveCount(0);

  /* 抽屉是侧边栏：主内容让出同样的宽度，抽屉内部不横向溢出 */
  const drawerBox = await drawer.boundingBox();
  const mainBox = await page.locator('.main-col').boundingBox();
  expect(drawerBox).not.toBeNull();
  expect(mainBox).not.toBeNull();
  if (drawerBox !== null && mainBox !== null) {
    expect(drawerBox.width).toBeGreaterThan(300);
    expect(mainBox.x + mainBox.width).toBeLessThanOrEqual(drawerBox.x + 1);
  }
  expect(await drawer.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

  /* 默认只看当前设备 */
  await expect(drawer.getByLabel('选择要查看的设备或主机')).toHaveValue('device:line1');
  await expect(drawer.getByLabel('选择要查看的设备或主机').locator('option:checked')).toContainText('line1');

  /* 接收 / 发送用不同的行样式与徽标区分 */
  await expect(drawer.locator('.mm-row.recv').first()).toBeVisible();
  await expect(drawer.locator('.mm-row.sent').first()).toBeVisible();
  await expect(drawer.locator('.mm-chip.recv').first()).toBeVisible();
  await expect(drawer.locator('.mm-chip.sent').first()).toBeVisible();
  await expect(drawer.getByText('S1F1 W', { exact: true })).toBeVisible();

  /* 报文体默认不展示，点行才展开 */
  await expect(drawer.locator('.mm-body')).toHaveCount(0);
  const s6f11 = drawer.locator('.mm-row', { hasText: 'S6F11 W' }).first();
  await s6f11.click();
  await expect(drawer.locator('.mm-body')).toHaveCount(1);
  await expect(drawer.locator('.mm-body')).toContainText('<L[3]>');
  await s6f11.click();
  await expect(drawer.locator('.mm-body')).toHaveCount(0);

  /* 一次只看一个对象：切到主机后，设备独有的 S6F11 不再出现 */
  await drawer.getByLabel('选择要查看的设备或主机').selectOption('host:host-1');
  await expect(drawer.getByLabel('选择要查看的设备或主机').locator('option:checked')).toContainText('host-1');
  await expect(drawer.getByText('S6F11 W', { exact: true })).toHaveCount(0);
  await expect(drawer.getByText('S1F1 W', { exact: true })).toBeVisible();
  await drawer.getByLabel('选择要查看的设备或主机').selectOption('device:line1');
  await expect(drawer.getByLabel('选择要查看的设备或主机').locator('option:checked')).toContainText('line1');
  await expect(drawer.getByText('S6F11 W', { exact: true })).toBeVisible();

  await drawer.getByLabel('按方向过滤').selectOption('sent');
  await expect(drawer.locator('.mm-row.recv')).toHaveCount(0);
  await drawer.getByLabel('按方向过滤').selectOption('all');

  await drawer.getByLabel('按 SxFy 过滤').fill('S6F11');
  await expect(drawer.getByText('S1F1 W', { exact: true })).toHaveCount(0);
  await expect(drawer.getByText('S6F11 W', { exact: true })).toBeVisible();
  await drawer.getByLabel('按 SxFy 过滤').fill('');

  await drawer.getByRole('button', { name: '收起消息监控' }).click();
  await expect(drawer).toHaveCount(0);
});

test('运行区·消息发送：发送 SML / 压测发送', async ({ page }) => {
  await mockApi(page);
  await page.goto('/#/device/line1/runtime/messages');

  const send = page.locator('#panel-send');
  await expect(send).toBeVisible();
  await send.locator('textarea.sml-editor').fill('S1F13 W');
  await send.getByRole('button', { name: '发送 SML' }).click();
  await expect(send.getByText(/发送 line1\s+S1F13 W/)).toBeVisible();

  await send.getByRole('button', { name: '压测发送' }).click();
  await expect(page.locator('.toast').first()).toBeVisible();
});

test('运行区·报警风暴：活动报警 / 置位清除 / 报警风暴', async ({ page }) => {
  const state = await mockApi(page);
  /* 2026-11-20 起「报警风暴」是独立页签，不再和消息发送同页 */
  await page.goto('/#/device/line1/runtime/alarms');

  const alarms = page.locator('#panel-alarms');
  await expect(alarms).toBeVisible();

  /* 活动报警明细来自 GET /api/v2/devices/{id}/runtime/alarms（不是 S5F1 重放）：
     夹具里那条 1001 必须直接出现在表里 */
  const activeAlarms = page.locator('#panel-active-alarms');
  await expect(activeAlarms.getByRole('cell', { name: '1001', exact: true })).toBeVisible();
  await expect.poll(() => state.calls.filter((call) => call.includes('/alarms')).length).toBeGreaterThan(0);

  await alarms.getByRole('button', { name: '置位报警' }).click();
  await expect.poll(() => state.calls.filter((call) => call.includes('/alarm/')).length).toBeGreaterThan(0);
  await alarms.getByRole('button', { name: '清除报警' }).click();
  await expect.poll(() => state.calls.filter((call) => call.includes('/alarm/')).length).toBeGreaterThan(1);
  await alarms.getByRole('button', { name: '报警风暴' }).click();
  await expect(page.locator('.toast').first()).toBeVisible();
});

test('报警风暴：次数超过 100 先确认，取消则一条都不发（P1-13 W15c）', async ({ page }) => {
  const state = await mockApi(page);
  await page.goto('/#/device/line1/runtime/alarms');

  const alarms = page.locator('#panel-alarms');
  await expect(alarms).toBeVisible();
  /* 只数 POST：一次风暴 = 1 条 POST 受理 + N 条 GET 轮询，两条都带 /burst */
  const burstCalls = () =>
    state.calls.filter((call) => call.startsWith('POST ') && call.includes('/burst')).length;

  /* 默认 100 条：不弹确认，直接跑 */
  await expect(alarms.getByLabel('风暴次数')).toHaveValue('100');
  await alarms.getByRole('button', { name: '报警风暴' }).click();
  await expect.poll(burstCalls).toBe(1);

  /* 改成 500 条：先弹确认，取消后不再发 */
  await alarms.getByLabel('风暴次数').fill('500');
  await alarms.getByRole('button', { name: '报警风暴' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('500 条 S5F1');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect.poll(burstCalls).toBe(1);

  /* 确认后才真的发 */
  await alarms.getByRole('button', { name: '报警风暴' }).click();
  await page.getByRole('dialog').locator('.modal-foot').getByRole('button', { name: '开始风暴' }).click();
  await expect.poll(burstCalls).toBe(2);
});

/* ==================== 两段式骨架 ==================== */


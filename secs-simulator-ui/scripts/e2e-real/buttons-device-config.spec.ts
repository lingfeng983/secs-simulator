import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

test.skip(process.env.E2E_REAL_URL === undefined, '需要 E2E_REAL_URL 指向真实 secs-sim');

/**
 * 真实后端 E2E：设备配置区按钮全覆盖。
 *
 * 这套用例只操作自己种下的 btn-devcfg.json（端口 5631），不碰其它设备；
 * 每个用例结束都把配置原文与设备会话恢复到基线，避免用例之间互相污染。
 */

const CONFIG = 'btn-devcfg.json';
const SEED_SESSION_ID = 'btn-devcfg';
const SEED_PORT = 5631;
const SEED_EQ_NAME = 'BTN-DEVCFG';

/** 设备配置区页签 id → 面板 id。 */
const PANEL_ID: Record<string, string> = {
  overview: 'overview',
  connection: 'connection',
  structure: 'structure',
  constants: 'constants-config',
  context: 'context-config',
  svids: 'svid-config',
  events: 'ceid-report-config',
  cycle: 'cycle',
  plans: 'plan-config',
  document: 'config',
  revisions: 'revisions',
};

interface ConfigSnapshot {
  name: string;
  text: string;
  modifiedMs: number;
}

interface SessionRow {
  id: string;
  state: string;
  controlState?: string;
  device: string;
  config?: string;
}

let originalText = '';
let sessionId = '';

/* ─────────────────────────── 服务端工具 ─────────────────────────── */

async function getConfig(request: APIRequestContext): Promise<ConfigSnapshot | null> {
  const resp = await request.get(`/api/v1/configs/${CONFIG}`);
  if (!resp.ok()) {
    return null;
  }
  return (await resp.json()) as ConfigSnapshot;
}

/** 把配置原文写回 JSON（If-Match 用当前 modifiedMs；被并发改动时重试）。 */
async function putConfigText(request: APIRequestContext, text: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const snap = await getConfig(request);
    if (snap === null || snap.text === text) {
      return;
    }
    const resp = await request.put(`/api/v1/configs/${CONFIG}`, {
      headers: { 'Content-Type': 'application/json', 'If-Match': String(snap.modifiedMs) },
      data: text,
    });
    if (resp.ok()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** 读当前配置，按需改根对象后以新的 If-Match 写回（用于个别用例预置数据）。 */
async function putConfigObject(
  request: APIRequestContext,
  mutate: (root: { equipment: Record<string, unknown> }) => void,
): Promise<void> {
  const snap = await getConfig(request);
  expect(snap, `配置 ${CONFIG} 应可读取`).not.toBeNull();
  const parsed = JSON.parse(snap?.text ?? '{}') as { equipment: Record<string, unknown> };
  mutate(parsed);
  const resp = await request.put(`/api/v1/configs/${CONFIG}`, {
    headers: { 'Content-Type': 'application/json', 'If-Match': String(snap?.modifiedMs ?? '') },
    data: JSON.stringify(parsed, null, 2),
  });
  expect(resp.status(), '预置配置写入应成功').toBe(200);
}

async function listSessions(request: APIRequestContext): Promise<SessionRow[]> {
  const resp = await request.get('/api/v1/sessions');
  if (!resp.ok()) {
    return [];
  }
  return ((await resp.json()) as { sessions?: SessionRow[] }).sessions ?? [];
}

async function findOwnSession(request: APIRequestContext): Promise<SessionRow | undefined> {
  return (await listSessions(request)).find((item) => item.config === CONFIG);
}

/** 确保种子会话存在且端口在监听；失败时把 sessionId 留空，由调用方断言。 */
async function syncSession(request: APIRequestContext): Promise<void> {
  let row = await findOwnSession(request);
  if (row === undefined) {
    await request.post('/api/v1/sessions', { data: { config: CONFIG } });
    for (let i = 0; i < 30 && row === undefined; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      row = await findOwnSession(request);
    }
  }
  if (row !== undefined && row.state !== 'OPEN' && row.state !== 'OPENING') {
    await request.post(`/api/v2/devices/${encodeURIComponent(row.id)}/link/connect`);
    for (let i = 0; i < 40; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const next = await findOwnSession(request);
      if (next !== undefined && (next.state === 'OPEN' || next.state === 'OPENING')) {
        row = next;
        break;
      }
    }
  }
  if (row !== undefined) {
    sessionId = row.id;
  }
}

/* ─────────────────────────── 页面工具 ─────────────────────────── */

async function waitPanelReady(page: Page, panel: Locator, pageId: string): Promise<void> {
  switch (pageId) {
    case 'overview':
      await expect(panel.getByText(CONFIG, { exact: true })).toBeVisible();
      break;
    case 'connection':
      await expect(panel.getByRole('combobox', { name: '协议', exact: true })).toBeVisible();
      break;
    case 'structure':
      await expect(panel.getByRole('button', { name: /新增单元/ })).toBeVisible();
      break;
    case 'constants':
      await expect(panel.getByRole('button', { name: /新建常量/ })).toBeVisible();
      break;
    case 'context':
      await expect(panel.getByRole('button', { name: /新建属性/ })).toBeVisible();
      break;
    case 'svids':
      await expect(panel.getByRole('button', { name: /新建变量/ })).toBeVisible();
      break;
    case 'events':
      await expect(panel.getByRole('button', { name: /新建全局 CEID/ })).toBeVisible();
      break;
    case 'cycle':
      await expect(panel.getByRole('button', { name: /周期事件/ })).toBeVisible();
      break;
    case 'plans':
      await expect(panel.getByRole('button', { name: /新建事件计划/ })).toBeVisible();
      break;
    case 'document': {
      const textarea = panel.getByLabel('配置 JSON 原文');
      await expect(textarea).toBeVisible();
      await expect.poll(async () => (await textarea.inputValue()).length).toBeGreaterThan(100);
      break;
    }
    case 'revisions':
      await expect(panel.getByRole('heading', { name: '配置版本历史' })).toBeVisible();
      break;
    default:
      break;
  }
}

/** 直接打开设备配置区某一页并等待该页内容就绪。 */
async function openConfigPage(page: Page, pageId: string): Promise<Locator> {
  await page.goto(`/#/device/${encodeURIComponent(sessionId)}/config/${pageId}`);
  await expect(page.locator('.zone-switch')).toBeVisible();
  const panel = page.locator(`#panel-${PANEL_ID[pageId] ?? pageId}`);
  await expect(panel).toBeVisible();
  await waitPanelReady(page, panel, pageId);
  return panel;
}

/** 通过子页签切换（同一文档内切换，不重载草稿仓库）。 */
async function switchSubTab(page: Page, label: string): Promise<void> {
  const tab = page.locator('.subtabs').getByRole('tab', { name: label, exact: true });
  await expect(tab).toBeVisible();
  await tab.click();
}

/** 操作栏里的设备级按钮组。 */
function headerActions(page: Page): Locator {
  return page.locator('.detail-bar .detail-actions');
}

/** 弹窗底部按钮（避开标题栏的关闭按钮）。 */
async function clickDialogButton(dialog: Locator, name: string): Promise<void> {
  await dialog.locator('.modal-foot').getByRole('button', { name, exact: true }).click();
}

/** 文本/数字输入框：失焦或回车才提交，这里统一用回车上交。 */
async function enter(locator: Locator, value: string): Promise<void> {
  await locator.fill(value);
  await locator.press('Enter');
}

/** 清掉当前提示条，避免上一步的 toast 干扰下一步的断言。 */
async function dismissToasts(page: Page): Promise<void> {
  const bulk = page.locator('.toast-bulk button');
  if ((await bulk.count()) > 0) {
    await bulk.click().catch(() => undefined);
    return;
  }
  const closers = page.locator('.toast .toast-close');
  const count = await closers.count();
  for (let i = count - 1; i >= 0; i -= 1) {
    await closers.nth(i).click().catch(() => undefined);
  }
}

/** 等待「已保存 <配置名>」成功提示（整份保存与按段保存都带这个前缀）。 */
async function expectSaved(page: Page): Promise<void> {
  await expect(
    page.locator('.toast.toast-success').filter({ hasText: `已保存 ${CONFIG}` }).last(),
  ).toBeVisible();
}

/** 表格里按文本定位一行。 */
function rowWith(scope: Locator, text: string | RegExp): Locator {
  return scope.getByRole('row').filter({ hasText: text });
}

/** 事件与报告页：按小节标题定位 section。 */
function sectionWithHeading(page: Page, panel: Locator, heading: string): Locator {
  return panel
    .locator('section.panel-section.block')
    .filter({ has: page.locator('h3', { hasText: heading }) });
}

/** 打开引用多选下拉并返回展开的面板。 */
async function openRefDropdown(scope: Locator, label: string): Promise<Locator> {
  const trigger = scope.getByRole('button', { name: label, exact: true });
  await trigger.click();
  const group = scope.getByRole('group', { name: label, exact: true });
  await expect(group).toBeVisible();
  return group;
}

/** 收起引用多选下拉（再次点触发器）。 */
async function closeRefDropdown(scope: Locator, label: string): Promise<void> {
  await scope.getByRole('button', { name: label, exact: true }).click();
  await expect(scope.getByRole('group', { name: label, exact: true })).toHaveCount(0);
}

/** 在引用多选面板里勾选一个候选项（排除顶部的「全选」行）。 */
async function checkRefItem(panel: Locator, text: string): Promise<void> {
  await panel
    .locator('.ref-dropdown-list label.ref-dropdown-item')
    .filter({ hasText: text })
    .locator('input[type="checkbox"]')
    .check();
}

/**
 * 用键盘操作原生下拉，产生 isTrusted 的 change 事件。
 * SourceEditor 会忽略脚本派发（selectOption）的非可信事件，所以值定义形态与模板库
 * 这两个下拉必须像用户一样用方向键选。
 */
async function selectUser(
  page: Page,
  select: Locator,
  value: string,
  options: { keepValue?: boolean } = {},
): Promise<void> {
  const values = await select.locator('option').evaluateAll(
    (items) => items.map((item) => (item as HTMLOptionElement).value),
  );
  const targetIndex = values.indexOf(value);
  expect(targetIndex, `下拉里应有 value=${value}`).toBeGreaterThanOrEqual(0);
  await select.scrollIntoViewIfNeeded();
  await select.focus();
  const currentValue = await select.inputValue();
  const currentIndex = values.indexOf(currentValue);
  const delta = targetIndex - currentIndex;
  const key = delta > 0 ? 'ArrowDown' : 'ArrowUp';
  for (let i = 0; i < Math.abs(delta); i += 1) {
    await page.keyboard.press(key);
  }
  if (options.keepValue !== false) {
    await expect(select).toHaveValue(value);
  }
}

/**
 * 安装可控的保存位置选择器替身：把导出写到 window.__savedFiles，便于断言内容与文件名。
 * Chromium 原生 showSaveFilePicker 会弹系统框，无头环境无法驱动，所以替换为可观测实现。
 */
async function installFakeSavePicker(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __savedFiles?: Array<{ name: string; text: string }>;
      __savePickerMode?: 'save' | 'cancel';
      showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<unknown>;
    };
    w.__savedFiles = [];
    w.__savePickerMode = 'save';
    w.showSaveFilePicker = async (options) => {
      if (w.__savePickerMode === 'cancel') {
        const error = new Error('用户取消');
        error.name = 'AbortError';
        throw error;
      }
      const name = options?.suggestedName ?? 'export.txt';
      return {
        name,
        createWritable: async () => ({
          write: async (data: Blob | string) => {
            const text = typeof data === 'string' ? data : await data.text();
            w.__savedFiles?.push({ name, text });
          },
          close: async () => undefined,
        }),
      };
    };
  });
}

async function savedFiles(page: Page): Promise<Array<{ name: string; text: string }>> {
  return page.evaluate(() => {
    const w = window as unknown as { __savedFiles?: Array<{ name: string; text: string }> };
    return w.__savedFiles ?? [];
  });
}

async function setSavePickerMode(page: Page, mode: 'save' | 'cancel'): Promise<void> {
  await page.evaluate((next) => {
    (window as unknown as { __savePickerMode?: string }).__savePickerMode = next;
  }, mode);
}

/** 把字符串转成 Playwright 文件选择器需要的 Buffer（不引入 @types/node）。 */
function nodeBuffer(text: string): Uint8Array {
  const BufferCtor = (globalThis as unknown as {
    Buffer: { from(input: string, encoding: string): Uint8Array };
  }).Buffer;
  return BufferCtor.from(text, 'utf8');
}

/** 读取配置原文并按需解析，供断言使用。 */
async function readConfigText(request: APIRequestContext): Promise<string> {
  const snap = await getConfig(request);
  expect(snap, `配置 ${CONFIG} 应可读取`).not.toBeNull();
  return snap?.text ?? '';
}

/** 删除本套用例专用的测试主机（用例失败中途也会被 afterEach 兜底清掉）。 */
async function deleteTestHosts(request: APIRequestContext): Promise<void> {
  const resp = await request.get('/api/v2/hosts');
  if (!resp.ok()) {
    return;
  }
  const body = await resp.json() as { hosts?: Array<{ id: string; name?: string }> };
  for (const host of body.hosts ?? []) {
    if (host.name === 'btn-devcfg-host') {
      await request.delete(`/api/v2/hosts/${encodeURIComponent(host.id)}`);
    }
  }
}

/* ─────────────────────────── 种子与清理 ─────────────────────────── */

test.describe('设备配置区按钮全覆盖', () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeAll(async ({ request }) => {
    /* 1. 按 etch 模板建配置；已存在（409）或名字非法（400）时下面统一读回再改写 */
    const created = await request.post('/api/v1/configs', {
      data: { name: CONFIG, template: 'etch' },
    });
    expect([201, 400, 409], `创建种子配置返回 ${created.status()}`).toContain(created.status());

    /* 2. 固定会话标识、端口与设备名，得到可复现的基线原文 */
    const snap = await getConfig(request);
    expect(snap, '种子配置应能读回').not.toBeNull();
    const parsed = JSON.parse(snap?.text ?? '{}') as {
      session: Record<string, unknown>;
      equipment: Record<string, unknown>;
    };
    parsed.session.id = SEED_SESSION_ID;
    parsed.session.port = SEED_PORT;
    parsed.equipment.name = SEED_EQ_NAME;
    const baseline = JSON.stringify(parsed, null, 2);
    await putConfigText(request, baseline);
    const fresh = await getConfig(request);
    expect(fresh?.text, '种子配置写入后应与基线逐字一致').toBe(baseline);
    originalText = fresh?.text ?? baseline;

    /* 3. 启动会话（已在跑就跳过），记住会话 id */
    await syncSession(request);
    expect(sessionId, '种子会话应已启动').not.toBe('');
    expect((await findOwnSession(request))?.state, '种子会话端口应处于监听状态').toBe('OPEN');

    /* 4. 确认配置列表已包含本设备（配置列表轮询异步） */
    const list = await (await request.get('/api/v1/configs')).json() as { configs?: Array<{ name: string }> };
    expect((list.configs ?? []).some((item) => item.name === CONFIG)).toBe(true);
  });

  test.afterEach(async ({ request }) => {
    /* 每个用例后删掉测试主机、把配置原文与运行会话恢复到基线，避免用例顺序依赖 */
    await deleteTestHosts(request);
    await putConfigText(request, originalText);
    await syncSession(request);
  });

  test.afterAll(async ({ request }) => {
    /* 清理自己种下的配置与主机（删除配置会一并停掉会话） */
    await deleteTestHosts(request);
    await request.delete(`/api/v1/configs/${CONFIG}`);
  });

  /* ───────────────────────── 概览与设备头 ───────────────────────── */

  test('概览：页签齐全、概览无动作按钮、设备头按钮状态正确', async ({ page }) => {
    const panel = await openConfigPage(page, 'overview');

    /* 身份信息来自配置与目录，重启后仍是同一个种子设备 */
    await expect(panel.getByText(CONFIG, { exact: true })).toBeVisible();
    await expect(panel.getByText(SEED_EQ_NAME, { exact: true })).toBeVisible();
    await expect(panel.getByRole('heading', { name: /^连接/ })).toBeVisible();
    await expect(panel.getByRole('heading', { name: /^结构/ })).toBeVisible();
    await expect(panel.getByRole('heading', { name: /^周期/ })).toBeVisible();
    await expect(panel.getByRole('heading', { name: /^最近活动/ })).toBeVisible();

    /* 配置区 11 个子页签都在 */
    await expect(page.locator('.subtabs').getByRole('tab')).toHaveCount(11);

    /* 概览页只展示摘录与身份信息，不应出现可点击的动作按钮 */
    await expect(panel.getByRole('button')).toHaveCount(0);

    /* 设备头：会话已启动但无主机连接（启动态）→ 只有「停止设备」 */
    const actions = headerActions(page);
    await expect(actions.getByRole('button', { name: '停止设备', exact: true })).toBeEnabled();
    await expect(actions.getByRole('button', { name: '启动设备', exact: true })).toHaveCount(0);
    await expect(actions.getByRole('button', { name: '上线', exact: true })).toHaveCount(0);
    await expect(actions.getByRole('button', { name: '下线', exact: true })).toHaveCount(0);

    /* 两段式切换：当前选中配置区 */
    await expect(page.locator('.zone-switch').getByRole('tab', { name: /配置区/ }))
      .toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.zone-switch').getByRole('tab', { name: /运行区/ }))
      .toHaveAttribute('aria-selected', 'false');
  });

  test('设备头：停止设备确认框（取消不改状态 / 确认停止 / 再启动）', async ({ page, request }) => {
    await openConfigPage(page, 'overview');
    const actions = headerActions(page);
    const stop = actions.getByRole('button', { name: '停止设备', exact: true });

    /* 取消：弹窗关闭，会话仍 OPEN */
    await stop.click();
    const dialog = page.getByRole('dialog', { name: '停止这台设备？' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('端口监听会停掉');
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect(stop).toBeVisible();
    expect((await findOwnSession(request))?.state, '取消停止后会话应保持 OPEN').toBe('OPEN');

    /* 确认：按钮换成「启动设备」，服务端会话不再监听 */
    await dismissToasts(page);
    await stop.click();
    const confirm = page.getByRole('dialog', { name: '停止这台设备？' });
    await clickDialogButton(confirm, '停止设备');
    await expect(page.locator('.toast.toast-success').filter({ hasText: /停止设备 .*成功/ })).toBeVisible();
    const start = actions.getByRole('button', { name: '启动设备', exact: true });
    await expect(start).toBeVisible();
    await expect(actions.getByRole('button', { name: '停止设备', exact: true })).toHaveCount(0);
    await expect.poll(async () => (await findOwnSession(request))?.state ?? 'missing').not.toBe('OPEN');

    /* 再启动：回到「停止设备」，会话重新 OPEN */
    await dismissToasts(page);
    await start.click();
    await expect(page.locator('.toast.toast-success').filter({ hasText: /启动设备 .*成功/ })).toBeVisible();
    await expect(actions.getByRole('button', { name: '停止设备', exact: true })).toBeVisible();
    await expect.poll(async () => (await findOwnSession(request))?.state ?? 'missing').toBe('OPEN');
    await expect(page.locator('.toast.toast-error')).toHaveCount(0);
  });

  test('设备头：主机连接后上线（按钮可用）与下线确认框', async ({ page, request }) => {
    /* 用本机主机模拟器连上 5631，让设备进入「离线」（COMMUNICATING）态 */
    const created = await request.post('/api/v2/hosts', {
      data: { name: 'btn-devcfg-host', host: '127.0.0.1', port: SEED_PORT, deviceId: 1, connect: false },
    });
    expect(created.status(), '创建测试主机应成功').toBe(201);
    const hostId = ((await created.json()) as { hostId?: string }).hostId ?? '';
    expect(hostId, '应返回主机 id').not.toBe('');
    const connected = await request.post(`/api/v2/hosts/${encodeURIComponent(hostId)}/connect`);
    expect(connected.status(), '主机连到设备端口应成功').toBe(200);
    await expect.poll(async () => (await findOwnSession(request))?.controlState ?? '').toBe('COMMUNICATING');

    await openConfigPage(page, 'overview');
    const actions = headerActions(page);
    const onlineBtn = actions.getByRole('button', { name: '上线', exact: true });
    await expect(onlineBtn).toBeVisible({ timeout: 15_000 });
    await expect(onlineBtn).toBeEnabled();
    await dismissToasts(page);
    await onlineBtn.click();
    await expect(page.locator('.toast.toast-success').filter({ hasText: /已上线/ })).toBeVisible();
    await expect.poll(async () => (await findOwnSession(request))?.controlState ?? '').toBe('ONLINE');

    /* 上线后出现「下线」：取消不清状态，确认后回到离线 */
    const offlineBtn = actions.getByRole('button', { name: '下线', exact: true });
    await expect(offlineBtn).toBeVisible();
    await offlineBtn.click();
    const dialog = page.getByRole('dialog', { name: '让这台设备下线？' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('等价主机发 S1F15');
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await findOwnSession(request))?.controlState ?? '').toBe('ONLINE');

    await dismissToasts(page);
    await offlineBtn.click();
    const confirm = page.getByRole('dialog', { name: '让这台设备下线？' });
    await clickDialogButton(confirm, '下线');
    await expect(page.locator('.toast.toast-success').filter({ hasText: /已下线/ })).toBeVisible();
    await expect.poll(async () => (await findOwnSession(request))?.controlState ?? '').toBe('OFFLINE');
    /* 下线后链路仍在（hasPeer=true）：状态停在「离线」，页头保留「上线」入口，只是「下线」收起 */
    await expect(actions.getByRole('button', { name: '上线', exact: true })).toBeVisible();
    await expect(actions.getByRole('button', { name: '下线', exact: true })).toHaveCount(0);
    await expect(actions.getByRole('button', { name: '停止设备', exact: true })).toBeVisible();

    /* 收尾：删除测试主机（afterEach 还会再兜底清一次） */
    await request.delete(`/api/v2/hosts/${encodeURIComponent(hostId)}`);
  });

  /* ───────────────────────── 连接配置 ───────────────────────── */

  test('连接配置：字段齐全，切换协议显示/隐藏 SECS-I 参数与监听文案', async ({ page }) => {
    const panel = await openConfigPage(page, 'connection');

    /* HSMS 主字段 */
    await expect(panel.getByRole('combobox', { name: '协议', exact: true })).toHaveValue('hsms-ss');
    await expect(panel.getByRole('textbox', { name: '会话 ID', exact: true })).toHaveValue(SEED_SESSION_ID);
    await expect(panel.getByRole('spinbutton', { name: 'HSMS 端口', exact: true })).toHaveValue(String(SEED_PORT));
    await expect(panel.getByRole('textbox', { name: '绑定地址', exact: true })).toHaveValue('127.0.0.1');
    await expect(panel.getByRole('spinbutton', { name: '随机种子', exact: true })).toBeVisible();

    /* 被动监听复选框：文案随勾选切换（从复选框往上找包住它的 label） */
    const passiveBox = panel.getByRole('checkbox', { name: '被动监听', exact: true });
    const passiveLabel = passiveBox.locator('xpath=ancestor::label[1]');
    await expect(passiveBox).toBeChecked();
    await expect(passiveLabel).toHaveText('设备监听');
    await passiveBox.uncheck();
    await expect(passiveLabel).toHaveText('设备主动连接');
    await passiveBox.check();
    await expect(passiveLabel).toHaveText('设备监听');

    /* HSMS 超时与 Trace 上限字段 */
    for (const label of ['T3 回复', 'T5 重连', 'T6 多段交互', 'T7 选择', 'T8 字符间', '同时 Trace 条数', '单条 SVID 上限']) {
      await expect(panel.getByRole('spinbutton', { name: label, exact: true })).toBeVisible();
    }

    /* 切到 SECS-I：端口标签换成 SECS-I 端口，超时只剩 T3，出现主从/重试/T1/T2/T4 */
    const protocol = panel.getByRole('combobox', { name: '协议', exact: true });
    await expect(panel.getByRole('spinbutton', { name: 'HSMS 端口', exact: true })).toBeVisible();
    await protocol.selectOption('secs1-tcp');
    await expect(panel.getByRole('heading', { name: /^SECS-I 参数/ })).toBeVisible();
    await expect(panel.getByRole('spinbutton', { name: 'SECS-I 端口', exact: true })).toBeVisible();
    await expect(panel.getByRole('spinbutton', { name: 'HSMS 端口', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('spinbutton', { name: 'T3 回复', exact: true })).toBeVisible();
    await expect(panel.getByRole('spinbutton', { name: 'T5 重连', exact: true })).toHaveCount(0);
    const masterBox = panel.getByRole('checkbox', { name: '主从模式', exact: true });
    const masterLabel = masterBox.locator('xpath=ancestor::label[1]');
    await expect(masterBox).toBeChecked();
    await expect(masterLabel).toHaveText('主站（默认）');
    await masterBox.uncheck();
    await expect(masterLabel).toHaveText('从站');
    await masterBox.check();
    await expect(masterLabel).toHaveText('主站（默认）');
    for (const label of ['重试次数', 'T1 字符间', 'T2 协议超时', 'T4 分块间']) {
      await expect(panel.getByRole('spinbutton', { name: label, exact: true })).toBeVisible();
    }

    /* 切回 HSMS-SS：SECS-I 参数收起，seeded 端口值未丢 */
    await protocol.selectOption('hsms-ss');
    await expect(panel.getByRole('heading', { name: /^HSMS 超时/ })).toBeVisible();
    await expect(panel.getByRole('spinbutton', { name: 'SECS-I 端口', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('spinbutton', { name: 'HSMS 端口', exact: true })).toHaveValue(String(SEED_PORT));
    await expect(panel.getByRole('spinbutton', { name: 'T1 字符间', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('spinbutton', { name: 'T5 重连', exact: true })).toBeVisible();
  });

  test('连接配置：保存时确认框取消不落盘，确认后保存并重启会话', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'connection');
    const seedInput = panel.getByRole('spinbutton', { name: '随机种子', exact: true });
    const before = await readConfigText(request);
    const originalSeed = (JSON.parse(before) as { session: { seed?: number } }).session.seed;

    /* 改一个只影响运行期的字段，让草稿变脏 */
    await enter(seedInput, '20261216');
    await expect(page.locator('.subtabs').getByRole('tab', { name: /连接配置/ }).locator('.subtab-dot'))
      .toBeVisible();

    /* 保存：会话在运行，先弹确认；取消 → 不落盘、草稿仍脏 */
    await panel.locator('.cfg-footer').getByRole('button', { name: '保存', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '保存连接参数并重启会话？' });
    await expect(dialog).toBeVisible();
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    expect((JSON.parse(await readConfigText(request)) as { session: { seed?: number } }).session.seed)
      .toBe(originalSeed);
    await expect(page.locator('.subtabs').getByRole('tab', { name: /连接配置/ }).locator('.subtab-dot'))
      .toBeVisible();

    /* 再次保存并确认：落盘 + 成功提示 + 会话恢复监听 */
    await dismissToasts(page);
    await panel.locator('.cfg-footer').getByRole('button', { name: '保存', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: '保存连接参数并重启会话？' });
    await expect(confirm).toBeVisible();
    await clickDialogButton(confirm, '保存并重启会话');
    await expectSaved(page);
    await expect.poll(async () => {
      const text = await readConfigText(request);
      return (JSON.parse(text) as { session: { seed?: number } }).session.seed;
    }).toBe(20261216);
    await expect.poll(async () => (await findOwnSession(request))?.state ?? 'missing').toBe('OPEN');
    await expect(confirm).toHaveCount(0);
  });

  /* ───────────────────────── 结构配置 ───────────────────────── */

  test('结构配置：新增单元（取消/确定/重复 unitId）、保存后重载仍在、删除单元', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'structure');
    const unitCards = panel.locator('.template-card').filter({ has: page.locator('button', { hasText: '删除单元' }) });
    await expect(unitCards).toHaveCount(1);

    /* 打开新增单元弹窗，取消不产生变化 */
    await panel.getByRole('button', { name: /新增单元/ }).click();
    const dialog = page.getByRole('dialog', { name: '新增单元' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('spinbutton', { name: 'unitId' })).toHaveValue('2');
    await expect(dialog.getByRole('textbox', { name: '单元名' })).toHaveValue('CH2');
    const autoUnitId = dialog.getByRole('checkbox', { name: /自动带 UNIT_ID/ });
    /* 只有第一个单元默认开启，第二个单元默认不自动带 UNIT_ID */
    await expect(autoUnitId).not.toBeChecked();
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect(unitCards).toHaveCount(1);

    /* 重复 unitId 校验：改成 1 后提示且确定不可点 */
    await panel.getByRole('button', { name: /新增单元/ }).click();
    const dupDialog = page.getByRole('dialog', { name: '新增单元' });
    await enter(dupDialog.getByRole('spinbutton', { name: 'unitId' }), '1');
    await expect(dupDialog).toContainText('unitId 1 已被其他单元使用');
    await expect(dupDialog.locator('.modal-foot').getByRole('button', { name: '确定', exact: true }))
      .toBeDisabled();

    /* 改成合法值，来回切换一次「报告自动带 UNIT_ID」（新单元默认没有 UNIT_ID 槽位，最终保持关闭） */
    await enter(dupDialog.getByRole('spinbutton', { name: 'unitId' }), '2');
    await enter(dupDialog.getByRole('textbox', { name: '单元名' }), 'BTN_UNIT');
    const dupAutoUnitId = dupDialog.getByRole('checkbox', { name: /自动带 UNIT_ID/ });
    await dupAutoUnitId.check();
    await expect(dupAutoUnitId).toBeChecked();
    await dupAutoUnitId.uncheck();
    await expect(dupAutoUnitId).not.toBeChecked();
    await expect(dupDialog.locator('.modal-foot').getByRole('button', { name: '确定', exact: true }))
      .toBeEnabled();
    await dismissToasts(page);
    await clickDialogButton(dupDialog, '确定');
    await expectSaved(page);
    await expect(dupDialog).toHaveCount(0);
    await expect(unitCards).toHaveCount(2);
    await expect(panel.locator('.inline-note')).toContainText('结构改动在设备重启后生效');

    /* 服务端已落盘，刷新页面（重新读配置）后新单元仍在 */
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { units: Array<{ unitId: number; name: string; injectUnitId?: boolean }> };
      };
      const added = parsed.equipment.units.find((unit) => unit.unitId === 2);
      return added === undefined ? '' : `${added.name}:${String(added.injectUnitId)}`;
    }).toBe('BTN_UNIT:false');
    await page.reload();
    await waitPanelReady(page, panel, 'structure');
    await expect(unitCards).toHaveCount(2);
    const addedCard = unitCards.last();
    await expect(addedCard.locator('label.field-cell').filter({ hasText: '单元名' }).locator('input'))
      .toHaveValue('BTN_UNIT');
    await expect(addedCard.locator('label.field-cell').filter({ hasText: 'unitId' }).locator('input'))
      .toHaveValue('2');

    /* 删除单元：该按钮直接删除并保存（没有确认框，与其它删除操作不一致），行随即消失 */
    await dismissToasts(page);
    await addedCard.getByRole('button', { name: '删除单元' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectSaved(page);
    await expect(unitCards).toHaveCount(1);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { units: Array<{ unitId: number }> };
      };
      return parsed.equipment.units.length;
    }).toBe(1);
  });

  test('结构配置：事件发送字段保存与 Ctrl+S 快捷键', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'structure');
    const throttleCard = panel.locator('.template-card').filter({ hasText: '每秒事件上限' });
    const perSecond = throttleCard.getByRole('spinbutton', { name: '每秒事件上限', exact: true });
    const wbit = throttleCard.locator('label.check-inline').filter({ hasText: 'S6F11 带 W 位' }).locator('input[type="checkbox"]');
    const originalWbit = await wbit.isChecked();

    /* 第一步：改上限并点底部「保存」按钮 */
    const originalLimit = Number(await perSecond.inputValue());
    await enter(perSecond, '25');
    await expect(page.locator('.subtabs').getByRole('tab', { name: /结构配置/ }).locator('.subtab-dot'))
      .toBeVisible();
    await dismissToasts(page);
    await panel.locator('.cfg-footer').getByRole('button', { name: '保存', exact: true }).click();
    await expectSaved(page);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        events?: { maxPerSec?: number; s6f11Wbit?: boolean };
      };
      return parsed.events?.maxPerSec ?? -1;
    }).toBe(25);

    /* 第二步：切换 S6F11 的 W 位并用 Ctrl+S 快捷键保存 */
    await wbit.click();
    await expect(wbit).toBeChecked({ checked: !originalWbit });
    await dismissToasts(page);
    await page.keyboard.press('Control+s');
    await expectSaved(page);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as { events?: { s6f11Wbit?: boolean } };
      return parsed.events?.s6f11Wbit;
    }).toBe(!originalWbit);
    await expect(page.locator('.subtabs').getByRole('tab', { name: /结构配置/ }).locator('.subtab-dot'))
      .toHaveCount(0);

    /* 兜底还原上限字段，避免影响本用例后续断言（afterEach 还会整份还原） */
    await enter(perSecond, String(originalLimit));
    await wbit.click();
    void originalWbit;
  });

  /* ───────────────────────── 设备常量 ───────────────────────── */

  test('设备常量：表头排序、新建（取消/查重/预览）、编辑改名、行预览、删除确认', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'constants');
    await expect(panel.getByText('TEMP_LIMIT', { exact: true })).toBeVisible();
    await expect(panel.getByText('PUMP_RPM', { exact: true })).toBeVisible();

    /* 表头排序按钮的无障碍名是列名本身，title 才是「按「名称」排序」 */
    const nameSort = panel.locator('button.th-sort[title="按「名称」排序"]');
    const nameHeader = nameSort.locator('xpath=ancestor::th');
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
    await nameSort.click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(panel.locator('tbody tr').first()).toContainText('PUMP_RPM');
    await nameSort.click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(panel.locator('tbody tr').first()).toContainText('TEMP_LIMIT');
    await nameSort.click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');

    /* 新建弹窗：字段齐全；初始没有值定义所以没有「预览曲线」 */
    await panel.getByRole('button', { name: /新建常量/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建设备常量' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('spinbutton', { name: 'ECID', exact: true })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: '类型', exact: true })).toHaveValue('F4');
    await expect(dialog.getByRole('spinbutton', { name: '初始值', exact: true })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: '单位', exact: true })).toBeVisible();
    const mode = dialog.getByLabel('值定义形态');
    await expect(mode).toHaveValue('');
    await expect(dialog.getByRole('button', { name: '预览曲线', exact: true })).toHaveCount(0);
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'ECV_3', exact: true })).toHaveCount(0);

    /* 新建：重复 ECID 501 被拦；改成 900 后可提交；带常量值定义并预览曲线 */
    await panel.getByRole('button', { name: /新建常量/ }).click();
    const create = page.getByRole('dialog', { name: '新建设备常量' });
    await enter(create.getByRole('spinbutton', { name: 'ECID', exact: true }), '501');
    await expect(create.locator('.problems')).toContainText('ECID 501 已被其他常量使用');
    await expect(create.locator('.modal-foot').getByRole('button', { name: '确定', exact: true })).toBeDisabled();
    await enter(create.getByRole('spinbutton', { name: 'ECID', exact: true }), '900');
    await enter(create.getByRole('textbox', { name: '名称', exact: true }), 'BTN_CONST');
    await enter(create.getByRole('spinbutton', { name: '初始值', exact: true }), '42');
    await enter(create.getByRole('textbox', { name: '单位', exact: true }), 'cnt');
    await selectUser(page, create.getByLabel('值定义形态'), 'const');
    await enter(create.getByRole('spinbutton', { name: '值', exact: true }), '12.5');
    await create.getByRole('button', { name: '预览曲线', exact: true }).click();
    const createPreview = page.getByRole('dialog', { name: '预览 · BTN_CONST' });
    await expect(createPreview).toBeVisible();
    await expect(createPreview.locator('svg.param-curve-chart')).toBeVisible();
    await createPreview.getByRole('button', { name: '⟳ 重新模拟', exact: true }).click();
    await createPreview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(createPreview).toHaveCount(0);
    await expect(create).toBeVisible();
    await dismissToasts(page);
    await clickDialogButton(create, '确定');
    await expectSaved(page);
    await expect(create).toHaveCount(0);
    await expect(rowWith(panel, 'BTN_CONST')).toBeVisible();
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { constants: Array<{ id: number; name: string; value: number; unit?: string; source?: { mode?: string; value?: number } }> };
      };
      const hit = parsed.equipment.constants.find((item) => item.id === 900);
      return hit === undefined ? '' : `${hit.name}/${hit.value}/${hit.unit}/${hit.source?.mode}/${hit.source?.value}`;
    }).toBe('BTN_CONST/42/cnt/const/12.5');

    /* 行预览：只有配了值定义的常量才打开曲线预览 */
    const createdRow = rowWith(panel, 'BTN_CONST');
    await createdRow.getByRole('button', { name: '预览', exact: true }).click();
    const rowPreview = page.getByRole('dialog', { name: '预览 · 900 · BTN_CONST' });
    await expect(rowPreview).toBeVisible();
    await expect(rowPreview.locator('svg.param-curve-chart')).toBeVisible();
    await rowPreview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(rowPreview).toHaveCount(0);

    /* 编辑改名 */
    await createdRow.getByRole('button', { name: '编辑', exact: true }).click();
    const editDialog = page.getByRole('dialog', { name: '编辑设备常量 · BTN_CONST' });
    await expect(editDialog).toBeVisible();
    await enter(editDialog.getByRole('textbox', { name: '名称', exact: true }), 'BTN_CONST2');
    await dismissToasts(page);
    await clickDialogButton(editDialog, '确定');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_CONST2', exact: true })).toBeVisible();
    await expect(panel.getByRole('cell', { name: 'BTN_CONST', exact: true })).toHaveCount(0);

    /* 删除：先取消保留，再确认删掉 */
    const renamedRow = rowWith(panel, 'BTN_CONST2');
    await renamedRow.getByRole('button', { name: '删除', exact: true }).click();
    const confirmDialog = page.getByRole('dialog', { name: '删除设备常量' });
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText('BTN_CONST2');
    await clickDialogButton(confirmDialog, '取消');
    await expect(confirmDialog).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_CONST2', exact: true })).toBeVisible();

    await dismissToasts(page);
    await renamedRow.getByRole('button', { name: '删除', exact: true }).click();
    const confirmAgain = page.getByRole('dialog', { name: '删除设备常量' });
    await clickDialogButton(confirmAgain, '删除');
    await expectSaved(page);
    await expect(confirmAgain).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_CONST2', exact: true })).toHaveCount(0);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as { equipment: { constants: unknown[] } };
      return parsed.equipment.constants.length;
    }).toBe(2);
  });

  test('设备常量：无值定义的常量预览按钮禁用', async ({ page }) => {
    const panel = await openConfigPage(page, 'constants');
    const row = rowWith(panel, 'TEMP_LIMIT');
    const preview = row.getByRole('button', { name: '预览', exact: true });
    await expect(preview).toBeDisabled();
    await expect(preview).toHaveAttribute('title', '只有初始值，不随时间变化');
    await expect(rowWith(panel, 'PUMP_RPM').getByRole('button', { name: '预览', exact: true })).toBeEnabled();
  });

  /* ───────────────────────── 晶圆属性 ───────────────────────── */

  test('晶圆属性：新建（取消/校验/文本属性无预览）、编辑、数值属性预览、删除', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'context');
    await expect(panel.getByRole('cell', { name: 'LOTID', exact: true })).toBeVisible();
    await expect(panel.getByRole('cell', { name: 'BATCHID', exact: true })).toBeVisible();

    /* 新建弹窗：默认文本属性，形态下拉里没有表达式，也没有曲线预览与模板库 */
    await panel.getByRole('button', { name: /新建属性/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建晶圆属性' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toHaveValue('VAR_6');
    await expect(dialog.getByRole('combobox', { name: '类型', exact: true })).toHaveValue('ASCII');
    const mode = dialog.getByLabel('值定义形态');
    await expect(mode).toHaveValue('cycle');
    await expect(mode.locator('option')).toHaveCount(4);
    await expect(mode.locator('option', { hasText: '表达式' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '预览曲线', exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel('从参数模板库填入')).toHaveCount(0);

    /* 非法名称被拦下；改回合法名称后取消不落盘 */
    await enter(dialog.getByRole('textbox', { name: '名称', exact: true }), '1bad');
    await expect(dialog.locator('.problems')).toContainText('名称只能用字母、数字、下划线，且不能以数字开头');
    await expect(dialog.locator('.modal-foot').getByRole('button', { name: '确定', exact: true })).toBeDisabled();
    await enter(dialog.getByRole('textbox', { name: '名称', exact: true }), 'BTN_ATTR');
    await expect(dialog.locator('.modal-foot').getByRole('button', { name: '确定', exact: true })).toBeEnabled();
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_ATTR', exact: true })).toHaveCount(0);

    /* 新建文本属性：常量值定义；确定后立即保存 */
    await panel.getByRole('button', { name: /新建属性/ }).click();
    const create = page.getByRole('dialog', { name: '新建晶圆属性' });
    await enter(create.getByRole('textbox', { name: '名称', exact: true }), 'BTN_ATTR');
    await selectUser(page, create.getByLabel('值定义形态'), 'const');
    await expect(create.getByLabel('值定义形态')).toHaveValue('const');
    await enter(create.getByRole('textbox', { name: '值', exact: true }), 'BTN-VAL');
    await dismissToasts(page);
    await clickDialogButton(create, '确定');
    await expectSaved(page);
    await expect(create).toHaveCount(0);
    const textRow = rowWith(panel, 'BTN_ATTR');
    await expect(textRow).toBeVisible();
    await expect(textRow).toContainText('ctx.BTN_ATTR');
    const textPreview = textRow.getByRole('button', { name: '预览', exact: true });
    await expect(textPreview).toBeDisabled();
    await expect(textPreview).toHaveAttribute('title', '文本属性没有曲线可看');

    /* 编辑改名 */
    await textRow.getByRole('button', { name: '编辑', exact: true }).click();
    const editDialog = page.getByRole('dialog', { name: '编辑晶圆属性 · BTN_ATTR' });
    await expect(editDialog).toBeVisible();
    await enter(editDialog.getByRole('textbox', { name: '名称', exact: true }), 'BTN_ATTR2');
    await dismissToasts(page);
    await clickDialogButton(editDialog, '确定');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_ATTR2', exact: true })).toBeVisible();
    await expect(panel.getByRole('cell', { name: 'BTN_ATTR', exact: true })).toHaveCount(0);

    /* 新建数值属性：切类型会重置为数值型按片变化，出现预览曲线 */
    await panel.getByRole('button', { name: /新建属性/ }).click();
    const numDialog = page.getByRole('dialog', { name: '新建晶圆属性' });
    await enter(numDialog.getByRole('textbox', { name: '名称', exact: true }), 'BTN_NUM');
    await numDialog.getByRole('combobox', { name: '类型', exact: true }).selectOption('U4');
    await expect(numDialog.getByLabel('值定义形态')).toHaveValue('cycle');
    await expect(numDialog.getByRole('spinbutton', { name: '起始值', exact: true })).toBeVisible();
    await expect(numDialog.getByRole('spinbutton', { name: '步长', exact: true })).toBeVisible();
    await numDialog.getByRole('button', { name: '预览曲线', exact: true }).click();
    const modalPreview = page.getByRole('dialog', { name: '预览 · ctx.BTN_NUM' });
    await expect(modalPreview).toBeVisible();
    await expect(modalPreview.locator('svg.param-curve-chart')).toBeVisible();
    await modalPreview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(modalPreview).toHaveCount(0);
    await dismissToasts(page);
    await clickDialogButton(numDialog, '确定');
    await expectSaved(page);
    await expect(numDialog).toHaveCount(0);

    /* 行预览：数值属性可看曲线 */
    const numRow = rowWith(panel, 'BTN_NUM');
    await expect(numRow).toBeVisible();
    const numPreview = numRow.getByRole('button', { name: '预览', exact: true });
    await expect(numPreview).toBeEnabled();
    await numPreview.click();
    const rowPreview = page.getByRole('dialog', { name: '预览 · ctx.BTN_NUM' });
    await expect(rowPreview).toBeVisible();
    await expect(rowPreview.locator('svg.param-curve-chart')).toBeVisible();
    await rowPreview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(rowPreview).toHaveCount(0);

    /* 删除数值属性与文本属性：取消保留、确认移除 */
    await numRow.getByRole('button', { name: '删除', exact: true }).click();
    const delNum = page.getByRole('dialog', { name: '删除晶圆属性' });
    await expect(delNum).toContainText('BTN_NUM');
    await clickDialogButton(delNum, '取消');
    await expect(delNum).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_NUM', exact: true })).toBeVisible();
    await dismissToasts(page);
    await numRow.getByRole('button', { name: '删除', exact: true }).click();
    await clickDialogButton(page.getByRole('dialog', { name: '删除晶圆属性' }), '删除');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_NUM', exact: true })).toHaveCount(0);

    const attrRow = rowWith(panel, 'BTN_ATTR2');
    await dismissToasts(page);
    await attrRow.getByRole('button', { name: '删除', exact: true }).click();
    const delAttr = page.getByRole('dialog', { name: '删除晶圆属性' });
    await expect(delAttr).toContainText('BTN_ATTR2');
    await clickDialogButton(delAttr, '删除');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_ATTR2', exact: true })).toHaveCount(0);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as { context?: unknown[] };
      return parsed.context?.length ?? -1;
    }).toBe(5);
  });

  /* ───────────────────────── 变量配置 ───────────────────────── */

  test('变量配置：新建单元变量（查重/形态切换/曲线预览/私有曲线增删）、编辑填模板库、行预览、删除', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'svids');
    await expect(panel.getByRole('cell', { name: 'TEMP_PV', exact: true })).toBeVisible();

    /* 新建弹窗：字段齐全、默认所属第一个单元、offset 顺延到 26；重复 offset 被拦 */
    await panel.getByRole('button', { name: /新建变量/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建变量' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: '所属', exact: true })).toHaveValue('0');
    /* offset 由本单元现有最大 offset + 1 得出；模板 etch 的偏移不是连续的，不写死具体数字 */
    const offsetInput = dialog.getByRole('spinbutton', { name: 'offset', exact: true });
    const defaultOffset = Number(await offsetInput.inputValue());
    expect(defaultOffset, '新建偏移应为当前最大偏移之后的空位').toBeGreaterThan(25);
    const expectedAbsId = 1000 + defaultOffset;
    await expect(dialog.getByRole('textbox', { name: '槽位名', exact: true })).toHaveValue('SLOT_26');
    await expect(dialog.getByRole('combobox', { name: '类型', exact: true })).toHaveValue('F4');
    await expect(dialog.getByRole('textbox', { name: '单位', exact: true })).toBeVisible();
    await expect(dialog.getByRole('spinbutton', { name: '小数位', exact: true })).toBeVisible();
    await expect(dialog.getByRole('spinbutton', { name: 'min', exact: true })).toBeVisible();
    await expect(dialog.getByRole('spinbutton', { name: 'max', exact: true })).toBeVisible();
    await expect(dialog.getByLabel('从参数模板库填入')).toBeVisible();
    await enter(dialog.getByRole('spinbutton', { name: 'offset', exact: true }), '1');
    await expect(dialog.locator('.problems')).toContainText('offset 1 在本单元里已被使用');
    await expect(dialog.locator('.modal-foot').getByRole('button', { name: '确定', exact: true })).toBeDisabled();
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_VAR', exact: true })).toHaveCount(0);

    /* 新建：填槽位名，依次体验曲线（预览）、表达式（+ 曲线 / 删除）、常量 */
    await panel.getByRole('button', { name: /新建变量/ }).click();
    const create = page.getByRole('dialog', { name: '新建变量' });
    await enter(create.getByRole('textbox', { name: '槽位名', exact: true }), 'BTN_VAR');
    const mode = create.getByLabel('值定义形态');

    await selectUser(page, mode, 'curve');
    await expect(create.getByRole('combobox', { name: '时钟', exact: true })).toBeVisible();
    await create.getByRole('button', { name: '预览曲线', exact: true }).click();
    const modalPreview = page.getByRole('dialog', { name: '预览 · BTN_VAR' });
    await expect(modalPreview).toBeVisible();
    await expect(modalPreview.locator('svg.param-curve-chart')).toBeVisible();
    await modalPreview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(modalPreview).toHaveCount(0);

    await selectUser(page, mode, 'expr');
    const exprCards = create.locator('.template-subtable .template-card');
    await expect(exprCards).toHaveCount(1);
    await create.getByRole('button', { name: '+ 曲线', exact: true }).click();
    await expect(exprCards).toHaveCount(2);
    await exprCards.last().getByRole('button', { name: '删除', exact: true }).click();
    await expect(exprCards).toHaveCount(1);

    await selectUser(page, mode, 'const');
    await expect(create.getByRole('spinbutton', { name: '值', exact: true })).toBeVisible();
    await enter(create.getByRole('spinbutton', { name: '值', exact: true }), '12.5');
    await dismissToasts(page);
    await clickDialogButton(create, '确定');
    await expectSaved(page);
    await expect(create).toHaveCount(0);

    /* 行出现，绝对 id = 单元起点 1000 + 新 offset；服务端已保存为常量 12.5 */
    const row = rowWith(panel, 'BTN_VAR');
    await expect(row).toBeVisible();
    await expect(row).toContainText(String(expectedAbsId));
    await expect(row).toContainText('单元 CH1');
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { units: Array<{ svids: Array<{ offset?: number; slot?: string; type?: string; source?: { mode?: string; value?: number } }> }> };
      };
      const hit = parsed.equipment.units[0].svids.find((item) => item.slot === 'BTN_VAR');
      return hit === undefined ? '' : `${hit.offset}/${hit.type}/${hit.source?.mode}/${hit.source?.value}`;
    }).toBe(`${defaultOffset}/F4/const/12.5`);

    /* 编辑：所属不可改；形态切到曲线 → 用「从参数模板库填入」填成表达式 → 预览 */
    await row.getByRole('button', { name: '编辑', exact: true }).click();
    const editDialog = page.getByRole('dialog', { name: '编辑变量 · BTN_VAR' });
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByRole('combobox', { name: '所属', exact: true })).toBeDisabled();
    await expect(editDialog.getByRole('textbox', { name: '槽位名', exact: true })).toHaveValue('BTN_VAR');
    const editMode = editDialog.getByLabel('值定义形态');
    await expect(editMode).toHaveValue('const');
    await selectUser(page, editMode, 'curve');
    await expect(editDialog.getByRole('combobox', { name: '时钟', exact: true })).toBeVisible();
    await selectUser(page, editDialog.getByLabel('从参数模板库填入'), 'combo-flow-total', { keepValue: false });
    await expect(editMode).toHaveValue('expr');
    await expect(editDialog.locator('.svid-source-label')).toHaveText(/^表达式 · \d+ 条私有曲线$/);
    await editDialog.getByRole('button', { name: '预览曲线', exact: true }).click();
    const editPreview = page.getByRole('dialog', { name: '预览 · BTN_VAR' });
    await expect(editPreview).toBeVisible();
    await expect(editPreview.locator('svg.param-curve-chart')).toBeVisible();
    await editPreview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(editPreview).toHaveCount(0);
    await dismissToasts(page);
    await clickDialogButton(editDialog, '确定');
    await expectSaved(page);
    await expect(editDialog).toHaveCount(0);
    await expect(row).toContainText('表达式');
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { units: Array<{ svids: Array<{ slot?: string; source?: { mode?: string; vars?: Record<string, unknown> } }> }> };
      };
      const hit = parsed.equipment.units[0].svids.find((item) => item.slot === 'BTN_VAR');
      return hit === undefined ? '' : `${hit.source?.mode}/${Object.keys(hit.source?.vars ?? {}).length}`;
    }).toBe('expr/2');

    /* 行预览：弹窗标题带绝对 id 与名称，显示 SVG 曲线 */
    await row.getByRole('button', { name: '预览', exact: true }).click();
    const rowPreview = page.getByRole('dialog', { name: `预览 · ${expectedAbsId} · BTN_VAR` });
    await expect(rowPreview).toBeVisible();
    await expect(rowPreview.locator('svg.param-curve-chart')).toBeVisible();
    await rowPreview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(rowPreview).toHaveCount(0);

    /* 删除：先取消再确认 */
    await row.getByRole('button', { name: '删除', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: '删除变量' });
    await expect(confirm).toContainText('BTN_VAR');
    await clickDialogButton(confirm, '取消');
    await expect(confirm).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_VAR', exact: true })).toBeVisible();
    await dismissToasts(page);
    await row.getByRole('button', { name: '删除', exact: true }).click();
    await clickDialogButton(page.getByRole('dialog', { name: '删除变量' }), '删除');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_VAR', exact: true })).toHaveCount(0);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { units: Array<{ svids: unknown[] }> };
      };
      return parsed.equipment.units[0].svids.length;
    }).toBe(25);
  });

  test('变量配置：所属切到全局（绝对 id/名称）、编辑、删除', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'svids');

    /* 新建：所属从单元切到全局，字段改为绝对 id / 名称 */
    await panel.getByRole('button', { name: /新建变量/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建变量' });
    await dialog.getByRole('combobox', { name: '所属', exact: true }).selectOption('-1');
    await expect(dialog.getByRole('spinbutton', { name: 'offset', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: '槽位名', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('spinbutton', { name: '绝对 id', exact: true })).toHaveValue('9001');
    const nameInput = dialog.getByRole('textbox', { name: '名称', exact: true });
    await expect(nameInput).toBeVisible();
    await enter(nameInput, 'BTN_GVAR');
    await dismissToasts(page);
    await clickDialogButton(dialog, '确定');
    await expectSaved(page);
    await expect(dialog).toHaveCount(0);

    const row = rowWith(panel, 'BTN_GVAR');
    await expect(row).toBeVisible();
    await expect(row).toContainText('全局');
    await expect(row).toContainText('9001');
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { globalSvids?: Array<{ id?: number; name?: string; type?: string }> };
      };
      const hit = (parsed.equipment.globalSvids ?? []).find((item) => item.name === 'BTN_GVAR');
      return hit === undefined ? '' : `${hit.id}/${hit.type}`;
    }).toBe('9001/F4');

    /* 编辑：所属不可改，改名称和类型 */
    await row.getByRole('button', { name: '编辑', exact: true }).click();
    const editDialog = page.getByRole('dialog', { name: '编辑变量 · BTN_GVAR' });
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByRole('combobox', { name: '所属', exact: true })).toBeDisabled();
    await expect(editDialog.getByRole('spinbutton', { name: '绝对 id', exact: true })).toHaveValue('9001');
    await enter(editDialog.getByRole('textbox', { name: '名称', exact: true }), 'BTN_GVAR2');
    await editDialog.getByRole('combobox', { name: '类型', exact: true }).selectOption('U4');
    await dismissToasts(page);
    await clickDialogButton(editDialog, '确定');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_GVAR2', exact: true })).toBeVisible();
    await expect(panel.getByRole('cell', { name: 'BTN_GVAR', exact: true })).toHaveCount(0);

    /* 删除：确认后行消失，服务端 globalSvids 清空 */
    const renamed = rowWith(panel, 'BTN_GVAR2');
    await renamed.getByRole('button', { name: '删除', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: '删除变量' });
    await expect(confirm).toContainText('BTN_GVAR2');
    await dismissToasts(page);
    await clickDialogButton(confirm, '删除');
    await expectSaved(page);
    await expect(confirm).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_GVAR2', exact: true })).toHaveCount(0);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { globalSvids?: unknown[] };
      };
      return (parsed.equipment.globalSvids ?? []).length;
    }).toBe(0);
  });

  /* ───────────────────────── 事件与报告 ───────────────────────── */

  test('事件与报告：全局 CEID 新建弹窗（字段/引用多选全选清空/取消）', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'events');
    const globalSec = sectionWithHeading(page, panel, '全局 CEID');
    await expect(globalSec.getByRole('button', { name: /新建全局 CEID/ })).toBeVisible();
    await expect(globalSec).toContainText('没有全局 CEID');

    /* 新建：默认 id 1001、名称 GLOBAL_EVENT_1；引用报告下拉支持全选/取消全选/逐项勾选 */
    await globalSec.getByRole('button', { name: /新建全局 CEID/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建全局 CEID' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('spinbutton', { name: '绝对 id', exact: true })).toHaveValue('1001');
    const nameInput = dialog.getByRole('textbox', { name: '名称', exact: true });
    await expect(nameInput).toHaveValue('GLOBAL_EVENT_1');
    await enter(nameInput, 'BTN_GCEID');
    const trigger = dialog.getByRole('button', { name: '引用报告', exact: true });
    await expect(trigger).toContainText('未选择');

    const group = await openRefDropdown(dialog, '引用报告');
    await expect(group.locator('.ref-dropdown-list label.ref-dropdown-item')).toHaveCount(2);
    const all = group.locator('label.ref-dropdown-all input[type="checkbox"]');
    await checkRefItem(group, 'CH1.PROCESS_DATA');
    await expect(trigger).toContainText('CH1.PROCESS_DATA');
    await all.check();
    await expect(group.locator('.ref-dropdown-all')).toContainText('2/2');
    await all.uncheck();
    await expect(trigger).toContainText('未选择');
    await all.check();
    await expect(group.locator('.ref-dropdown-all')).toContainText('2/2');
    await closeRefDropdown(dialog, '引用报告');
    await expect(trigger).toContainText('CH1.PROCESS_DATA、CH1.DETAIL');

    /* 取消：不改动配置、不出现新行（确定落盘见下方「全局 CEID 新建应保存落盘」用例） */
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect(globalSec).toContainText('没有全局 CEID');
    expect(await readConfigText(request)).toBe(originalText);
  });

  test('事件与报告：全局 CEID 新建应保存落盘', async ({ page, request }) => {
    /*
     * 全局 CEID 与单元 CEID 同属「事件与报告」页：ceids 段同时切出 units[].ceids 与
     * equipment.globalCeids，changedSections() 才会判定本页有改动，save() 才会发请求。
     * 新增后磁盘 globalCeids 出现该条并弹成功提示。
     */
    const panel = await openConfigPage(page, 'events');
    const globalSec = sectionWithHeading(page, panel, '全局 CEID');
    await globalSec.getByRole('button', { name: /新建全局 CEID/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建全局 CEID' });
    await enter(dialog.getByRole('textbox', { name: '名称', exact: true }), 'BTN_GCEID');
    const group = await openRefDropdown(dialog, '引用报告');
    await checkRefItem(group, 'CH1.PROCESS_DATA');
    await closeRefDropdown(dialog, '引用报告');
    await dismissToasts(page);
    await clickDialogButton(dialog, '确定');
    /* 确认后落盘并弹成功提示 */
    await expect(page.locator('.toast.toast-success').filter({ hasText: `已保存 ${CONFIG}` }))
      .toBeVisible({ timeout: 2500 });
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { globalCeids?: Array<{ name?: string }> };
      };
      return (parsed.equipment.globalCeids ?? []).some((item) => item.name === 'BTN_GCEID');
    }, { timeout: 2500 }).toBe(true);
  });

  test('事件与报告：全局 CEID 表头排序与编辑应生效', async ({ page, request }) => {
    /*
     * 预置两条全局 CEID 后表头排序正常，编辑改名后磁盘 globalCeids 出现 GCEID_A2。
     */
    await putConfigObject(request, (root) => {
      root.equipment.globalCeids = [
        { id: 1001, name: 'GCEID_A', reports: ['CH1.PROCESS_DATA'] },
        { id: 1002, name: 'GCEID_B', reports: ['CH1.DETAIL'] },
      ];
    });
    const panel = await openConfigPage(page, 'events');
    const globalSec = sectionWithHeading(page, panel, '全局 CEID');
    const sortBtn = globalSec.locator('button.th-sort[title="按「名称」排序"]');
    const sortHeader = sortBtn.locator('xpath=ancestor::th');
    await expect(sortHeader).toHaveAttribute('aria-sort', 'none');
    await sortBtn.click();
    await expect(sortHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(globalSec.locator('tbody tr').first()).toContainText('GCEID_A');
    await sortBtn.click();
    await expect(sortHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(globalSec.locator('tbody tr').first()).toContainText('GCEID_B');
    await sortBtn.click();
    await expect(sortHeader).toHaveAttribute('aria-sort', 'none');

    const rowA = rowWith(globalSec, 'GCEID_A');
    await rowA.getByRole('button', { name: '编辑', exact: true }).click();
    const editDialog = page.getByRole('dialog', { name: '编辑全局 CEID · GCEID_A' });
    await enter(editDialog.getByRole('textbox', { name: '名称', exact: true }), 'GCEID_A2');
    await dismissToasts(page);
    await clickDialogButton(editDialog, '确定');
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { globalCeids?: Array<{ name?: string }> };
      };
      return (parsed.equipment.globalCeids ?? []).some((item) => item.name === 'GCEID_A2');
    }, { timeout: 2500 }).toBe(true);
  });

  test('事件与报告：全局 CEID 删除确认后应移除', async ({ page, request }) => {
    /*
     * 确认删除后磁盘 globalCeids 为空，界面行随之消失。
     */
    await putConfigObject(request, (root) => {
      root.equipment.globalCeids = [
        { id: 1001, name: 'GCEID_DEL', reports: ['CH1.PROCESS_DATA'] },
      ];
    });
    const panel = await openConfigPage(page, 'events');
    const globalSec = sectionWithHeading(page, panel, '全局 CEID');
    const row = rowWith(globalSec, 'GCEID_DEL');
    await row.getByRole('button', { name: '删除', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: '删除全局 CEID' });
    await expect(confirm).toContainText('GCEID_DEL');
    await clickDialogButton(confirm, '删除');
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { globalCeids?: unknown[] };
      };
      return (parsed.equipment.globalCeids ?? []).length;
    }, { timeout: 2500 }).toBe(0);
    await expect(panel.getByRole('cell', { name: 'GCEID_DEL', exact: true })).toHaveCount(0, { timeout: 2000 });
  });

  test('事件与报告：报告/事件新建（三类多选、引用报告多选）、编辑、导出 CSV、删除', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'events');
    const reportSec = sectionWithHeading(page, panel, '报告（RPT）');
    const ceidSec = sectionWithHeading(page, panel, '事件（CEID）');
    await expect(reportSec.getByRole('row').filter({ hasText: 'PROCESS_DATA' })).toBeVisible();

    /* 新建报告：字段齐全，重复 offset 被拦 */
    await reportSec.getByRole('button', { name: /新建报告/ }).click();
    const reportDialog = page.getByRole('dialog', { name: '新建报告' });
    await expect(reportDialog).toBeVisible();
    await expect(reportDialog.getByRole('combobox', { name: '所属单元', exact: true })).toHaveValue('0');
    const offsetInput = reportDialog.getByRole('spinbutton', { name: 'offset', exact: true });
    await expect(offsetInput).toHaveValue('3');
    const reportName = reportDialog.getByRole('textbox', { name: '报告名', exact: true });
    await expect(reportName).toHaveValue('RPT_3');
    await enter(offsetInput, '1');
    await expect(reportDialog.locator('.problems')).toContainText('offset 1 在本单元里已被使用');
    await expect(reportDialog.locator('.modal-foot').getByRole('button', { name: '确定', exact: true })).toBeDisabled();
    await enter(offsetInput, '3');
    await enter(reportName, 'BTN_RPT');

    /* SVID 引用多选：勾选两个变量槽位 */
    const svidGroup = await openRefDropdown(reportDialog, 'SVID');
    await checkRefItem(svidGroup, 'TEMP_PV');
    await checkRefItem(svidGroup, 'PRESS_PV');
    await closeRefDropdown(reportDialog, 'SVID');

    /* 设备常量 / 晶圆属性两个多选：候选来自已定义常量与晶圆属性（明细见下方专门用例）；
       这里打开并收起，确认控件能正常开合。 */
    await openRefDropdown(reportDialog, '设备常量');
    await closeRefDropdown(reportDialog, '设备常量');
    await openRefDropdown(reportDialog, '晶圆属性');
    await closeRefDropdown(reportDialog, '晶圆属性');

    await dismissToasts(page);
    await clickDialogButton(reportDialog, '确定');
    await expectSaved(page);
    await expect(reportDialog).toHaveCount(0);
    const reportRow = rowWith(reportSec, 'BTN_RPT');
    await expect(reportRow).toBeVisible();
    await expect(reportRow).toContainText('TEMP_PV、PRESS_PV');

    /* 编辑报告：所属单元不可改，改名生效 */
    await reportRow.getByRole('button', { name: '编辑', exact: true }).click();
    const reportEdit = page.getByRole('dialog', { name: '编辑报告 · CH1.BTN_RPT' });
    await expect(reportEdit).toBeVisible();
    await expect(reportEdit.getByRole('combobox', { name: '所属单元', exact: true })).toBeDisabled();
    await enter(reportEdit.getByRole('textbox', { name: '报告名', exact: true }), 'BTN_RPT2');
    await dismissToasts(page);
    await clickDialogButton(reportEdit, '确定');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_RPT2', exact: true })).toBeVisible();
    await expect(panel.getByRole('cell', { name: 'BTN_RPT', exact: true })).toHaveCount(0);

    /* 新建事件：默认 offset 4、事件名 EVENT_4，引用报告多选（3 个候选含刚建的报告） */
    await ceidSec.getByRole('button', { name: /新建事件/ }).click();
    const eventDialog = page.getByRole('dialog', { name: '新建事件' });
    await expect(eventDialog).toBeVisible();
    await expect(eventDialog.getByRole('combobox', { name: '所属单元', exact: true })).toHaveValue('0');
    await expect(eventDialog.getByRole('spinbutton', { name: 'offset', exact: true })).toHaveValue('4');
    const eventName = eventDialog.getByRole('textbox', { name: '事件名', exact: true });
    await expect(eventName).toHaveValue('EVENT_4');
    await enter(eventName, 'BTN_EVT');
    const evGroup = await openRefDropdown(eventDialog, '引用报告');
    await expect(evGroup.locator('.ref-dropdown-list label.ref-dropdown-item')).toHaveCount(3);
    const evAll = evGroup.locator('label.ref-dropdown-all input[type="checkbox"]');
    await evAll.check();
    await expect(evGroup.locator('.ref-dropdown-all')).toContainText('3/3');
    await evAll.uncheck();
    await expect(eventDialog.getByRole('button', { name: '引用报告', exact: true })).toContainText('未选择');
    await checkRefItem(evGroup, 'PROCESS_DATA');
    await checkRefItem(evGroup, 'DETAIL');
    await closeRefDropdown(eventDialog, '引用报告');
    await dismissToasts(page);
    await clickDialogButton(eventDialog, '确定');
    await expectSaved(page);
    await expect(eventDialog).toHaveCount(0);
    const eventRow = rowWith(ceidSec, 'BTN_EVT');
    await expect(eventRow).toBeVisible();
    await expect(eventRow).toContainText('PROCESS_DATA、DETAIL');

    /* 编辑事件 */
    await eventRow.getByRole('button', { name: '编辑', exact: true }).click();
    const eventEdit = page.getByRole('dialog', { name: '编辑事件 · CH1.BTN_EVT' });
    await expect(eventEdit).toBeVisible();
    await expect(eventEdit.getByRole('combobox', { name: '所属单元', exact: true })).toBeDisabled();
    await enter(eventEdit.getByRole('textbox', { name: '事件名', exact: true }), 'BTN_EVT2');
    await dismissToasts(page);
    await clickDialogButton(eventEdit, '确定');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_EVT2', exact: true })).toBeVisible();

    /* 表头排序：按事件名升序 → 降序 → 取消 */
    const sortBtn = ceidSec.locator('button.th-sort[title="按「事件名」排序"]');
    const sortHeader = sortBtn.locator('xpath=ancestor::th');
    await sortBtn.click();
    await expect(sortHeader).toHaveAttribute('aria-sort', 'ascending');
    await sortBtn.click();
    await expect(sortHeader).toHaveAttribute('aria-sort', 'descending');
    await sortBtn.click();
    await expect(sortHeader).toHaveAttribute('aria-sort', 'none');

    /* 导出 CSV：选择位置写入文件，取消则不写；文件名与内容可验证 */
    await installFakeSavePicker(page);
    await ceidSec.getByRole('button', { name: '导出 CSV', exact: true }).click();
    await expect.poll(async () => (await savedFiles(page)).length).toBe(1);
    const saved = await savedFiles(page);
    expect(saved[0].name).toBe('device-unit-ceids.csv');
    expect(saved[0].text).toContain('所属单元,偏移,事件名,引用报告');
    expect(saved[0].text).toContain('BTN_EVT2');
    await setSavePickerMode(page, 'cancel');
    await ceidSec.getByRole('button', { name: '导出 CSV', exact: true }).click();
    await page.waitForTimeout(250);
    expect((await savedFiles(page)).length, '取消保存位置后不应产生新文件').toBe(1);

    /* 删除事件：取消保留，确认后移除 */
    const renamedEvent = rowWith(ceidSec, 'BTN_EVT2');
    await renamedEvent.getByRole('button', { name: '删除', exact: true }).click();
    const delEvent = page.getByRole('dialog', { name: '删除事件' });
    await expect(delEvent).toContainText('BTN_EVT2');
    await clickDialogButton(delEvent, '取消');
    await expect(delEvent).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_EVT2', exact: true })).toBeVisible();
    await dismissToasts(page);
    await renamedEvent.getByRole('button', { name: '删除', exact: true }).click();
    await clickDialogButton(page.getByRole('dialog', { name: '删除事件' }), '删除');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_EVT2', exact: true })).toHaveCount(0);

    /* 删除报告：取消保留，确认后移除 */
    const renamedReport = rowWith(reportSec, 'BTN_RPT2');
    await renamedReport.getByRole('button', { name: '删除', exact: true }).click();
    const delReport = page.getByRole('dialog', { name: '删除报告' });
    await expect(delReport).toContainText('CH1.BTN_RPT2');
    await clickDialogButton(delReport, '取消');
    await expect(delReport).toHaveCount(0);
    await expect(panel.getByRole('cell', { name: 'BTN_RPT2', exact: true })).toBeVisible();
    await dismissToasts(page);
    await renamedReport.getByRole('button', { name: '删除', exact: true }).click();
    await clickDialogButton(page.getByRole('dialog', { name: '删除报告' }), '删除');
    await expectSaved(page);
    await expect(panel.getByRole('cell', { name: 'BTN_RPT2', exact: true })).toHaveCount(0);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        equipment: { units: Array<{ reports: unknown[]; ceids: unknown[] }> };
      };
      return `${parsed.equipment.units[0].reports.length}/${parsed.equipment.units[0].ceids.length}`;
    }).toBe('2/3');
  });

  test('事件与报告：报告弹窗的设备常量/晶圆属性多选应列出已定义项', async ({ page }) => {
    /*
     * ReportTable 拿到的是整份配置 root：unitEcidChoices(root) / unitCtxChoices(root)
     * 分别读 root.equipment.constants 与 root.context，两个引用多选应列出已定义项。
     */
    const panel = await openConfigPage(page, 'events');
    const reportSec = sectionWithHeading(page, panel, '报告（RPT）');
    await reportSec.getByRole('button', { name: /新建报告/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建报告' });
    const ecGroup = await openRefDropdown(dialog, '设备常量');
    await expect(ecGroup).toContainText('ecid.501', { timeout: 2500 });
    await closeRefDropdown(dialog, '设备常量');
    const ctxGroup = await openRefDropdown(dialog, '晶圆属性');
    await expect(ctxGroup).toContainText('ctx.LOTID', { timeout: 2500 });
    await closeRefDropdown(dialog, '晶圆属性');
  });

  /* ───────────────────────── 工艺周期 ───────────────────────── */

  test('工艺周期：周期事件增删、片数/噪声保存、参数多选、图例、缩放、时间窗、重新预览', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'cycle');
    const cycleForm = panel.locator('.cfg-section').first();
    const eventRows = cycleForm.locator('.form-row').filter({ hasText: '片内偏移 ms' });
    await expect(eventRows).toHaveCount(2);

    /* + 周期事件：新增一条（默认 1000 ms / 第一个 CEID），改偏移后删除，条数回到 2 */
    await cycleForm.getByRole('button', { name: '+ 周期事件', exact: true }).click();
    await expect(eventRows).toHaveCount(3);
    const added = eventRows.last();
    await expect(added.getByRole('spinbutton', { name: '片内偏移 ms', exact: true })).toHaveValue('1000');
    await expect(added.getByRole('spinbutton', { name: 'CEID', exact: true })).toHaveValue('2001');
    await enter(added.getByRole('spinbutton', { name: '片内偏移 ms', exact: true }), '500');
    await expect(added.getByRole('spinbutton', { name: '片内偏移 ms', exact: true })).toHaveValue('500');
    await added.getByRole('button', { name: '删除', exact: true }).click();
    await expect(eventRows).toHaveCount(2);

    /* 再加一条，改片数并打开「每片用不同噪声」，然后保存 */
    await cycleForm.getByRole('button', { name: '+ 周期事件', exact: true }).click();
    await expect(eventRows).toHaveCount(3);
    await enter(cycleForm.getByRole('spinbutton', { name: '片数', exact: true }), '5');
    await cycleForm.locator('label.check-inline').filter({ hasText: '每片用不同噪声' })
      .locator('input[type="checkbox"]').check();
    await expect(page.locator('.subtabs').getByRole('tab', { name: /工艺周期/ }).locator('.subtab-dot'))
      .toBeVisible();
    await dismissToasts(page);
    await panel.locator('.cfg-footer').getByRole('button', { name: '保存', exact: true }).click();
    await expectSaved(page);
    await expect(page.locator('.subtabs').getByRole('tab', { name: /工艺周期/ }).locator('.subtab-dot'))
      .toHaveCount(0);
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        cycle: { count: number; noisePerWafer?: boolean; events: unknown[] };
      };
      return `${parsed.cycle.count}/${parsed.cycle.noisePerWafer}/${parsed.cycle.events.length}`;
    }).toBe('5/true/3');

    /* 草稿预览：等图表算出来（默认一个周期窗口 180000ms，画第一个参数） */
    const preview = panel.locator('section.draft-preview');
    await expect(preview.getByRole('heading', { name: '周期预览（按草稿）' })).toBeVisible();
    await expect(preview.locator('.event-curve canvas')).toBeVisible({ timeout: 20_000 });
    const seriesButtons = preview.locator('.event-curve-series-item');
    await expect(seriesButtons).toHaveCount(1);
    await expect(preview.locator('.event-legend-title')).toContainText('片内事件（3）');
    const legendItems = preview.locator('.event-legend-item');
    await expect(legendItems).toHaveCount(2);

    /* 图例点击隐藏/显示曲线与事件竖线 */
    await expect(seriesButtons.first()).toHaveAttribute('aria-pressed', 'true');
    await seriesButtons.first().click();
    await expect(seriesButtons.first()).toHaveAttribute('aria-pressed', 'false');
    await seriesButtons.first().click();
    await expect(seriesButtons.first()).toHaveAttribute('aria-pressed', 'true');
    await expect(legendItems.first()).toHaveAttribute('aria-pressed', 'true');
    await legendItems.first().click();
    await expect(legendItems.first()).toHaveAttribute('aria-pressed', 'false');
    await legendItems.first().click();
    await expect(legendItems.first()).toHaveAttribute('aria-pressed', 'true');

    /* 参数多选：全选 → 25 条曲线；清空 → 提示；再勾 TEMP_PV 恢复图表 */
    const paramTrigger = preview.getByRole('button', { name: '选择图上展示的参数', exact: true });
    await paramTrigger.click();
    const paramMenu = preview.getByRole('group', { name: '参数多选', exact: true });
    await expect(paramMenu).toBeVisible();
    await expect(paramMenu.locator('label.multi-select-option')).toHaveCount(25);
    await paramMenu.getByRole('button', { name: '全选', exact: true }).click();
    await expect(paramMenu.locator('.multi-select-actions')).toContainText('已选 25 / 25');
    await expect(seriesButtons).toHaveCount(25);
    await paramMenu.getByRole('button', { name: '清空', exact: true }).click();
    await expect(paramMenu.locator('.multi-select-actions')).toContainText('已选 0 / 25');
    await expect(preview.locator('.event-curve')).toHaveCount(0);
    await expect(preview.getByText('在「参数」里勾选至少一个参数后再看图。')).toBeVisible();
    await paramMenu.locator('label.multi-select-option').filter({ hasText: 'TEMP_PV' })
      .locator('input[type="checkbox"]').check();
    await expect(paramTrigger).toContainText('TEMP_PV');
    await paramTrigger.click();
    await expect(paramMenu).toHaveCount(0);
    await expect(preview.locator('.event-curve canvas')).toBeVisible();
    await expect(seriesButtons).toHaveCount(1);

    /* 时间窗切换触发重新计算 */
    const windowSelect = preview.getByLabel('预览时间窗');
    await expect(windowSelect).toHaveValue('180000');
    const windowRequest = page.waitForRequest(
      (req) => req.url().includes('/api/v1/config-preview') && req.url().includes('to=30000'),
    );
    await windowSelect.selectOption('30000');
    await windowRequest;
    await expect(windowSelect).toHaveValue('30000');

    /* 关闭自动刷新后点「重新预览」：手动再发一次请求，按钮从「计算中…」恢复 */
    const autoRefresh = preview.getByRole('checkbox', { name: '自动刷新' });
    await expect(autoRefresh).toBeChecked();
    await autoRefresh.uncheck();
    await expect(preview.getByRole('button', { name: '重新预览', exact: true })).toBeEnabled({ timeout: 20_000 });
    const manualRequest = page.waitForRequest(
      (req) => req.url().includes('/api/v1/config-preview') && req.url().includes('to=30000'),
    );
    await preview.getByRole('button', { name: '重新预览', exact: true }).click();
    await manualRequest;
    await expect(preview.getByRole('button', { name: '重新预览', exact: true })).toBeEnabled({ timeout: 20_000 });
    await autoRefresh.check();

    /* 图表工具栏：放大 / 缩小 / 复位 后图仍在 */
    await preview.getByTitle('放大时间轴', { exact: true }).click();
    await preview.getByTitle('缩小时间轴', { exact: true }).click();
    await preview.getByTitle('恢复整个时间窗', { exact: true }).click();
    await expect(preview.locator('.event-curve canvas')).toBeVisible();
  });

  /* ───────────────────────── 事件计划 ───────────────────────── */

  test('事件计划：新建（必填禁用/四种触发方式切换/取消）、确定落盘、编辑、预览、删除', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'plans');
    await expect(panel.getByText('还没有事件计划：点右上角「＋ 新建事件计划」新增一条，确认后立即保存。')).toBeVisible();
    await expect(panel.getByRole('heading', { name: '事件计划预览（按草稿）' })).toBeVisible();
    await expect(panel.getByText('草稿里还没有事件计划', { exact: true })).toBeVisible();

    /* 新建弹窗：id 为空时确定禁用且 title 说明原因；默认周期触发 5000 ms */
    await panel.getByRole('button', { name: /新建事件计划/ }).click();
    const dialog = page.getByRole('dialog', { name: '新建事件计划' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: '计划 id', exact: true })).toHaveValue('');
    const confirmBtn = dialog.locator('.modal-foot').getByRole('button', { name: '确定', exact: true });
    await expect(confirmBtn).toBeDisabled();
    await expect(confirmBtn).toHaveAttribute('title', '计划 id 不能为空');
    await enter(dialog.getByRole('textbox', { name: '计划 id', exact: true }), 'BTN_PLAN');
    await expect(confirmBtn).toBeEnabled();
    await expect(dialog.getByRole('combobox', { name: 'CEID', exact: true })).toHaveValue('2001');
    const triggerSelect = dialog.getByRole('combobox', { name: '触发方式', exact: true });
    await expect(triggerSelect).toHaveValue('periodic');
    await expect(dialog.getByRole('spinbutton', { name: '周期 ms', exact: true })).toHaveValue('5000');
    await expect(dialog.getByRole('spinbutton', { name: '抖动 ms', exact: true })).toHaveValue('0');

    /* 切换触发方式：字段组跟着换 */
    await triggerSelect.selectOption('at');
    await expect(dialog.getByRole('spinbutton', { name: '启动后 ms', exact: true })).toHaveValue('1000');
    await expect(dialog.getByRole('spinbutton', { name: '周期 ms', exact: true })).toHaveCount(0);
    await triggerSelect.selectOption('onCondition');
    await expect(dialog.getByRole('textbox', { name: '条件表达式', exact: true })).toHaveValue('svid.1001 > 0');
    await expect(dialog.getByRole('spinbutton', { name: '防抖 ms', exact: true })).toBeVisible();
    await triggerSelect.selectOption('afterEvent');
    await expect(dialog.getByRole('combobox', { name: '源计划', exact: true })).toBeVisible();
    await expect(dialog.getByRole('spinbutton', { name: '延迟 ms', exact: true })).toBeVisible();
    await triggerSelect.selectOption('periodic');
    await expect(dialog.getByRole('spinbutton', { name: '周期 ms', exact: true })).toBeVisible();

    /* 取消不落盘 */
    await clickDialogButton(dialog, '取消');
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByText('草稿里还没有事件计划', { exact: true })).toBeVisible();

    /* 正式新建：周期 2000 ms */
    await panel.getByRole('button', { name: /新建事件计划/ }).click();
    const create = page.getByRole('dialog', { name: '新建事件计划' });
    await enter(create.getByRole('textbox', { name: '计划 id', exact: true }), 'BTN_PLAN');
    await enter(create.getByRole('spinbutton', { name: '周期 ms', exact: true }), '2000');
    await dismissToasts(page);
    await clickDialogButton(create, '确定');
    await expectSaved(page);
    await expect(create).toHaveCount(0);

    /* 列表出现新行，预览区从空态切到图表 */
    const planTable = panel.getByRole('table', { name: '事件计划列表' });
    const planRow = planTable.getByRole('row').filter({ hasText: 'BTN_PLAN' });
    await expect(planRow).toBeVisible();
    await expect(planRow).toContainText('2001');
    await expect(planRow).toContainText('周期（periodic）');
    await expect(planRow).toContainText('每 2000 ms ±0');
    const preview = panel.locator('section.draft-preview');
    await expect(preview.getByRole('heading', { name: '事件计划预览（按草稿）' })).toBeVisible();
    await expect(preview.locator('.event-curve canvas')).toBeVisible({ timeout: 20_000 });
    await expect(preview.locator('.event-legend-title')).toContainText('计划触发', { timeout: 20_000 });

    /* 编辑：改成定时一次，1500 ms */
    await planRow.getByRole('button', { name: '编辑', exact: true }).click();
    const edit = page.getByRole('dialog', { name: '编辑事件计划 · BTN_PLAN' });
    await expect(edit).toBeVisible();
    await expect(edit.getByRole('textbox', { name: '计划 id', exact: true })).toHaveValue('BTN_PLAN');
    await edit.getByRole('combobox', { name: '触发方式', exact: true }).selectOption('at');
    await enter(edit.getByRole('spinbutton', { name: '启动后 ms', exact: true }), '1500');
    await dismissToasts(page);
    await clickDialogButton(edit, '确定');
    await expectSaved(page);
    await expect(edit).toHaveCount(0);
    await expect(planRow).toContainText('定时一次（at）');
    await expect(planRow).toContainText('启动后 1500 ms 触发一次');
    await expect(preview.locator('.event-curve canvas')).toBeVisible({ timeout: 20_000 });

    /* 删除：直接保存，无确认框；行与预览空态恢复 */
    await dismissToasts(page);
    await planRow.getByRole('button', { name: '删除', exact: true }).click();
    await expectSaved(page);
    await expect(panel.getByRole('table', { name: '事件计划列表' })).toHaveCount(0);
    await expect(panel.getByText('还没有事件计划：点右上角「＋ 新建事件计划」新增一条，确认后立即保存。')).toBeVisible();
    await expect(panel.getByText('草稿里还没有事件计划', { exact: true })).toBeVisible();
    await expect.poll(async () => {
      const parsed = JSON.parse(await readConfigText(request)) as {
        events?: { plans?: unknown[] };
      };
      return (parsed.events?.plans ?? []).length;
    }).toBe(0);
  });

  /* ───────────────────────── 全量配置 ───────────────────────── */

  test('全量配置：校验通过/失败、格式化、查看/收起差异、保存', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'document');
    const textarea = panel.getByLabel('配置 JSON 原文');
    await expect(textarea).toHaveValue(originalText);

    /* 校验通过 */
    await panel.locator('.config-toolbar').getByRole('button', { name: '校验', exact: true }).click();
    await expect(panel.locator('p.inline-note')).toHaveText('校验通过');
    await expect(panel.locator('ul.problems')).toHaveCount(0);

    /* 非法 JSON：校验未通过并列出问题，格式化报错且不改原文 */
    await textarea.fill('{ bad json');
    await panel.locator('.config-toolbar').getByRole('button', { name: '校验', exact: true }).click();
    await expect(panel.locator('p.inline-note')).toHaveText('校验未通过');
    expect(await panel.locator('ul.problems li').count()).toBeGreaterThan(0);
    await panel.getByRole('button', { name: '格式化', exact: true }).click();
    await expect(panel.locator('.config-json-editor-toolbar .danger')).toHaveText('JSON 不合法，无法格式化');
    await expect(textarea).toHaveValue('{ bad json');

    /* 恢复原文后做一次可比较的改动：改设备名并压缩成一行，再点格式化 */
    const parsed = JSON.parse(originalText) as { equipment: { name: string } };
    parsed.equipment.name = 'BTN-DEVCFG-EDIT';
    const minified = JSON.stringify(parsed);
    const formatted = JSON.stringify(parsed, null, 2);
    await textarea.fill(minified);
    /* 全量配置页不在 PAGE_SECTIONS 里，页签不亮小圆点；脏状态由面板头部的 state-pill 表达 */
    await expect(panel.locator('.state-pill').filter({ hasText: '有未保存改动' })).toBeVisible();
    const diffBtn = panel.locator('.config-toolbar').getByRole('button', { name: '查看差异', exact: true });
    await expect(diffBtn).toBeEnabled();
    await panel.getByRole('button', { name: '格式化', exact: true }).click();
    await expect(textarea).toHaveValue(formatted);
    await expect(panel.locator('.config-json-editor-toolbar .danger')).toHaveCount(0);
    await expect(diffBtn).toBeEnabled();

    /* 查看差异：出现增改行；顶部与差异区各有一个收起按钮 */
    await diffBtn.click();
    await expect(panel.getByRole('button', { name: '收起差异', exact: true })).toBeVisible();
    const diffSection = panel.locator('section.panel-section.block').filter({ hasText: '与磁盘版本的差异' });
    await expect(diffSection.getByRole('heading', { name: '与磁盘版本的差异' })).toBeVisible();
    await expect(panel.locator('.config-diff')).toContainText('"name": "BTN-DEVCFG-EDIT"');
    expect(await panel.locator('.config-diff .diff-added, .config-diff .diff-removed').count()).toBeGreaterThan(0);
    await diffSection.getByRole('button', { name: '收起', exact: true }).click();
    await expect(diffSection).toHaveCount(0);
    await expect(panel.locator('.config-toolbar').getByRole('button', { name: '查看差异', exact: true })).toBeVisible();
    await panel.locator('.config-toolbar').getByRole('button', { name: '查看差异', exact: true }).click();
    await expect(panel.locator('.config-diff')).toBeVisible();
    await panel.locator('.config-toolbar').getByRole('button', { name: '收起差异', exact: true }).click();
    await expect(panel.locator('.config-diff')).toHaveCount(0);

    /* 保存：整份写回落盘，成功提示；草稿变干净，差异按钮禁用 */
    await dismissToasts(page);
    await panel.locator('.config-toolbar').getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.toast.toast-success')
      .filter({ hasText: `已保存 ${CONFIG}，正在让相关会话生效…` }).last()).toBeVisible();
    await expect.poll(async () => {
      const text = await readConfigText(request);
      return (JSON.parse(text) as { equipment: { name: string } }).equipment.name;
    }).toBe('BTN-DEVCFG-EDIT');
    await expect(textarea).toHaveValue(formatted);
    await expect(panel.locator('.state-pill').filter({ hasText: '有未保存改动' })).toHaveCount(0);
    await expect(panel.locator('.config-toolbar').getByRole('button', { name: '查看差异', exact: true }))
      .toBeDisabled();
  });

  test('全量配置：导入 JSON 文件、导出 JSON（保存位置/取消/下载回退）', async ({ page, request }) => {
    const panel = await openConfigPage(page, 'document');
    const textarea = panel.getByLabel('配置 JSON 原文');
    await expect(textarea).toHaveValue(originalText);
    await installFakeSavePicker(page);

    /* 导入：通过文件选择器读入 JSON，只进草稿并提示未保存 */
    const parsed = JSON.parse(originalText) as { equipment: { name: string } };
    parsed.equipment.name = 'BTN-IMPORTED';
    const importedText = JSON.stringify(parsed, null, 2);
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      panel.getByRole('button', { name: '导入 JSON', exact: true }).click(),
    ]);
    await chooser.setFiles({
      name: 'import-btn.json',
      mimeType: 'application/json',
      buffer: nodeBuffer(importedText) as never,
    });
    await expect(panel.locator('p.inline-note')).toHaveText('已导入 import-btn.json（未保存，请先校验）');
    await expect(textarea).toHaveValue(importedText);
    await expect(panel.locator('.state-pill').filter({ hasText: '有未保存改动' })).toBeVisible();
    await expect(panel.locator('.config-toolbar').getByRole('button', { name: '查看差异', exact: true }))
      .toBeEnabled();
    /* 导入只进编辑器，服务端磁盘仍是基线原文 */
    expect(await readConfigText(request)).toBe(originalText);

    /* 导出：选择保存位置，文件名与当前草稿原文一起被写出 */
    await dismissToasts(page);
    await panel.getByRole('button', { name: '导出 JSON', exact: true }).click();
    await expect(page.locator('.toast.toast-success').filter({ hasText: '已导出配置' }).last()).toBeVisible();
    await expect(page.locator('.toast.toast-success').filter({ hasText: '已导出配置' }).last())
      .toContainText('已保存到「btn-devcfg.json」（你选择的位置）');
    await expect.poll(async () => (await savedFiles(page)).length).toBe(1);
    const exported = await savedFiles(page);
    expect(exported[0].name).toBe('btn-devcfg.json');
    expect(exported[0].text).toBe(importedText);

    /* 导出取消：不再写文件，也不弹成功提示 */
    await setSavePickerMode(page, 'cancel');
    await dismissToasts(page);
    await panel.getByRole('button', { name: '导出 JSON', exact: true }).click();
    await page.waitForTimeout(250);
    expect((await savedFiles(page)).length, '取消保存位置后不应新增文件').toBe(1);
    await expect(page.locator('.toast.toast-success').filter({ hasText: '已导出配置' })).toHaveCount(0);

    /* 浏览器没有保存位置选择器时回退到下载：触发浏览器下载并给出下载目录提示 */
    await page.evaluate(() => {
      (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
    });
    await dismissToasts(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      panel.getByRole('button', { name: '导出 JSON', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('btn-devcfg.json');
    await expect(page.locator('.toast.toast-success').filter({ hasText: '已导出配置' }).last())
      .toContainText('已开始下载「btn-devcfg.json」（浏览器默认下载目录）');
    /* 下载的是当前草稿原文 */
    expect(await readConfigText(request)).toBe(originalText);
  });

  /* ───────────────────────── 版本历史 ───────────────────────── */

  test('版本历史：草稿未载入时禁用对比、脏草稿对比收起、查看/收起原文、回滚取消与确认', async ({ page, request }) => {
    /* 版本号是累计的：同一工作目录反复跑后 v1 可能已不在前 50 条里。
     * 取最早可见的那一版作为「老版本」来验证查看原文与回滚，避免依赖具体版本号。
     * 另要求它与当前正文不同：回滚到「与当前同文」的版本也应升版本（不幂等短路），
     * 但那样后面「正文变成所选版本」的断言就分不出是回滚生效还是本来就没变。 */
    const revisionsList = await (await request.get(
      `/api/v2/devices/${encodeURIComponent(CONFIG)}/config/revisions?limit=50`,
    )).json() as { revisions?: Array<{ revision: number }> };
    const currentText = await readConfigText(request);
    let targetRevision = 0;
    let targetBody = '';
    for (const item of [...(revisionsList.revisions ?? [])].reverse()) {
      const bodyResp = await request.get(
        `/api/v2/devices/${encodeURIComponent(CONFIG)}/config/revisions/${item.revision}`);
      if (!bodyResp.ok()) {
        continue;
      }
      const body = ((await bodyResp.json()) as { body: string }).body;
      if (body !== currentText) {
        targetRevision = item.revision;
        targetBody = body;
        break;
      }
    }
    expect(targetRevision, '应有正文与当前不同的已保存版本可回滚').toBeGreaterThan(0);
    const revLabel = `v${targetRevision}`;

    /* 先直接打开版本历史：草稿没载入，按钮禁用且 title 说明用途 */
    const initialPanel = await openConfigPage(page, 'revisions');
    const initialCompare = initialPanel.getByRole('button', { name: '对比当前草稿', exact: true });
    await expect(initialCompare).toBeDisabled();
    await expect(initialCompare).toHaveAttribute('title', /逐行比较当前草稿/);
    await expect(initialPanel.getByRole('button', { name: revLabel, exact: true })).toBeVisible();

    /* 切到工艺周期页加载草稿，加一条未保存的周期事件；再切回版本历史 */
    await switchSubTab(page, '工艺周期');
    const cyclePanel = page.locator('#panel-cycle');
    await expect(cyclePanel.getByRole('button', { name: /周期事件/ })).toBeVisible();
    await cyclePanel.getByRole('button', { name: '+ 周期事件', exact: true }).click();
    await expect(cyclePanel.locator('.form-row').filter({ hasText: '片内偏移 ms' })).toHaveCount(3);
    await expect(page.locator('.subtabs').getByRole('tab', { name: /工艺周期/ }).locator('.subtab-dot'))
      .toBeVisible();
    await switchSubTab(page, '版本历史');
    const panel = page.locator('#panel-revisions');
    await expect(panel.getByRole('heading', { name: '配置版本历史' })).toBeVisible();

    /* 对比当前草稿：草稿已就绪，可点击并列出新增行；再收起 */
    const compare = panel.getByRole('button', { name: '对比当前草稿', exact: true });
    await expect(compare).toBeEnabled();
    await compare.click();
    await expect(panel.locator('.inline-note')).toContainText('草稿（正在编辑）vs 当前已保存版本（磁盘基线）');
    await expect(panel.locator('.inline-note .mono')).toContainText('"atMs": 1000');
    const collapseCompare = panel.getByRole('button', { name: '收起草稿对比', exact: true });
    await expect(collapseCompare).toBeVisible();
    await collapseCompare.click();
    await expect(panel.locator('.inline-note')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '对比当前草稿', exact: true })).toBeVisible();

    /* 展开最早可见的版本：查看原文 → 收起原文 */
    const revResponse = await request.get(
      `/api/v2/devices/${encodeURIComponent(CONFIG)}/config/revisions/${targetRevision}`);
    expect(revResponse.status(), `应能读取 ${revLabel} 原文`).toBe(200);
    const rev1 = (await revResponse.json()) as { body: string };
    const v1Button = panel.getByRole('button', { name: revLabel, exact: true });
    await v1Button.click();
    await expect(v1Button).toHaveAttribute('aria-expanded', 'true');
    await expect(panel).toContainText('变更摘要：');
    await panel.getByRole('button', { name: '查看原文', exact: true }).click();
    await expect(panel.locator('pre')).toHaveText(rev1.body);
    await panel.getByRole('button', { name: '收起原文', exact: true }).click();
    await expect(panel.locator('pre')).toHaveCount(0);

    /* 回滚：取消不改磁盘；确认后正文变成选中的那个版本并产生一个新版本 */
    const textBeforeRollback = await readConfigText(request);
    expect(textBeforeRollback, '所选目标版本正文应与当前正文不同').not.toBe(targetBody);
    const revisionsBefore = revisionsList;
    const maxBefore = (revisionsBefore.revisions ?? [])[0]?.revision ?? 0;
    await panel.getByRole('button', { name: '回滚到此版本', exact: true }).click();
    const cancelDialog = page.getByRole('dialog', { name: `回滚到 ${revLabel}？` });
    await expect(cancelDialog).toBeVisible();
    await expect(cancelDialog).toContainText('所有历史版本都会保留');
    await clickDialogButton(cancelDialog, '取消');
    await expect(cancelDialog).toHaveCount(0);
    expect(await readConfigText(request), '取消回滚后磁盘原文不变').toBe(textBeforeRollback);
    await expect(page.locator('.toast.toast-success').filter({ hasText: `已回滚到 ${revLabel}` })).toHaveCount(0);

    await dismissToasts(page);
    await panel.getByRole('button', { name: '回滚到此版本', exact: true }).click();
    const confirmDialog = page.getByRole('dialog', { name: `回滚到 ${revLabel}？` });
    await expect(confirmDialog).toBeVisible();
    await clickDialogButton(confirmDialog, '回滚');
    await expect(page.locator('.toast.toast-success').filter({ hasText: `已回滚到 ${revLabel}` }).last())
      .toContainText('产生了一个新版本；历史版本仍然保留。');
    await expect.poll(async () => await readConfigText(request)).toBe(rev1.body);
    await expect(confirmDialog).toHaveCount(0);
    /* 版本列表刷新：多出 v(max+1) 这一行 */
    await expect(panel.getByRole('button', { name: `v${maxBefore + 1}`, exact: true }))
      .toBeVisible({ timeout: 15_000 });
  });

  /* ───────────────────────── 组合场景 ───────────────────────── */

  test('组合：跨页共享草稿与页签脏点，重新载入确认框（Esc/取消/确定）', async ({ page, request }) => {
    const cyclePanel = await openConfigPage(page, 'cycle');
    const eventRows = cyclePanel.locator('.form-row').filter({ hasText: '片内偏移 ms' });
    await expect(eventRows).toHaveCount(2);
    await cyclePanel.getByRole('button', { name: '+ 周期事件', exact: true }).click();
    await expect(eventRows).toHaveCount(3);
    const cycleTab = page.locator('.subtabs').getByRole('tab', { name: /工艺周期/ });
    await expect(cycleTab.locator('.subtab-dot')).toBeVisible();

    /* 切到全量配置：同一份草稿带着刚加的周期事件；工艺周期页签仍亮脏点，全量配置页显示脏状态胶囊 */
    await switchSubTab(page, '全量配置');
    const docPanel = page.locator('#panel-config');
    const textarea = docPanel.getByLabel('配置 JSON 原文');
    await expect(textarea).toBeVisible();
    await expect(textarea).toHaveValue(/"atMs": 1000/);
    await expect(cycleTab.locator('.subtab-dot')).toBeVisible();
    await expect(docPanel.locator('.state-pill').filter({ hasText: '有未保存改动' })).toBeVisible();
    expect(await readConfigText(request), '未保存前磁盘应保持基线').toBe(originalText);

    /* 重新载入：有改动弹确认；按 Esc 关闭后改动仍在 */
    const reloadBtn = docPanel.locator('.config-toolbar')
      .getByRole('button', { name: '重新载入', exact: true });
    await reloadBtn.click();
    const escDialog = page.getByRole('dialog', { name: '放弃未保存的改动？' });
    await expect(escDialog).toBeVisible();
    await expect(escDialog).toContainText(`「重新载入」会用磁盘上的 ${CONFIG} 覆盖整份草稿`);
    await page.keyboard.press('Escape');
    await expect(escDialog).toHaveCount(0);
    await expect(textarea).toHaveValue(/"atMs": 1000/);
    await expect(cycleTab.locator('.subtab-dot')).toBeVisible();

    /* 再点重新载入：取消保留改动 */
    await reloadBtn.click();
    const cancelDialog = page.getByRole('dialog', { name: '放弃未保存的改动？' });
    await expect(cancelDialog).toBeVisible();
    await clickDialogButton(cancelDialog, '取消');
    await expect(cancelDialog).toHaveCount(0);
    await expect(textarea).toHaveValue(/"atMs": 1000/);
    await expect(cycleTab.locator('.subtab-dot')).toBeVisible();

    /* 确认放弃：草稿回到磁盘原文，两个页签脏点消失，服务端未变 */
    await reloadBtn.click();
    const confirmDialog = page.getByRole('dialog', { name: '放弃未保存的改动？' });
    await expect(confirmDialog).toBeVisible();
    await clickDialogButton(confirmDialog, '放弃并重新载入');
    await expect(confirmDialog).toHaveCount(0);
    await expect(docPanel.locator('p.inline-note')).toHaveText(`已重新载入 ${CONFIG}`);
    await expect(textarea).toHaveValue(originalText);
    await expect(docPanel.locator('.state-pill').filter({ hasText: '有未保存改动' })).toHaveCount(0);
    await expect(cycleTab.locator('.subtab-dot')).toHaveCount(0);
    expect(await readConfigText(request)).toBe(originalText);

    /* 切回工艺周期：草稿里的周期事件回到 2 条 */
    await switchSubTab(page, '工艺周期');
    await expect(page.locator('#panel-cycle').locator('.form-row').filter({ hasText: '片内偏移 ms' }))
      .toHaveCount(2);
  });
});

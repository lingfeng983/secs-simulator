import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

test.skip(process.env.E2E_REAL_URL === undefined, '需要 E2E_REAL_URL 指向真实 secs-sim');

/**
 * 真实后端 E2E：主机（主机清单 / 详情配置区 4 页 / 详情运行区 3 页）按钮与组合覆盖。
 *
 * <p>只动本用例自己种下的设备配置（btn-host-dev.json）与主机（btn-host、btn-tmp-*），
 * 测试结束清理临时主机与配置；每个用例都自带真实断言（弹窗 / 提示 / 表格 / API 状态）。</p>
 */

const CONFIG_NAME = 'btn-host-dev.json';
const HOST_NAME = 'btn-host';
const DEVICE_PORT = 5634;
const DEVICE_ID = 10;
/** 主机的原始目标字段，用于用例结束前恢复。 */
const ORIGINAL_TARGET = { host: '127.0.0.1', port: DEVICE_PORT, deviceId: DEVICE_ID, protocol: 'hsms-ss' };

let hostId = '';

/* ─────────────────────────── 种子辅助 ─────────────────────────── */

interface HostApiRow {
  id: string;
  name: string;
  phase: string;
  open: boolean;
  target: string;
  port: number;
  deviceId: number;
  protocol?: string;
  settingRevision: number;
  appliedRevision: number;
  lastError?: string;
}

async function listHosts(request: APIRequestContext): Promise<HostApiRow[]> {
  const body = await (await request.get('/api/v2/hosts')).json() as { hosts?: HostApiRow[]; items?: HostApiRow[] };
  return body.hosts ?? body.items ?? [];
}

async function hostByName(request: APIRequestContext, name: string): Promise<HostApiRow | undefined> {
  return (await listHosts(request)).find((item) => item.name === name);
}

async function clearHostPlans(request: APIRequestContext, kind: 'trace' | 'collect'): Promise<void> {
  const response = await request.get(`/api/v2/hosts/${hostId}/plans?kind=${kind}`);
  const plans = await response.json() as Array<{ id: string }>;
  for (const plan of Array.isArray(plans) ? plans : []) {
    await request.delete(`/api/v2/hosts/${hostId}/plans/${encodeURIComponent(plan.id)}?kind=${kind}`);
  }
}

async function deleteHostQuietly(request: APIRequestContext, id: string): Promise<void> {
  try {
    await request.post(`/api/v2/hosts/${id}/disconnect`);
  } catch {
    /* 忽略断开失败 */
  }
  try {
    await request.delete(`/api/v2/hosts/${id}`);
  } catch {
    /* 忽略删除失败 */
  }
}

async function cleanupTempHosts(request: APIRequestContext): Promise<void> {
  for (const host of await listHosts(request)) {
    if (host.id !== hostId && host.name.startsWith('btn-tmp-')) {
      await deleteHostQuietly(request, host.id);
    }
  }
}

async function waitHostPhase(request: APIRequestContext, id: string, phase: string): Promise<void> {
  await expect.poll(async () => {
    const found = (await listHosts(request)).find((item) => item.id === id);
    return found?.phase ?? 'missing';
  }, { timeout: 15_000 }).toBe(phase);
}

async function createTempHost(
  request: APIRequestContext,
  name: string,
  port: number,
  deviceId = 30,
): Promise<string> {
  const response = await request.post('/api/v2/hosts', {
    data: { name, host: '127.0.0.1', port, deviceId, connect: false },
  });
  expect(response.ok(), `创建临时主机 ${name}`).toBeTruthy();
  const body = await response.json() as { hostId?: string };
  const id = body.hostId ?? '';
  expect(id, '临时主机应返回 id').not.toBe('');
  return id;
}

async function deviceSessionId(request: APIRequestContext): Promise<string> {
  const body = await (await request.get('/api/v1/sessions')).json() as {
    sessions?: Array<{ id: string; config?: string }>;
  };
  return (body.sessions ?? []).find((item) => item.config === CONFIG_NAME)?.id ?? '';
}

/** 让本用例的设备进入 ONLINE：S1F13 建通信 + S1F17 上线（Trace / 采集需要设备在线才会回 S6F1 / S6F11）。 */
async function ensureDeviceOnline(request: APIRequestContext): Promise<void> {
  const current = await (await request.get('/api/v1/sessions')).json() as {
    sessions?: Array<{ config?: string; controlState?: string }>;
  };
  const state = (current.sessions ?? []).find((item) => item.config === CONFIG_NAME)?.controlState ?? '';
  if (state === 'ONLINE') {
    return;
  }
  if (state !== 'COMMUNICATING') {
    await request.post(`/api/v2/hosts/${hostId}/send`, { data: { sml: 'S1F13 W.' } });
  }
  await request.post(`/api/v2/hosts/${hostId}/send`, { data: { sml: 'S1F17 W.' } });
  await expect.poll(async () => {
    const list = await (await request.get('/api/v1/sessions')).json() as {
      sessions?: Array<{ config?: string; controlState?: string }>;
    };
    return (list.sessions ?? []).find((item) => item.config === CONFIG_NAME)?.controlState ?? '';
  }, { timeout: 10_000 }).toBe('ONLINE');
}

/** 禁用浏览器的保存位置选择器：导出 CSV 走下载事件，便于断言文件名。 */
async function disableFilePicker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
}

/* ─────────────────────────── 页面辅助 ─────────────────────────── */

async function openHostList(page: Page): Promise<Locator> {
  await page.goto('/#/hosts');
  const panel = page.locator('#panel-hosts-v2');
  await expect(panel).toBeVisible();
  await expect(panel.locator('tbody tr').filter({ hasText: HOST_NAME }).first()).toBeVisible();
  return panel;
}

function hostRow(page: Page, name: string): Locator {
  return page.locator('#panel-hosts-v2 tbody tr')
    .filter({ has: page.getByRole('cell', { name, exact: true }) })
    .first();
}

async function gotoHostDetail(
  page: Page,
  zone: 'config' | 'runtime',
  pageId: string,
  panelId: string,
): Promise<void> {
  await page.goto(`/#/hosts/${hostId}/${zone}/${pageId}`);
  await expect(page.locator(`.host-page[data-host="${hostId}"]`)).toBeVisible();
  await expect(page.locator(`#${panelId}`).first()).toBeVisible();
}

async function switchZone(page: Page, zone: 'config' | 'runtime'): Promise<void> {
  await page
    .locator('.zone-switch')
    .getByRole('tab', { name: zone === 'config' ? /配置区/ : /运行区/ })
    .click();
}

async function clickSubTab(page: Page, label: string): Promise<void> {
  const tab = page.locator('.subtabs').getByRole('tab', { name: label, exact: true });
  await expect(tab).toBeVisible();
  await tab.click();
}

/** 从主机详情进入指定页（用真实页签点击，覆盖页签交互）。 */
async function openHostPageByTabs(
  page: Page,
  zone: 'config' | 'runtime',
  pageId: 'overview' | 'presets' | 'trace' | 'collect' | 'messages',
  subLabel: string,
  panelId: string,
): Promise<void> {
  await switchZone(page, zone);
  await clickSubTab(page, subLabel);
  await expect(page.locator(`#${panelId}`).first()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/hosts/${hostId}/${zone}/${pageId}$`));
}

/* ─────────────────────────── 种子与清理 ─────────────────────────── */

test.beforeAll(async ({ request }) => {
  /* 0. 清掉上次异常中断可能留下的临时主机 */
  await cleanupTempHosts(request);

  /* 1. 设备配置：不存在则按 etch 模板创建，随后改成固定会话 id / 端口 / 名称 */
  await request.post('/api/v1/configs', { data: { name: CONFIG_NAME, template: 'etch' } });
  const snapshotRes = await request.get(`/api/v1/configs/${CONFIG_NAME}`);
  expect(snapshotRes.ok(), '应能读到设备配置').toBeTruthy();
  const snapshot = await snapshotRes.json() as { text: string; modifiedMs: number };
  const config = JSON.parse(snapshot.text) as {
    session: { id?: string; port?: number };
    equipment: { name?: string };
  };
  config.session.id = 'btn-host-dev';
  config.session.port = DEVICE_PORT;
  config.equipment.name = 'BTN-HOST-DEV';
  const putRes = await request.put(`/api/v1/configs/${CONFIG_NAME}`, {
    headers: { 'Content-Type': 'application/json', 'If-Match': String(snapshot.modifiedMs) },
    data: JSON.stringify(config, null, 2),
  });
  expect(putRes.ok(), '保存设备配置应成功').toBeTruthy();

  /* 2. 设备会话：没启动就启动，并等到 OPEN（快速填入只列已启动设备） */
  const before = await (await request.get('/api/v1/sessions')).json() as {
    sessions?: Array<{ id: string; config?: string; state?: string }>;
  };
  const existing = (before.sessions ?? []).find((item) => item.config === CONFIG_NAME);
  if (existing === undefined) {
    const created = await request.post('/api/v1/sessions', { data: { config: CONFIG_NAME } });
    expect(created.ok(), '启动设备会话应成功').toBeTruthy();
  }
  await expect.poll(async () => {
    const body = await (await request.get('/api/v1/sessions')).json() as {
      sessions?: Array<{ config?: string; state?: string }>;
    };
    return (body.sessions ?? []).find((item) => item.config === CONFIG_NAME)?.state ?? '';
  }, { timeout: 15_000 }).toBe('OPEN');

  /* 3. 主机实例：已有同名则复用，否则新建；并等待连接就绪 */
  let host = await hostByName(request, HOST_NAME);
  if (host === undefined) {
    const created = await request.post('/api/v2/hosts', {
      data: { name: HOST_NAME, host: '127.0.0.1', port: DEVICE_PORT, deviceId: DEVICE_ID },
    });
    expect(created.ok(), '创建主机应成功').toBeTruthy();
    host = await hostByName(request, HOST_NAME);
  }
  expect(host, '种子主机应存在').toBeDefined();
  hostId = host?.id ?? '';
  if (host !== undefined && host.phase !== 'CONNECTED') {
    await request.post(`/api/v2/hosts/${hostId}/connect`);
  }
  await waitHostPhase(request, hostId, 'CONNECTED');

  /* 4. 本主机的方案库从空开始，避免上次残留干扰运行区空态用例 */
  await clearHostPlans(request, 'trace');
  await clearHostPlans(request, 'collect');
});

test.afterAll(async ({ request }) => {
  await cleanupTempHosts(request);
  if (hostId !== '') {
    await deleteHostQuietly(request, hostId);
  }
  await request.delete(`/api/v1/configs/${encodeURIComponent(CONFIG_NAME)}`);
});

/* ============================ A. 主机清单 ============================ */

test('A1 主机清单：新建主机弹窗字段、默认值、模板套用、快速填入与取消', async ({ page, request }) => {
  const panel = await openHostList(page);
  const beforeIds = (await listHosts(request)).map((item) => item.id);

  await panel.getByRole('button', { name: '＋ 新建主机' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('新建主机');

  /* 默认值：名称 host、目标 127.0.0.1、端口避开已占用的 5634、协议 hsms-ss、立即连接默认开 */
  const nameInput = dialog.getByLabel('主机名称');
  await expect(nameInput).toHaveValue('host');
  await expect(dialog.getByLabel('目标地址')).toHaveValue('127.0.0.1');
  const defaultPort = await dialog.getByLabel('端口', { exact: true }).inputValue();
  expect(Number(defaultPort)).not.toBe(DEVICE_PORT);
  await expect(dialog.getByLabel('协议')).toHaveValue('hsms-ss');
  await expect(dialog.getByLabel('Device ID')).toHaveValue('0');
  await expect(dialog.getByLabel('立即连接')).toBeChecked();
  await expect(dialog.getByLabel('所属区域')).toHaveValue('Default');
  await expect(dialog.getByLabel('新建区域')).toHaveValue('');

  /* 模板选择：有两份内置方案包，选择只改方案包，不改实例名称/地址/端口 */
  const templateSelect = dialog.getByLabel('从主机模板套用方案');
  await expect(templateSelect.locator('option')).toHaveCount(3);
  await templateSelect.selectOption('builtin-standard');
  await expect(templateSelect.locator('option:checked')).toContainText('标准联调');
  await expect(nameInput).toHaveValue('host');
  await expect(dialog.getByLabel('目标地址')).toHaveValue('127.0.0.1');
  await expect(dialog.getByLabel('端口', { exact: true })).toHaveValue(defaultPort);

  /* 快速连接设备：列出正在运行的种子设备，选中后名称/地址/端口/Device ID 一次填好 */
  const picker = dialog.getByLabel('快速连接设备');
  const options = picker.locator('option');
  expect(await options.count()).toBeGreaterThanOrEqual(2);
  await expect(picker.locator('option', { hasText: 'BTN-HOST-DEV' })).toHaveCount(1);
  const sessionId = await deviceSessionId(request);
  await picker.selectOption(sessionId);
  await expect(nameInput).toHaveValue('host-BTN-HOST-DEV');
  await expect(dialog.getByLabel('目标地址')).toHaveValue('127.0.0.1');
  await expect(dialog.getByLabel('端口', { exact: true })).toHaveValue(String(DEVICE_PORT));
  await expect(dialog.getByLabel('Device ID')).toHaveValue('1');
  /* 快速填入的目标与已有主机 btn-host 的 127.0.0.1:5634 撞车：提示重复并且不可创建 */
  await expect(dialog.getByText(/同一个 IP 的端口不能重复/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: '创建' })).toBeDisabled();

  /* 取消：关闭弹窗且不产生新主机 */
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await listHosts(request)).map((item) => item.id)).toEqual(beforeIds);
});

test('A2 主机清单：新建校验（重名 / 重复端口 / 必填清空）、立即连接关闭、区域筛选与删除取消/确认', async ({ page, request }) => {
  const panel = await openHostList(page);
  await panel.getByRole('button', { name: '＋ 新建主机' }).click();
  const dialog = page.getByRole('dialog');
  const create = dialog.getByRole('button', { name: '创建' });

  /* 重名 + 重复端口 → 两条红字、创建禁用 */
  await dialog.getByLabel('主机名称').fill(HOST_NAME);
  await dialog.getByLabel('端口', { exact: true }).fill(String(DEVICE_PORT));
  await expect(dialog.getByText(`名称「${HOST_NAME}」已被占用`)).toBeVisible();
  await expect(dialog.getByText(/同一个 IP 的端口不能重复/)).toBeVisible();
  await expect(create).toBeDisabled();

  /* 清空目标地址 → 创建禁用；补回合法值 → 可创建 */
  const hostInput = dialog.getByLabel('目标地址');
  await hostInput.fill('');
  await expect(create).toBeDisabled();
  await hostInput.fill('127.0.0.1');
  await dialog.getByLabel('主机名称').fill('btn-tmp-a');
  await dialog.getByLabel('端口', { exact: true }).fill('6001');
  await dialog.getByLabel('Device ID').fill('31');
  await expect(create).toBeEnabled();

  /* 立即连接关闭 + 新建区域：只建实例不建链，归入新区域 */
  await dialog.getByLabel('立即连接').uncheck();
  await dialog.getByLabel('新建区域').fill('BTN 临时区');
  await create.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const toast = page.locator('.toast').last();
  await expect(toast).toContainText('已新建主机「btn-tmp-a」');
  await expect(toast).toContainText('127.0.0.1:6001 · 未连接');

  const created = await hostByName(request, 'btn-tmp-a');
  expect(created, '新建主机应落库').toBeDefined();
  expect(created?.phase).toBe('DISCONNECTED');
  expect(created?.open).toBe(false);

  const tempRow = hostRow(page, 'btn-tmp-a');
  await expect(tempRow).toBeVisible();
  await expect(tempRow.getByLabel('btn-tmp-a 的区域')).toHaveValue('BTN 临时区');
  await expect(tempRow.getByRole('button', { name: '连接', exact: true })).toBeVisible();
  await expect(tempRow).toContainText('未连接');

  /* 区域筛选：新区域只剩这一台，切回全部区域恢复 */
  const regionFilter = panel.getByLabel('按区域筛选主机');
  await expect(regionFilter.locator('option', { hasText: 'BTN 临时区' })).toHaveCount(1);
  await regionFilter.selectOption('BTN 临时区');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(tempRow).toBeVisible();
  await regionFilter.selectOption('');
  await expect(panel.locator('tbody tr').filter({ hasText: HOST_NAME }).first()).toBeVisible();

  /* 行删除：取消保留，确认删除并从后端消失 */
  await tempRow.getByRole('button', { name: '删除', exact: true }).click();
  let confirm = page.getByRole('dialog');
  await expect(confirm).toContainText('确定删除主机「btn-tmp-a」');
  await confirm.getByRole('button', { name: '取消' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(tempRow).toBeVisible();
  expect(await hostByName(request, 'btn-tmp-a')).toBeDefined();

  await tempRow.getByRole('button', { name: '删除', exact: true }).click();
  confirm = page.getByRole('dialog');
  await confirm.locator('.modal-foot').getByRole('button', { name: '删除' }).click();
  await expect(page.locator('.toast').last()).toContainText('已删除 1 台主机');
  await expect(tempRow).toHaveCount(0);
  await expect.poll(async () => (await hostByName(request, 'btn-tmp-a')) === undefined).toBe(true);
});

test('A2b 主机清单：立即连接开启指向不可达端口时给出错误，取消后可清理失败实例', async ({ page, request }) => {
  test.setTimeout(45_000);
  const panel = await openHostList(page);
  await panel.getByRole('button', { name: '＋ 新建主机' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('立即连接')).toBeChecked();
  await dialog.getByLabel('主机名称').fill('btn-tmp-on');
  await dialog.getByLabel('端口', { exact: true }).fill('6291');
  await dialog.getByRole('button', { name: '创建' }).click();

  /* 端口没有监听：创建请求会先尝试建链，约 6 秒后返回失败（502 open-failed），
     本次创建整体回滚——弹框留着让用户改端口重试，清单里不留半成品 */
  await expect(dialog.getByRole('button', { name: '创建' })).toBeEnabled({ timeout: 15_000 });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('.inline-note.danger')).toBeVisible();
  await expect(panel.locator('.inline-note.danger')).toContainText(/502|open-failed|连接/);

  /* 连接失败即回滚：清单里不应留下同名实例，否则下次新建会被判重名卡住 */
  expect(await hostByName(request, 'btn-tmp-on'), '连接失败时不应留下实例').toBeUndefined();
});

test('A3 主机清单：表头排序、搜索、行内断开/连接、详情跳转与无导出/导入按钮', async ({ page, request }) => {
  /* 临时主机用于排序/搜索的确定性 */
  const a = await createTempHost(request, 'btn-tmp-sort-a', 6101, 21);
  const b = await createTempHost(request, 'btn-tmp-sort-b', 6102, 22);
  try {
    const panel = await openHostList(page);

    /* 主机清单不提供导出/导入 CSV */
    await expect(panel.getByRole('button', { name: '导出 CSV' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '导入 CSV' })).toHaveCount(0);

    const names = async (): Promise<string[]> =>
      (await panel.locator('tbody tr td:nth-child(3)').allTextContents()).map((text) => text.trim());
    const initial = await names();
    expect([...initial].sort()).toEqual(['btn-host', 'btn-tmp-sort-a', 'btn-tmp-sort-b']);

    /* 名称列三态：升序 → 降序 → 取消排序恢复原顺序 */
    const sortButton = panel.getByTitle('按「名称」排序');
    const nameHeader = panel.locator('thead th').filter({ hasText: '名称' });
    await sortButton.click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect.poll(names).toEqual(['btn-host', 'btn-tmp-sort-a', 'btn-tmp-sort-b']);
    await sortButton.click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    await expect.poll(names).toEqual(['btn-tmp-sort-b', 'btn-tmp-sort-a', 'btn-host']);
    await sortButton.click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
    await expect.poll(names).toEqual(initial);

    /* Device ID 列按数值排序：10 < 21 < 22 */
    const idSort = panel.getByTitle('按「Device ID」排序');
    await idSort.click();
    await expect.poll(names).toEqual(['btn-host', 'btn-tmp-sort-a', 'btn-tmp-sort-b']);
    await idSort.click();
    await expect.poll(names).toEqual(['btn-tmp-sort-b', 'btn-tmp-sort-a', 'btn-host']);
    await idSort.click();
    await expect.poll(names).toEqual(initial);

    /* 搜索：命中临时主机，支持 AND 多词；无命中出空态 */
    const search = panel.getByPlaceholder('搜索实例 id / 名称 / 目标');
    await search.fill('btn-tmp-sort');
    await expect(panel.locator('tbody tr')).toHaveCount(2);
    await search.fill('sort-b 127.0.0.1:6102');
    await expect(panel.locator('tbody tr')).toHaveCount(1);
    await expect(hostRow(page, 'btn-tmp-sort-b')).toBeVisible();
    await search.fill('zzz-no-such-host');
    await expect(panel.getByText(/没有匹配「zzz-no-such-host」的行/)).toBeVisible();
    await search.fill('');
    await expect(panel.locator('tbody tr')).toHaveCount(3);

    /* 行内断开/连接：作用于种子主机，按钮文案与后端相位同步变化。
     * 注：主机清单页没有轮询，SSE 相位事件会作废在途的列表刷新；若恰逢该竞态，
     * 界面会暂时保留旧 open 值，这里用顶栏「刷新」重新拉一次列表再断言，避免偶发卡死。 */
    const mainRow = hostRow(page, HOST_NAME);
    const refreshIfStale = async (expectedButton: '连接' | '断开') => {
      const target = mainRow.getByRole('button', { name: expectedButton, exact: true });
      try {
        await expect(target).toBeVisible({ timeout: 2_500 });
      } catch {
        await page.locator('.titlebar').getByRole('button', { name: '刷新', exact: true }).click();
      }
      await expect(target).toBeVisible({ timeout: 10_000 });
    };

    await mainRow.getByRole('button', { name: '断开', exact: true }).click();
    await waitHostPhase(request, hostId, 'DISCONNECTED');
    await refreshIfStale('连接');
    await expect(mainRow).toContainText('未连接');

    await mainRow.getByRole('button', { name: '连接', exact: true }).click();
    await waitHostPhase(request, hostId, 'CONNECTED');
    await refreshIfStale('断开');
    await expect(mainRow).toContainText('已连接');

    /* 详情：跳到该主机的运行区消息发送页 */
    await mainRow.getByRole('button', { name: '详情', exact: true }).click();
    await expect(page.locator(`.host-page[data-host="${hostId}"]`)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#/hosts/${hostId}/runtime/messages$`));
    await expect(page.locator('#panel-host-send')).toBeVisible();
  } finally {
    await deleteHostQuietly(request, a);
    await deleteHostQuietly(request, b);
  }
});

test('A4 主机清单：全选与批量连接/断开/删除（取消 / 确认）', async ({ page, request }) => {
  const a = await createTempHost(request, 'btn-tmp-batch-a', 6201, 31);
  const b = await createTempHost(request, 'btn-tmp-batch-b', 6202, 32);
  try {
    /* 让种子主机从未连接开始，批量连接只处理它（快速成功，不碰不可达端口） */
    await request.post(`/api/v2/hosts/${hostId}/disconnect`);
    await waitHostPhase(request, hostId, 'DISCONNECTED');

    const panel = await openHostList(page);
    const batchConnect = panel.getByRole('button', { name: '批量连接', exact: true });
    const batchDisconnect = panel.getByRole('button', { name: '批量断开', exact: true });
    const batchDelete = panel.getByRole('button', { name: '批量删除', exact: true });

    /* 未勾选时批量按钮全禁用 */
    await expect(batchConnect).toBeDisabled();
    await expect(batchDisconnect).toBeDisabled();
    await expect(batchDelete).toBeDisabled();

    /* 表头全选/清空 */
    const selectAll = panel.locator('thead').getByLabel('全选 / 清空');
    await selectAll.check();
    await expect(panel.locator('.table-selection')).toContainText('已选 3 台');
    await expect(batchConnect).toBeEnabled();
    await selectAll.uncheck();
    await expect(panel.locator('.table-selection')).toHaveCount(0);
    await expect(batchConnect).toBeDisabled();

    /* 只勾种子主机 → 批量连接成功并清空勾选 */
    await panel.getByLabel(`选择 ${hostId}`).check();
    await expect(panel.locator('.table-selection')).toContainText('已选 1 台');
    await batchConnect.click();
    await expect(page.locator('.toast').last()).toContainText('已连接 1 台主机');
    await waitHostPhase(request, hostId, 'CONNECTED');
    await expect(panel.locator('.table-selection')).toHaveCount(0);

    /* 已连接时再点批量连接：没有需要连接的主机，弹提示 */
    await panel.getByLabel(`选择 ${hostId}`).check();
    await batchConnect.click();
    await expect(page.locator('.toast').last()).toContainText('选中的主机没有需要连接的');
    await expect(panel.locator('.table-selection')).toContainText('已选 1 台');

    /* 再勾一台未连接主机 → 批量断开只处理在线的种子主机，随后勾选清空 */
    await panel.getByLabel(`选择 ${a}`).check();
    await expect(panel.locator('.table-selection')).toContainText('已选 2 台');
    await batchDisconnect.click();
    await expect(page.locator('.toast').last()).toContainText('已断开 1 台主机');
    await waitHostPhase(request, hostId, 'DISCONNECTED');
    await expect(panel.locator('.table-selection')).toHaveCount(0);

    /* 恢复种子主机在线（后面用例依赖） */
    await panel.getByRole('button', { name: '＋ 新建主机' }).waitFor();
    const mainRow = hostRow(page, HOST_NAME);
    await mainRow.getByRole('button', { name: '连接', exact: true }).click();
    await waitHostPhase(request, hostId, 'CONNECTED');

    /* 批量删除两台临时主机：先取消，确认后删除 */
    await panel.getByLabel(`选择 ${a}`).check();
    await panel.getByLabel(`选择 ${b}`).check();
    await expect(panel.locator('.table-selection')).toContainText('已选 2 台');
    await batchDelete.click();
    let confirm = page.getByRole('dialog');
    await expect(confirm).toContainText('确定删除选中的 2 台主机');
    await confirm.getByRole('button', { name: '取消' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(panel.getByLabel(`选择 ${a}`)).toBeChecked();
    expect(await hostByName(request, 'btn-tmp-batch-a')).toBeDefined();

    await batchDelete.click();
    confirm = page.getByRole('dialog');
    await confirm.locator('.modal-foot').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.toast').last()).toContainText('已删除 2 台主机');
    await expect(panel.locator('tbody tr')).toHaveCount(1);
    await expect.poll(async () => (await hostByName(request, 'btn-tmp-batch-a')) === undefined).toBe(true);
    await expect.poll(async () => (await hostByName(request, 'btn-tmp-batch-b')) === undefined).toBe(true);
  } finally {
    await deleteHostQuietly(request, a);
    await deleteHostQuietly(request, b);
    if ((await hostByName(request, HOST_NAME))?.open === false) {
      await request.post(`/api/v2/hosts/${hostId}/connect`);
    }
  }
});

/* ====================== B / C. 详情头部与配置区·概览 ====================== */

test('B1 主机详情头部：断开连接 → 连接，按钮文案与相位同步切换', async ({ page, request }) => {
  await page.goto(`/#/hosts/${hostId}/config/overview`);
  const hostPage = page.locator(`.host-page[data-host="${hostId}"]`);
  await expect(hostPage).toBeVisible();
  const bar = page.locator('.detail-bar');
  await expect(bar.locator('.endpoint-tag')).toContainText(`127.0.0.1:${DEVICE_PORT}`);
  await expect(bar.locator('.endpoint-tag')).toContainText(`| ${DEVICE_ID}`);

  await expect(bar.getByRole('button', { name: '断开连接', exact: true })).toBeVisible();
  await bar.getByRole('button', { name: '断开连接', exact: true }).click();
  await expect(bar.getByRole('button', { name: '连接', exact: true })).toBeVisible();
  await expect(bar.getByRole('button', { name: '断开连接', exact: true })).toHaveCount(0);
  await waitHostPhase(request, hostId, 'DISCONNECTED');

  await bar.getByRole('button', { name: '连接', exact: true }).click();
  await expect(bar.getByRole('button', { name: '断开连接', exact: true })).toBeVisible({ timeout: 15_000 });
  await waitHostPhase(request, hostId, 'CONNECTED');
});

test('C1 配置区·概览：字段回填、保存仅在有改动时可用、名称保存立即生效并可还原', async ({ page, request }) => {
  await gotoHostDetail(page, 'config', 'overview', 'panel-host-overview');
  const panel = page.locator('#panel-host-overview');

  /* 字段值来自当前主机 */
  await expect(panel.getByLabel('主机名称')).toHaveValue(HOST_NAME);
  await expect(panel.getByLabel('协议')).toHaveValue('hsms-ss');
  await expect(panel.getByLabel('目标地址')).toHaveValue('127.0.0.1');
  await expect(panel.getByLabel('端口', { exact: true })).toHaveValue(String(DEVICE_PORT));
  await expect(panel.getByLabel('Device ID')).toHaveValue(String(DEVICE_ID));

  const save = panel.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeDisabled();

  /* 非法端口 / 清空目标地址时禁用保存 */
  await panel.getByLabel('端口', { exact: true }).fill('0');
  await expect(save).toBeDisabled();
  await panel.getByLabel('端口', { exact: true }).fill('7000');
  await expect(save).toBeEnabled();
  await panel.getByLabel('目标地址').fill('');
  await expect(save).toBeDisabled();
  await panel.getByLabel('目标地址').fill('127.0.0.1');
  await panel.getByLabel('端口', { exact: true }).fill(String(DEVICE_PORT));
  await expect(save).toBeDisabled();

  /* 只改名称：保存后立即生效，不出现待生效横幅 */
  await panel.getByLabel('主机名称').fill('btn-host-renamed');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(panel.locator('.inline-note').first()).toContainText('名称已保存（立即生效，连接未中断）');
  await expect(save).toBeDisabled();
  await expect(page.locator('.pending-banner')).toHaveCount(0);
  await expect.poll(async () => (await listHosts(request)).find((host) => host.id === hostId)?.name)
    .toBe('btn-host-renamed');

  /* 改回原名称 */
  await panel.getByLabel('主机名称').fill(HOST_NAME);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(panel.locator('.inline-note').first()).toContainText('名称已保存（立即生效，连接未中断）');
  await expect.poll(async () => (await listHosts(request)).find((host) => host.id === hostId)?.name)
    .toBe(HOST_NAME);
  await expect(save).toBeDisabled();
});

test('C2 配置区·概览：修改目标保存出现待生效横幅，使设置生效重建链路并恢复原目标', async ({ page, request }) => {
  test.setTimeout(60_000);
  await gotoHostDetail(page, 'config', 'overview', 'panel-host-overview');
  const panel = page.locator('#panel-host-overview');
  const save = panel.getByRole('button', { name: '保存', exact: true });
  const banner = page.locator('.pending-banner.settings');

  await expect(banner).toHaveCount(0);

  /* 修改 Device ID 10 → 11：目标变化，保存后出现待生效横幅 */
  await panel.getByLabel('Device ID').fill('11');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(panel.locator('.inline-note').first()).toContainText('已保存；点「使设置生效」按新目标重建链路');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('待生效');
  await expect(banner.getByRole('button', { name: '使设置生效', exact: true })).toBeEnabled();
  await expect.poll(async () => {
    const host = await hostByName(request, HOST_NAME);
    return host === undefined ? -1 : host.settingRevision - host.appliedRevision;
  }).toBeGreaterThan(0);

  /* 横幅上的「使设置生效」：链路按新目标重建，横幅清除 */
  await banner.getByRole('button', { name: '使设置生效', exact: true }).click();
  await expect(panel.locator('.inline-note').first()).toContainText('设置已生效（链路已按新目标重建）');
  await expect(banner).toHaveCount(0);
  await expect.poll(async () => {
    const host = await hostByName(request, HOST_NAME);
    return host === undefined ? '' : `${host.deviceId}:${host.settingRevision === host.appliedRevision}`;
  }).toBe('11:true');
  await waitHostPhase(request, hostId, 'CONNECTED');

  /* 恢复原 Device ID 10：这次用详情头部的「使设置生效」按钮应用 */
  await panel.getByLabel('Device ID').fill(String(ORIGINAL_TARGET.deviceId));
  await expect(save).toBeEnabled();
  await save.click();
  await expect(banner).toBeVisible();
  await page.locator('.detail-bar').getByRole('button', { name: '使设置生效', exact: true }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(async () => {
    const host = await hostByName(request, HOST_NAME);
    return host === undefined ? '' : `${host.deviceId}:${host.settingRevision === host.appliedRevision}`;
  }).toBe(`${ORIGINAL_TARGET.deviceId}:true`);
  await waitHostPhase(request, hostId, 'CONNECTED');
  await expect(panel.getByLabel('Device ID')).toHaveValue(String(ORIGINAL_TARGET.deviceId));
});

/* ====================== D. 配置区·报文模板 ====================== */

test('D1 配置区·报文模板：分组筛选、搜索与详情弹窗（关闭 / 复制 / 编辑 / 填入运行区）', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await gotoHostDetail(page, 'config', 'presets', 'panel-host-presets');
  const panel = page.locator('#panel-host-presets');

  /* 内置 16 条模板；无自定义覆盖时不显示「恢复默认」 */
  await expect(panel.locator('tbody tr')).toHaveCount(16);
  await expect(panel.locator('tbody tr').first().locator('code')).toContainText('S1F1');
  await expect(panel.getByRole('button', { name: '恢复默认', exact: true })).toHaveCount(0);

  /* 分组筛选 */
  const groupSelect = panel.getByLabel('分组');
  await groupSelect.selectOption('查询');
  await expect(panel.locator('tbody tr')).toHaveCount(5);
  await expect(panel.locator('tbody tr').filter({ hasText: 'S1F3 读状态变量' })).toHaveCount(1);
  await expect(panel.locator('tbody tr').filter({ hasText: 'S1F1 在吗' })).toHaveCount(0);
  await groupSelect.selectOption('全部');
  await expect(panel.locator('tbody tr')).toHaveCount(16);

  /* 搜索：支持 SxFy/名称/描述，无命中出空态 */
  const search = panel.getByPlaceholder('筛选报文（SxFy / 名称 / 描述）');
  await search.fill('S1F13');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr').first()).toContainText('S1F13 建立通信');
  await search.fill('zzz-no-preset');
  await expect(panel.getByText(/没有匹配「zzz-no-preset」的行/)).toBeVisible();
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(16);

  /* 双击第一行打开详情弹窗：SML 正文 + 三个动作按钮 + 关闭按钮 */
  await panel.locator('tbody tr').first().dblclick();
  let dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading')).toContainText('S1F1 在吗 · → S1F2');
  await expect(dialog.locator('pre')).toContainText('S1F1 W');
  await expect(dialog.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '复制 SML', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '填入运行区发送', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeVisible();

  /* 复制 SML：写入剪贴板并给面板提示 */
  await dialog.getByRole('button', { name: '复制 SML', exact: true }).click();
  await expect(panel.locator('.inline-note').first()).toContainText('已复制「S1F1 在吗」的 SML');
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toBe('S1F1 W.');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  /* 详情弹窗里的「编辑」：切到编辑报文模板弹窗并回填字段，取消不改数据 */
  await panel.locator('tbody tr').first().dblclick();
  dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('编辑报文模板');
  const editDialog = page.getByRole('dialog');
  await expect(editDialog.getByLabel('名称', { exact: true })).toHaveValue('S1F1 在吗');
  await expect(editDialog.getByLabel('SML')).toHaveValue('S1F1 W.');
  await editDialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr').first()).toContainText('S1F1 在吗');

  /* 填入运行区发送：写入草稿并提示；切到运行区消息发送后 textarea 已带上该 SML */
  await panel.locator('tbody tr').first().dblclick();
  dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '填入运行区发送', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('.inline-note').first()).toContainText('已把「S1F1 在吗」填入运行区 · 消息发送');
  await openHostPageByTabs(page, 'runtime', 'messages', '消息发送', 'panel-host-send');
  await expect(page.locator('#panel-host-send').getByLabel('本主机 SML 报文内容')).toHaveValue('S1F1 W.');
});

test('D2 配置区·报文模板：新增（校验 / 取消 / 保存）、编辑、删除取消/确认与恢复默认', async ({ page }) => {
  test.setTimeout(60_000);
  await gotoHostDetail(page, 'config', 'presets', 'panel-host-presets');
  const panel = page.locator('#panel-host-presets');

  const openNew = async (): Promise<Locator> => {
    await panel.getByRole('button', { name: '新增', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('新增报文模板');
    return dialog;
  };
  const fillForm = async (dialog: Locator, name: string): Promise<void> => {
    await dialog.getByLabel('名称', { exact: true }).fill(name);
    await dialog.getByLabel('分组', { exact: true }).selectOption({ label: '查询' });
    await dialog.getByLabel('回复', { exact: true }).fill('S1F2');
    await dialog.getByLabel('描述', { exact: true }).fill('主机域按钮测试模板');
    await dialog.getByLabel('SML').fill('S1F1 W.');
  };

  /* 必填校验：名称与 SML 为空时保存被拦下并提示 */
  let dialog = await openNew();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('模板名称与 SML 正文不能为空');
  await expect(dialog).toBeVisible();
  /* 取消不落数据 */
  await fillForm(dialog, '临时模板A');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(16);

  /* 新增：保存后行出现，且「恢复默认」按钮出现 */
  dialog = await openNew();
  await fillForm(dialog, '临时模板A');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('.inline-note').first()).toContainText('已保存「临时模板A」');
  await expect(panel.locator('tbody tr')).toHaveCount(17);
  await expect(panel.locator('tbody tr').filter({ hasText: '临时模板A' })).toContainText('查询');
  await expect(panel.getByRole('button', { name: '恢复默认', exact: true })).toBeVisible();

  /* 编辑：改名 + 改 SML，原地更新而非新增一行 */
  await panel.locator('tbody tr').filter({ hasText: '临时模板A' }).getByRole('button', { name: '编辑', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('编辑报文模板');
  await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('临时模板A');
  await expect(dialog.getByLabel('回复', { exact: true })).toHaveValue('S1F2');
  await dialog.getByLabel('名称', { exact: true }).fill('临时模板B');
  await dialog.getByLabel('SML').fill('S2F17 W.');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(panel.locator('.inline-note').first()).toContainText('已保存「临时模板B」');
  await expect(panel.locator('tbody tr')).toHaveCount(17);
  await expect(panel.locator('tbody tr').filter({ hasText: '临时模板B' })).toContainText('S2F17');
  await expect(panel.locator('tbody tr').filter({ hasText: '临时模板A' })).toHaveCount(0);

  /* 删除：取消保留，确认后移除 */
  const customRow = panel.locator('tbody tr').filter({ hasText: '临时模板B' });
  await customRow.getByRole('button', { name: '删除', exact: true }).click();
  let confirm = page.getByRole('dialog');
  await expect(confirm).toContainText('删除报文模板');
  await expect(confirm).toContainText('删除「临时模板B」');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(panel.locator('tbody tr').filter({ hasText: '临时模板B' })).toHaveCount(1);
  await customRow.getByRole('button', { name: '删除', exact: true }).click();
  confirm = page.getByRole('dialog');
  await confirm.locator('.modal-foot').getByRole('button', { name: '删除', exact: true }).click();
  await expect(panel.locator('.inline-note').first()).toContainText('已删除「临时模板B」');
  await expect(panel.locator('tbody tr')).toHaveCount(16);

  /* 删除内置模板后可用「恢复默认」找回 */
  await panel.locator('tbody tr').filter({ hasText: 'S1F1 在吗' }).getByRole('button', { name: '删除', exact: true }).click();
  confirm = page.getByRole('dialog');
  await expect(confirm).toContainText('内置模板可用「恢复默认」找回');
  await confirm.locator('.modal-foot').getByRole('button', { name: '删除', exact: true }).click();
  await expect(panel.locator('tbody tr')).toHaveCount(15);
  await expect(panel.locator('tbody tr').filter({ hasText: 'S1F1 在吗' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '恢复默认', exact: true })).toBeVisible();

  /* 恢复默认：取消保留当前覆盖；确认后清空覆盖恢复 16 条内置 */
  await panel.getByRole('button', { name: '恢复默认', exact: true }).click();
  confirm = page.getByRole('dialog');
  await expect(confirm).toContainText('恢复内置模板？');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(15);

  await panel.getByRole('button', { name: '恢复默认', exact: true }).click();
  confirm = page.getByRole('dialog');
  await confirm.locator('.modal-foot').getByRole('button', { name: '恢复默认', exact: true }).click();
  await expect(panel.locator('.inline-note').first()).toContainText('已恢复默认模板');
  await expect(panel.locator('tbody tr')).toHaveCount(16);
  await expect(panel.locator('tbody tr').filter({ hasText: 'S1F1 在吗' })).toHaveCount(1);
  await expect(panel.getByRole('button', { name: '恢复默认', exact: true })).toHaveCount(0);
});

/* ================= E / F. 配置区·Trace 设置 与 采集设置 ================= */

async function tracePlansFromApi(request: APIRequestContext): Promise<Array<{ id: string; name: string; trid: number; totsmp: number }>> {
  return await (await request.get(`/api/v2/hosts/${hostId}/plans?kind=trace`)).json() as Array<{
    id: string; name: string; trid: number; totsmp: number;
  }>;
}

async function collectPlansFromApi(request: APIRequestContext): Promise<Array<{ id: string; name: string; intervalMs: string }>> {
  return await (await request.get(`/api/v2/hosts/${hostId}/plans?kind=collect`)).json() as Array<{
    id: string; name: string; intervalMs: string;
  }>;
}

test('E1 配置区·Trace 设置：空态、新增（取消 / Esc / 保存）、搜索、编辑、导出 CSV 与删除', async ({ page, request }) => {
  test.setTimeout(60_000);
  await clearHostPlans(request, 'trace');
  await disableFilePicker(page);
  await gotoHostDetail(page, 'config', 'trace', 'panel-host-trace');
  const panel = page.locator('#panel-host-trace');
  await expect(panel.getByText('还没有保存的 Trace 方案')).toBeVisible();
  await expect(panel.getByRole('button', { name: '新增方案', exact: true })).toBeVisible();

  const openTraceModal = async (): Promise<Locator> => {
    await panel.getByRole('button', { name: '新增方案', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('新增 Trace 方案');
    return dialog;
  };

  /* Esc 关闭 / 取消按钮关闭，均不产生方案 */
  let dialog = await openTraceModal();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  dialog = await openTraceModal();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await tracePlansFromApi(request)).toEqual([]);

  /* 默认字段 + 留空自动命名保存 */
  dialog = await openTraceModal();
  await expect(dialog.getByLabel('方案名称（留空自动生成）')).toHaveValue('');
  await expect(dialog.getByLabel('TRID')).toHaveValue('1');
  await expect(dialog.getByLabel('采样周期 ms')).toHaveValue('1000');
  await expect(dialog.getByLabel('总样本数')).toHaveValue('100');
  await expect(dialog.getByLabel('每条样本数')).toHaveValue('1');
  await expect(dialog.getByLabel('采集变量(SVID，逗号/空格分隔)')).toHaveValue('1001, 1003');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr')).toContainText('TRID 1 · 1000ms');
  await expect.poll(async () => (await tracePlansFromApi(request)).map((plan) => plan.name)).toEqual(['TRID 1 · 1000ms']);

  /* 新增第二条：填全部字段后保存 */
  dialog = await openTraceModal();
  await dialog.getByLabel('方案名称（留空自动生成）').fill('临时Trace方案');
  await dialog.getByLabel('TRID').fill('2');
  await dialog.getByLabel('采样周期 ms').fill('2000');
  await dialog.getByLabel('总样本数').fill('10');
  await dialog.getByLabel('每条样本数').fill('1');
  await dialog.getByLabel('采集变量(SVID，逗号/空格分隔)').fill('1001, 1003, 1005');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  const secondRow = panel.locator('tbody tr').filter({ hasText: '临时Trace方案' });
  await expect(secondRow).toContainText('2000ms');
  await expect(secondRow).toContainText('1001, 1003, 1005');
  await expect.poll(async () => (await tracePlansFromApi(request)).map((plan) => plan.name))
    .toEqual(['TRID 1 · 1000ms', '临时Trace方案']);

  /* 搜索：命中与空态 */
  const search = panel.getByPlaceholder('搜索方案 / TRID / SVID');
  await search.fill('临时Trace');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr')).toContainText('临时Trace方案');
  await search.fill('zzz-no-trace');
  await expect(panel.getByText(/没有匹配「zzz-no-trace」的行/)).toBeVisible();
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(2);

  /* 导出 CSV：触发下载且文件名带 config 模式 */
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: '导出 CSV', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('trace-plans-config.csv');

  /* 编辑：改名 + 改总样本数，保存后原地更新（后端同一条记录） */
  const beforeEdit = await tracePlansFromApi(request);
  const secondId = beforeEdit.find((plan) => plan.name === '临时Trace方案')?.id ?? '';
  await secondRow.getByRole('button', { name: '编辑', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('编辑 Trace 方案');
  await expect(dialog.getByLabel('方案名称（留空自动生成）')).toHaveValue('临时Trace方案');
  await expect(dialog.getByLabel('TRID')).toHaveValue('2');
  await dialog.getByLabel('方案名称（留空自动生成）').fill('改名Trace方案');
  await dialog.getByLabel('总样本数').fill('20');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  const renamedRow = panel.locator('tbody tr').filter({ hasText: '改名Trace方案' });
  await expect(renamedRow).toContainText('20');
  await expect(panel.locator('tbody tr').filter({ hasText: '临时Trace方案' })).toHaveCount(0);
  await expect.poll(async () => {
    const list = await tracePlansFromApi(request);
    const hit = list.find((plan) => plan.id === secondId);
    return `${list.length}:${hit?.name}:${hit?.totsmp}`;
  }).toBe('2:改名Trace方案:20');

  /* 再次打开编辑：字段回填已保存的新值，取消不产生副作用 */
  await renamedRow.getByRole('button', { name: '编辑', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('方案名称（留空自动生成）')).toHaveValue('改名Trace方案');
  await expect(dialog.getByLabel('总样本数')).toHaveValue('20');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  /* 删除：配置区直接删除（无确认弹窗），后端同步删除 */
  await renamedRow.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect.poll(async () => (await tracePlansFromApi(request)).map((plan) => plan.name)).toEqual(['TRID 1 · 1000ms']);

  await panel.locator('tbody tr').filter({ hasText: 'TRID 1 · 1000ms' }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(panel.locator('tbody tr')).toHaveCount(0);
  await expect(panel.getByText('还没有保存的 Trace 方案')).toBeVisible();
  await expect.poll(async () => (await tracePlansFromApi(request)).length).toBe(0);
});

test('E2 配置区·采集设置：空态、新增（校验默认值 / 取消 / 保存）、搜索、编辑、导出 CSV 与删除', async ({ page, request }) => {
  test.setTimeout(60_000);
  await clearHostPlans(request, 'collect');
  await disableFilePicker(page);
  await gotoHostDetail(page, 'config', 'collect', 'panel-host-collect');
  const panel = page.locator('#panel-host-collect');
  await expect(panel.getByText('还没有保存的采集配置')).toBeVisible();
  await expect(panel.getByRole('button', { name: '新增配置', exact: true })).toBeVisible();

  const openCollectModal = async (): Promise<Locator> => {
    await panel.getByRole('button', { name: '新增配置', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('新增采集配置');
    return dialog;
  };

  /* 默认字段 + 本机目录不可用时回退手动输入；取消不产生配置 */
  let dialog = await openCollectModal();
  await expect(dialog.getByText('无法读取本机设备目录，改为手动输入')).toBeVisible();
  await expect(dialog.getByLabel('配置名称（留空自动生成）')).toHaveValue('');
  await expect(dialog.getByLabel('启动 CEID')).toHaveValue('2001');
  await expect(dialog.getByLabel('停止 CEID')).toHaveValue('2002');
  await expect(dialog.getByLabel('周期 ms')).toHaveValue('1000');
  await expect(dialog.getByLabel('采集变量(SVID，逗号/空格分隔)')).toHaveValue('1001, 1003');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await collectPlansFromApi(request)).toEqual([]);

  /* 新增第一条：填名称与周期后保存 */
  dialog = await openCollectModal();
  await dialog.getByLabel('配置名称（留空自动生成）').fill('临时采集配置');
  await dialog.getByLabel('周期 ms').fill('500');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr')).toContainText('临时采集配置');
  await expect(panel.locator('tbody tr')).toContainText('500ms');
  await expect.poll(async () => (await collectPlansFromApi(request)).map((plan) => plan.name)).toEqual(['临时采集配置']);

  /* 留空名称自动命名保存 */
  dialog = await openCollectModal();
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  await expect(panel.locator('tbody tr').filter({ hasText: 'CEID 2001 · 1000ms' })).toHaveCount(1);
  await expect.poll(async () => (await collectPlansFromApi(request)).map((plan) => plan.name))
    .toEqual(['临时采集配置', 'CEID 2001 · 1000ms']);

  /* 搜索 */
  const search = panel.getByPlaceholder('搜索配置 / CEID / SVID');
  await search.fill('临时采集');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr')).toContainText('临时采集配置');
  await search.fill('zzz-no-collect');
  await expect(panel.getByText(/没有匹配「zzz-no-collect」的行/)).toBeVisible();
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(2);

  /* 导出 CSV（config 模式） */
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: '导出 CSV', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('collect-plans-config.csv');

  /* 编辑：改名 + 改周期，同一记录更新 */
  const beforeEdit = await collectPlansFromApi(request);
  const firstId = beforeEdit.find((plan) => plan.name === '临时采集配置')?.id ?? '';
  await panel.locator('tbody tr').filter({ hasText: '临时采集配置' }).getByRole('button', { name: '编辑', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('编辑采集配置');
  await expect(dialog.getByLabel('配置名称（留空自动生成）')).toHaveValue('临时采集配置');
  await dialog.getByLabel('配置名称（留空自动生成）').fill('改名采集配置');
  await dialog.getByLabel('周期 ms').fill('800');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(panel.locator('tbody tr').filter({ hasText: '改名采集配置' })).toContainText('800ms');
  await expect(panel.locator('tbody tr').filter({ hasText: '临时采集配置' })).toHaveCount(0);
  await expect.poll(async () => {
    const list = await collectPlansFromApi(request);
    const hit = list.find((plan) => plan.id === firstId);
    return `${list.length}:${hit?.name}:${hit?.intervalMs}`;
  }).toBe('2:改名采集配置:800');

  /* 删除：配置区直接删除（无确认），后端同步删除 */
  const firstRow = panel.locator('tbody tr').filter({ hasText: '改名采集配置' });
  await firstRow.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect.poll(async () => (await collectPlansFromApi(request)).map((plan) => plan.name)).toEqual(['CEID 2001 · 1000ms']);

  await panel.locator('tbody tr').filter({ hasText: 'CEID 2001 · 1000ms' }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(panel.locator('tbody tr')).toHaveCount(0);
  await expect(panel.getByText('还没有保存的采集配置')).toBeVisible();
  await expect.poll(async () => (await collectPlansFromApi(request)).length).toBe(0);
});

/* ================= G. 运行区·消息发送 ================= */

test('G1 运行区·消息发送：六个预设填入 SML、空草稿禁用发送、真实发送并展示回复', async ({ page, request }) => {
  test.setTimeout(60_000);
  await ensureDeviceOnline(request);
  await gotoHostDetail(page, 'runtime', 'messages', 'panel-host-send');
  const panel = page.locator('#panel-host-send');
  const textarea = panel.getByLabel('本主机 SML 报文内容');
  const send = panel.getByRole('button', { name: '发送', exact: true });

  /* 默认草稿 S1F13 W */
  await expect(textarea).toHaveValue('S1F13 W');

  /* 六个常用预设按钮：逐个点击，SML 编辑器换成对应正文 */
  const presets: ReadonlyArray<[string, string]> = [
    ['S1F1 在吗', 'S1F1 W.'],
    ['S1F13 建立通信', 'S1F13 W.'],
    ['S1F17 上线', 'S1F17 W.'],
    ['S1F15 下线', 'S1F15 W.'],
    ['S1F3 读状态变量', 'S1F3 W\n<L\n  <U4 1001>\n  <U4 1003>\n>.'],
    ['S2F23 开始 Trace', 'S2F23 W\n<L\n  <U4 1>\n  <A "000001">\n  <U4 100>\n  <U4 1>\n  <L\n    <U4 1001>\n    <U4 1003>\n  >\n>.'],
  ];
  await expect(panel.locator('.preview-controls button')).toHaveCount(presets.length);
  for (const [label, sml] of presets) {
    await panel.locator('.preview-controls').getByRole('button', { name: label, exact: true }).click();
    await expect(textarea).toHaveValue(sml);
  }

  /* 空白草稿（仅有空格）：发送禁用；填入内容后启用 */
  await textarea.fill('   ');
  await expect(send).toBeDisabled();
  await textarea.fill('S1F13 W.');
  await expect(send).toBeEnabled();
  await send.click();
  await expect(panel.locator('.sml-result')).toContainText(`发送 ${hostId}  S1F13 W`);
  await expect(panel.locator('.sml-result')).toContainText('回复 S1F14');

  /* 上线 + 读状态变量：均能拿到真实回复 */
  await panel.locator('.preview-controls').getByRole('button', { name: 'S1F17 上线', exact: true }).click();
  await send.click();
  await expect(panel.locator('.sml-result')).toContainText(`发送 ${hostId}  S1F17 W`);
  await expect(panel.locator('.sml-result')).toContainText('回复 S1F18');

  await panel.locator('.preview-controls').getByRole('button', { name: 'S1F3 读状态变量', exact: true }).click();
  await send.click();
  await expect(panel.locator('.sml-result')).toContainText(`发送 ${hostId}  S1F3 W`);
  await expect(panel.locator('.sml-result')).toContainText('回复 S1F4');

  /* 清空草稿后刷新页面：空草稿原样保留，不回退成默认 S1F13 W */
  await textarea.fill('');
  await page.reload();
  await gotoHostDetail(page, 'runtime', 'messages', 'panel-host-send');
  await expect(panel.getByLabel('本主机 SML 报文内容')).toHaveValue('');
  await expect(panel.getByRole('button', { name: '发送', exact: true })).toBeDisabled();
});

/* ================= H. 运行区·Trace 采集 与 数据采集 ================= */

test('H1 运行区·Trace 采集：空态跳转配置区、创建方案后启动/停止、查看曲线、全选批量与导出', async ({ page, request }) => {
  test.setTimeout(60_000);
  await clearHostPlans(request, 'trace');
  await disableFilePicker(page);
  await ensureDeviceOnline(request);
  await gotoHostDetail(page, 'runtime', 'trace', 'panel-host-trace');
  let panel = page.locator('#panel-host-trace');

  /* 空态：文案 + 「去配置区新增」跳到配置区 Trace 设置 */
  await expect(panel.getByText('还没有 Trace 方案')).toBeVisible();
  await panel.getByRole('button', { name: '去配置区新增', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/hosts/${hostId}/config/trace$`));
  await expect(page.locator('.subtabs').getByRole('tab', { name: 'Trace 设置', exact: true })).toHaveAttribute('aria-selected', 'true');
  panel = page.locator('#panel-host-trace');
  await expect(panel.getByRole('button', { name: '新增方案', exact: true })).toBeVisible();

  /* 在配置区新增一条方案，落库后再切回运行区 */
  await panel.getByRole('button', { name: '新增方案', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('新增 Trace 方案');
  await dialog.getByLabel('方案名称（留空自动生成）').fill('运行Trace方案');
  await dialog.getByLabel('TRID').fill('3');
  await dialog.getByLabel('总样本数').fill('100');
  await dialog.getByLabel('采集变量(SVID，逗号/空格分隔)').fill('1001, 1003');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await tracePlansFromApi(request)).map((plan) => plan.name)).toEqual(['运行Trace方案']);

  await openHostPageByTabs(page, 'runtime', 'trace', 'Trace 采集', 'panel-host-trace');
  panel = page.locator('#panel-host-trace');
  const row = panel.locator('tbody tr').filter({ hasText: '运行Trace方案' });
  await expect(row).toBeVisible();
  await expect(row.locator('td').nth(3)).toContainText('3');

  /* 搜索 */
  const search = panel.getByPlaceholder('搜索方案 / TRID / SVID');
  await search.fill('运行Trace');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await search.fill('zzz-no-runtime-trace');
  await expect(panel.getByText(/没有匹配「zzz-no-runtime-trace」的行/)).toBeVisible();
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(1);

  /* 导出 CSV（runtime 模式） */
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: '导出 CSV', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('trace-plans-runtime.csv');

  /* 全选与批量按钮：未选禁用，选中后可用 */
  const selectAll = panel.getByLabel('全选方案');
  const batchStart = panel.getByRole('button', { name: '批量启动', exact: true });
  const batchStop = panel.getByRole('button', { name: '批量停止', exact: true });
  await expect(panel.getByText('已选 0 条')).toBeVisible();
  await expect(batchStart).toBeDisabled();
  await expect(batchStop).toBeDisabled();
  await selectAll.check();
  await expect(panel.getByText('已选 1 条')).toBeVisible();
  await expect(batchStart).toBeEnabled();
  await expect(batchStop).toBeEnabled();

  /* 行内启动：下发 S2F23 后按钮变「停止」、状态变「采集中」 */
  await row.getByRole('button', { name: '启动', exact: true }).click();
  await expect(row.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await expect(row).toContainText('采集中');

  /* 查看曲线：弹窗打开，等待 S6F1 到达后出现图表；Esc / 关闭按钮可关 */
  await row.getByRole('button', { name: '查看曲线', exact: true }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('查看曲线 · 运行Trace方案');
  await expect(dialog).toContainText('TRID 3');
  await expect(dialog.locator('.collector-charts')).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  /* 批量启动（已采集中 → 跳过）与批量停止（成功停止） */
  await batchStart.click();
  await expect(panel.getByText('成功 0 / 跳过 1 / 失败 0')).toBeVisible();
  await expect(row.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await batchStop.click();
  await expect(panel.getByText('成功 1 / 跳过 0 / 失败 0')).toBeVisible();
  await expect(row.getByRole('button', { name: '启动', exact: true })).toBeVisible();
  /* 已停止时批量启动重新开始，再次批量停止 */
  await batchStart.click();
  await expect(panel.getByText('成功 1 / 跳过 0 / 失败 0')).toBeVisible();
  await expect(row.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await batchStop.click();
  await expect(row.getByRole('button', { name: '启动', exact: true })).toBeVisible();

  /* 行内再次启动后手动停止 */
  await row.getByRole('button', { name: '启动', exact: true }).click();
  await expect(row.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await row.getByRole('button', { name: '停止', exact: true }).click();
  await expect(row.getByRole('button', { name: '启动', exact: true })).toBeVisible();

  /* 清理本用例创建的 Trace 方案 */
  await clearHostPlans(request, 'trace');
});

test('H2 运行区·数据采集：空态跳转配置区、创建配置后启停、查看曲线、全选批量与导出', async ({ page, request }) => {
  test.setTimeout(60_000);
  await clearHostPlans(request, 'collect');
  await disableFilePicker(page);
  await ensureDeviceOnline(request);
  await gotoHostDetail(page, 'runtime', 'collect', 'panel-host-collect');
  let panel = page.locator('#panel-host-collect');

  /* 空态：文案 + 「去配置区新增」跳到配置区采集设置 */
  await expect(panel.getByText('还没有采集配置')).toBeVisible();
  await panel.getByRole('button', { name: '去配置区新增', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/hosts/${hostId}/config/collect$`));
  await expect(page.locator('.subtabs').getByRole('tab', { name: '采集设置', exact: true })).toHaveAttribute('aria-selected', 'true');
  panel = page.locator('#panel-host-collect');
  await expect(panel.getByRole('button', { name: '新增配置', exact: true })).toBeVisible();

  /* 配置区新增两条配置并等待落库 */
  for (const [name, interval] of [['运行采集A', '500'], ['运行采集B', '1000']] as const) {
    await panel.getByRole('button', { name: '新增配置', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('新增采集配置');
    await dialog.getByLabel('配置名称（留空自动生成）').fill(name);
    await dialog.getByLabel('周期 ms').fill(interval);
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await expect.poll(async () => (await collectPlansFromApi(request)).map((plan) => plan.name))
    .toEqual(['运行采集A', '运行采集B']);

  await openHostPageByTabs(page, 'runtime', 'collect', '数据采集', 'panel-host-collect');
  panel = page.locator('#panel-host-collect');
  const rowA = panel.locator('tbody tr').filter({ hasText: '运行采集A' });
  const rowB = panel.locator('tbody tr').filter({ hasText: '运行采集B' });
  await expect(rowA).toBeVisible();
  await expect(rowB).toBeVisible();

  /* 搜索 */
  const search = panel.getByPlaceholder('搜索配置 / CEID / SVID');
  await search.fill('运行采集A');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await search.fill('zzz-no-runtime-collect');
  await expect(panel.getByText(/没有匹配「zzz-no-runtime-collect」的行/)).toBeVisible();
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(2);

  /* 导出 CSV（runtime 模式） */
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: '导出 CSV', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('collect-plans-runtime.csv');

  /* 全选采集配置与批量按钮初始状态 */
  const selectAll = panel.getByLabel('全选采集配置');
  const batchStart = panel.getByRole('button', { name: '批量启动', exact: true });
  const batchStop = panel.getByRole('button', { name: '批量停止', exact: true });
  await expect(panel.locator('.table-selection')).toContainText('已选 0 条');
  await expect(batchStart).toBeDisabled();
  await expect(batchStop).toBeDisabled();
  await selectAll.check();
  await expect(panel.locator('.table-selection')).toContainText('已选 2 条');
  await expect(batchStart).toBeEnabled();
  await expect(batchStop).toBeEnabled();
  await selectAll.uncheck();
  await expect(panel.locator('.table-selection')).toContainText('已选 0 条');

  /* 行内启动：下发配置后进入「待命」，按钮变「停止」 */
  await rowA.getByRole('button', { name: '启动', exact: true }).click();
  await expect(rowA.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await expect(rowA).toContainText('待命');
  await expect(panel.getByText(/待命 1 份/)).toBeVisible();

  /* 查看曲线弹窗：可打开与关闭 */
  await rowA.getByRole('button', { name: '查看曲线', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('查看曲线 · 运行采集A');
  await expect(dialog).toContainText(/启动 CEID 2001 \/ 停止 CEID 2002|还没有该配置的采集数据/);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  /* 行内停止 */
  await rowA.getByRole('button', { name: '停止', exact: true }).click();
  await expect(rowA.getByRole('button', { name: '启动', exact: true })).toBeVisible();

  /* 全选 → 批量启动：A 未启动成功、B 成功；随后批量停止两份都停 */
  await selectAll.check();
  await expect(panel.locator('.table-selection')).toContainText('已选 2 条');
  await batchStart.click();
  await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 2 条 / 跳过 0 条 / 失败 0 条');
  await expect(rowA.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await expect(rowB.getByRole('button', { name: '停止', exact: true })).toBeVisible();

  await batchStart.click();
  await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 0 条 / 跳过 2 条 / 失败 0 条');
  await batchStop.click();
  await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 2 条 / 跳过 0 条 / 失败 0 条');
  await expect(rowA.getByRole('button', { name: '启动', exact: true })).toBeVisible();
  await expect(rowB.getByRole('button', { name: '启动', exact: true })).toBeVisible();

  await batchStop.click();
  await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 0 条 / 跳过 2 条 / 失败 0 条');

  /* 清理本用例创建的采集配置 */
  await clearHostPlans(request, 'collect');
});

/* ================= I. 组合与错误路径 ================= */

test('I1 组合：断开后发送不可用（报错路径），重新连接后恢复发送并得到回复', async ({ page, request }) => {
  test.setTimeout(45_000);
  await ensureDeviceOnline(request);
  await gotoHostDetail(page, 'runtime', 'messages', 'panel-host-send');
  const panel = page.locator('#panel-host-send');
  const textarea = panel.getByLabel('本主机 SML 报文内容');
  const send = panel.getByRole('button', { name: '发送', exact: true });

  await textarea.fill('S1F1 W.');
  await expect(send).toBeEnabled();

  /* 页面仍以为在线时从后端断开：点「发送」应拿到失败提示，而不是静默成功 */
  const disconnect = await request.post(`/api/v2/hosts/${hostId}/disconnect`);
  expect(disconnect.ok()).toBeTruthy();
  await send.click();
  await expect(panel.locator('.inline-note.danger')).toBeVisible();

  /* 页签轮询到未连接：出现引导提示且发送按钮禁用 */
  await expect(panel.getByText('主机未连接：到主机清单点「连接」，连上设备后这里才能发送报文。')).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(page.locator('.detail-bar').getByRole('button', { name: '连接', exact: true })).toBeVisible();

  /* 从头部重新连接：提示消失，发送恢复并收到 S1F2 回复 */
  await page.locator('.detail-bar').getByRole('button', { name: '连接', exact: true }).click();
  await expect(page.locator('.detail-bar').getByRole('button', { name: '断开连接', exact: true })).toBeVisible({ timeout: 15_000 });
  await waitHostPhase(request, hostId, 'CONNECTED');
  await expect(panel.getByText('主机未连接：到主机清单点「连接」，连上设备后这里才能发送报文。')).toHaveCount(0);
  await expect(send).toBeEnabled();
  await send.click();
  await expect(panel.locator('.sml-result')).toContainText(`发送 ${hostId}  S1F1 W`);
  await expect(panel.locator('.sml-result')).toContainText('回复 S1F2');
});

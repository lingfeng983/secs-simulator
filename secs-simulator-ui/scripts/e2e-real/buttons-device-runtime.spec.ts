import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

test.skip(process.env.E2E_REAL_URL === undefined, '需要 E2E_REAL_URL 指向真实 secs-sim');

/**
 * 运行区五页（事件执行 / 工艺周期 / 消息发送 / 报警风暴 / 临时改动）与
 * 工作台设备清单的按钮级 E2E：每个可见按钮都真点一次，并断言可观察结果
 * （弹框、toast、表格行、后端状态）。
 *
 * <p>种子设备由 beforeAll 通过真实 API 创建，afterAll 清理；用例内部建立自己
 * 需要的在线/离线与临态，避免依赖用例顺序。</p>
 */

interface SessionSummary {
  id: string;
  config?: string;
  device: string;
  state: string;
  controlState?: string;
}

interface RegionsSnapshot {
  names: string[];
  devices: Record<string, string>;
  hosts: Record<string, string>;
}

interface HostSummary {
  id: string;
  hostId?: string;
  name: string;
  phase: string;
}

type JsonObject = Record<string, any>;

const MAIN_CONFIG = 'btn-run.json';
const SECOND_CONFIG = 'btn-run2.json';
const HOST_NAME = 'btn-run-host';
const MAIN_PORT = 5632;
const SECOND_PORT = 5633;
const TEST_REGION = 'BTN-ZONE';
const PLAN_IDS = ['pl-periodic', 'pl-overheat', 'pl-after', 'pl-ch2'] as const;

let mainSessionId = '';
let secondSessionId = '';
let hostId = '';
let regionsSnapshot: RegionsSnapshot = { names: ['Default'], devices: {}, hosts: {} };

/* ─────────────────────────── 公共 API 辅助 ─────────────────────────── */

async function getJson<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(path);
  expect(response.ok(), `GET ${path} 失败：HTTP ${response.status()}`).toBeTruthy();
  return (await response.json()) as T;
}

/** 属于本用例自己创建的设备配置（含遗留清理，不触碰其它设备）。 */
function isOwnConfigName(name: string): boolean {
  return name === MAIN_CONFIG
    || name === SECOND_CONFIG
    || name.startsWith('btnnew')
    || name.startsWith('btnbatch')
    || name === 'btnimp.json';
}

async function deleteMatchingDevices(
  request: APIRequestContext,
  match: (name: string) => boolean,
): Promise<void> {
  const sessionsResponse = await request.get('/api/v1/sessions');
  if (sessionsResponse.ok()) {
    const body = (await sessionsResponse.json()) as { sessions?: SessionSummary[] };
    for (const session of body.sessions ?? []) {
      if (session.config !== undefined && match(session.config)) {
        await request.delete(`/api/v1/sessions/${encodeURIComponent(session.id)}`).catch(() => undefined);
      }
    }
  }
  const configsResponse = await request.get('/api/v1/configs');
  if (configsResponse.ok()) {
    const body = (await configsResponse.json()) as { configs?: { name: string }[] };
    for (const config of body.configs ?? []) {
      if (match(config.name)) {
        await request.delete(`/api/v1/configs/${encodeURIComponent(config.name)}`).catch(() => undefined);
      }
    }
  }
}

async function waitNoMatchingDevices(
  request: APIRequestContext,
  match: (name: string) => boolean,
): Promise<void> {
  await expect.poll(async () => {
    const configs = (await getJson<{ configs?: { name: string }[] }>(request, '/api/v1/configs')).configs ?? [];
    const sessions = (await getJson<{ sessions?: SessionSummary[] }>(request, '/api/v1/sessions')).sessions ?? [];
    return configs.some((item) => match(item.name))
      || sessions.some((item) => item.config !== undefined && match(item.config));
  }, { timeout: 10_000 }).toBe(false);
}

async function readRegions(request: APIRequestContext): Promise<RegionsSnapshot> {
  const body = await getJson<Partial<RegionsSnapshot>>(request, '/api/v1/ui/regions');
  return {
    names: body.names ?? ['Default'],
    devices: body.devices ?? {},
    hosts: body.hosts ?? {},
  };
}

async function restoreRegions(request: APIRequestContext, snapshot: RegionsSnapshot): Promise<void> {
  const response = await request.put('/api/v1/ui/regions', { data: snapshot });
  expect(response.ok(), `恢复区域分组失败：HTTP ${response.status()}`).toBeTruthy();
}

async function getSessionById(
  request: APIRequestContext,
  sessionId: string,
): Promise<SessionSummary | undefined> {
  const body = await getJson<{ sessions?: SessionSummary[] }>(request, '/api/v1/sessions');
  return (body.sessions ?? []).find((item) => item.id === sessionId);
}

/** 设备已有主机链路：离线 = COMMUNICATING（页面显示「离线」），在线 = ONLINE。 */
async function ensureOnline(request: APIRequestContext): Promise<void> {
  const current = await getSessionById(request, mainSessionId);
  expect(current, '主设备会话必须存在').toBeDefined();
  if (current?.controlState !== 'ONLINE') {
    const response = await request.post(`/api/v2/devices/${encodeURIComponent(mainSessionId)}/link/online`, { data: {} });
    expect(response.ok(), `上线失败：HTTP ${response.status()}`).toBeTruthy();
  }
  await expect.poll(async () => (await getSessionById(request, mainSessionId))?.controlState, {
    timeout: 10_000,
  }).toBe('ONLINE');
}

/**
 * 重新让主机的 HSMS 链路建起来：删旧主机再建一台同名主机，等 CONNECTED。
 * 这样设备的 controlState 会回到 COMMUNICATING（页面显示「离线」且带「上线」按钮）。
 */
async function reconnectHost(request: APIRequestContext): Promise<void> {
  if (hostId !== '') {
    await request.delete(`/api/v2/hosts/${encodeURIComponent(hostId)}`).catch(() => undefined);
    hostId = '';
  }
  const existing = (await getJson<{ hosts?: HostSummary[] }>(request, '/api/v2/hosts')).hosts ?? [];
  for (const host of existing) {
    if (host.name === HOST_NAME) {
      await request.delete(`/api/v2/hosts/${encodeURIComponent(host.id)}`).catch(() => undefined);
    }
  }
  const created = await request.post('/api/v2/hosts', {
    data: { name: HOST_NAME, host: '127.0.0.1', port: MAIN_PORT, deviceId: 10 },
  });
  expect(created.ok(), `重建主机失败：HTTP ${created.status()}`).toBeTruthy();
  const body = (await created.json()) as { hostId?: string; id?: string };
  hostId = body.hostId ?? body.id ?? '';
  if (hostId === '') {
    const list = (await getJson<{ hosts?: HostSummary[] }>(request, '/api/v2/hosts')).hosts ?? [];
    hostId = list.find((item) => item.name === HOST_NAME)?.id ?? '';
  }
  await expect.poll(async () => {
    const list = (await getJson<{ hosts?: HostSummary[] }>(request, '/api/v2/hosts')).hosts ?? [];
    return list.find((item) => item.id === hostId || item.name === HOST_NAME)?.phase ?? '';
  }, { timeout: 15_000, intervals: [200, 400, 800] }).toBe('CONNECTED');
}

/** 确保设备处在「已连主机但离线」（COMMUNICATING）状态，页头/行内才会出现「上线」按钮。 */
async function ensureLinkOffline(request: APIRequestContext): Promise<void> {
  const current = await getSessionById(request, mainSessionId);
  expect(current, '主设备会话必须存在').toBeDefined();
  if (current?.state === 'OPEN' && current?.controlState === 'COMMUNICATING') {
    return;
  }
  await reconnectHost(request);
  await expect.poll(async () => (await getSessionById(request, mainSessionId))?.controlState, {
    timeout: 15_000,
  }).toBe('COMMUNICATING');
}

async function disableAllPlans(request: APIRequestContext): Promise<void> {
  for (const planId of PLAN_IDS) {
    await request.post(
      `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/plans/${encodeURIComponent(planId)}/enabled?enabled=false`,
      { data: {} },
    );
  }
  await expect.poll(async () => {
    const body = await getJson<{ events?: { enabled: boolean }[] }>(
      request,
      `/api/v1/sessions/${encodeURIComponent(mainSessionId)}/events`,
    );
    return (body.events ?? []).filter((item) => item.enabled).length;
  }, { timeout: 10_000 }).toBe(0);
}

async function clearExecutions(request: APIRequestContext): Promise<void> {
  const response = await request.delete(
    `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/executions`,
  );
  expect(response.ok(), `清理执行记录失败：HTTP ${response.status()}`).toBeTruthy();
}

async function waitBurstIdle(request: APIRequestContext, timeout = 15_000): Promise<void> {
  await expect.poll(async () => {
    const response = await request.get(`/api/v1/sessions/${encodeURIComponent(mainSessionId)}/burst`);
    if (!response.ok()) {
      return false;
    }
    const body = (await response.json()) as { running?: boolean };
    return body.running === true;
  }, { timeout, intervals: [200, 400, 800, 1200] }).toBe(false);
}

async function clearAllAlarms(request: APIRequestContext): Promise<void> {
  const body = await getJson<{ alarms?: { alid: number; text: string; category: number }[] }>(
    request,
    `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/alarms`,
  );
  for (const alarm of body.alarms ?? []) {
    await request.delete(
      `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/alarm/${alarm.alid}`
        + `?text=${encodeURIComponent(alarm.text)}&category=${alarm.category}`,
    );
  }
  await expect.poll(async () => {
    const current = await getJson<{ alarms?: unknown[] }>(
      request,
      `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/alarms`,
    );
    return (current.alarms ?? []).length;
  }, { timeout: 10_000 }).toBe(0);
}

/**
 * 按模板创建配置并改写成测试用设备；PUT 时正文传原始 JSON 文本（不再二次 stringify），
 * 并用 If-Match 带上 modifiedMs。
 */
async function configureFromTemplate(
  request: APIRequestContext,
  configName: string,
  template: string,
  mutate: (root: JsonObject) => void,
): Promise<void> {
  const created = await request.post('/api/v1/configs', { data: { name: configName, template } });
  expect(created.status(), `创建配置 ${configName} 失败：${created.status()}`).toBe(201);
  const snapshot = await getJson<{ text: string; modifiedMs: number }>(
    request,
    `/api/v1/configs/${encodeURIComponent(configName)}`,
  );
  const root = JSON.parse(snapshot.text) as JsonObject;
  mutate(root);
  const saved = await request.put(`/api/v1/configs/${encodeURIComponent(configName)}`, {
    headers: {
      'Content-Type': 'application/json',
      'If-Match': String(snapshot.modifiedMs),
    },
    data: JSON.stringify(root),
  });
  expect(saved.ok(), `保存配置 ${configName} 失败：HTTP ${saved.status()}`).toBeTruthy();
}

function mutateMainConfig(root: JsonObject): void {
  root.session = { ...(root.session ?? {}), id: 'btn-run', port: MAIN_PORT, bindHost: '127.0.0.1' };
  root.equipment = { ...(root.equipment ?? {}), name: 'BTN-RUN' };
  const units: JsonObject[] = Array.isArray(root.equipment.units) ? root.equipment.units : [];
  /* 第二个单元让「归属」筛选出现（CH1 / CH2 两档） */
  units.push({
    unitId: 2,
    name: 'CH2',
    injectUnitId: false,
    svids: [
      { offset: 1, slot: 'TEMP_PV2', type: 'F4', unit: 'C', decimals: 2, source: { mode: 'const', value: 50 } },
    ],
    reports: [],
    ceids: [{ offset: 1, slot: 'CH2_EVENT', reports: [] }],
  });
  root.equipment.units = units;
  /* 内置 etch 模板本身不带事件计划，这里为运行区「事件执行」补四类计划 */
  root.events = {
    ...(root.events ?? {}),
    plans: [
      { id: 'pl-periodic', ceid: 2001, trigger: { type: 'periodic', periodMs: 2000, jitterMs: 0 } },
      { id: 'pl-overheat', ceid: 2003, trigger: { type: 'onCondition', expression: 'svid.1001 > 240', debounceMs: 1000 } },
      { id: 'pl-after', ceid: 2002, trigger: { type: 'afterEvent', sourcePlan: 'pl-periodic', delayMs: 500 } },
      { id: 'pl-ch2', ceid: 2101, trigger: { type: 'periodic', periodMs: 3000, jitterMs: 0 } },
    ],
  };
}

function mutateSecondConfig(root: JsonObject): void {
  root.session = { ...(root.session ?? {}), id: 'btn-run2', port: SECOND_PORT, bindHost: '127.0.0.1' };
  root.equipment = { ...(root.equipment ?? {}), name: 'BTN-RUN2' };
}

/* ─────────────────────────── 页面辅助 ─────────────────────────── */

async function dismissToasts(page: Page): Promise<void> {
  const closes = page.locator('.toast .toast-close');
  for (let guard = 0; guard < 20; guard += 1) {
    if ((await closes.count()) === 0) {
      return;
    }
    try {
      await closes.first().click({ timeout: 1_000 });
    } catch {
      return;
    }
  }
}

async function expectToast(
  page: Page,
  matcher: string | RegExp,
  timeout = 10_000,
): Promise<void> {
  await expect(page.locator('.toast').filter({ hasText: matcher }).last()).toBeVisible({ timeout });
}

async function openWorkbench(page: Page): Promise<void> {
  await page.goto('/#/workbench');
  await expect(page.locator('#panel-sessions')).toBeVisible();
  await expect(page.locator('#panel-sessions table.data-table tbody tr').first()).toBeVisible({ timeout: 15_000 });
}

async function openRuntimePage(
  page: Page,
  sessionId: string,
  pageKey: string,
  panelId: string,
): Promise<void> {
  await page.goto(`/#/device/${encodeURIComponent(sessionId)}/runtime/${pageKey}`);
  await expect(page.locator(`#${panelId}`)).toBeVisible({ timeout: 15_000 });
}

function deviceRow(page: Page, device: string) {
  return page.locator('#panel-sessions table.data-table tbody tr').filter({
    has: page.getByRole('button', { name: device, exact: true }),
  });
}

function planRow(page: Page, planId: string) {
  return page.locator('#panel-events table.data-table tbody tr').filter({
    has: page.getByRole('checkbox', { name: `选择计划 ${planId}` }),
  });
}

/* ─────────────────────────── 种子与清理 ─────────────────────────── */

test.describe('运行区五页与设备清单按钮全覆盖（真实后端）', () => {
  test.setTimeout(75_000);

  test.beforeEach(async ({ page }) => {
    /* 无头浏览器不要弹系统保存对话框，统一走下载事件 */
    await page.addInitScript(() => {
      const target = window as unknown as { showSaveFilePicker?: unknown };
      try {
        delete target.showSaveFilePicker;
      } catch {
        target.showSaveFilePicker = undefined;
      }
    });
  });

  test.beforeAll(async ({ request }) => {
    /* 1. 清掉上一次异常中断可能留下的自有主机、会话与配置 */
    const hosts = (await getJson<{ hosts?: HostSummary[] }>(request, '/api/v2/hosts')).hosts ?? [];
    for (const host of hosts) {
      if (host.name === HOST_NAME) {
        await request.delete(`/api/v2/hosts/${encodeURIComponent(host.id)}`).catch(() => undefined);
      }
    }
    await deleteMatchingDevices(request, isOwnConfigName);
    await waitNoMatchingDevices(request, isOwnConfigName);

    /* 2. 清理测试区域并记录区域快照，afterAll 原样恢复 */
    const currentRegions = await readRegions(request);
    const names = currentRegions.names.filter((name) => name !== TEST_REGION);
    const devices: Record<string, string> = {};
    for (const [key, value] of Object.entries(currentRegions.devices)) {
      if (value !== TEST_REGION) {
        devices[key] = value;
      }
    }
    const regionHosts: Record<string, string> = {};
    for (const [key, value] of Object.entries(currentRegions.hosts)) {
      if (value !== TEST_REGION) {
        regionHosts[key] = value;
      }
    }
    if (names.length !== currentRegions.names.length
      || Object.keys(devices).length !== Object.keys(currentRegions.devices).length
      || Object.keys(regionHosts).length !== Object.keys(currentRegions.hosts).length) {
      await restoreRegions(request, { names, devices, hosts: regionHosts });
    }
    regionsSnapshot = await readRegions(request);

    /* 3. 两份设备配置：主设备 etch（补计划与第二单元），第二台 cvd */
    await configureFromTemplate(request, MAIN_CONFIG, 'etch', mutateMainConfig);
    await configureFromTemplate(request, SECOND_CONFIG, 'cvd', mutateSecondConfig);

    /* 4. 启动两台设备并按配置取会话 id */
    for (const configName of [MAIN_CONFIG, SECOND_CONFIG]) {
      const started = await request.post('/api/v1/sessions', { data: { config: configName } });
      expect(started.status(), `启动会话 ${configName} 失败：${started.status()}`).toBe(201);
    }
    await expect.poll(async () => {
      const body = await getJson<{ sessions?: SessionSummary[] }>(request, '/api/v1/sessions');
      const list = body.sessions ?? [];
      return [MAIN_CONFIG, SECOND_CONFIG].every((configName) => list.some((item) => item.config === configName));
    }, { timeout: 15_000 }).toBe(true);
    const sessions = (await getJson<{ sessions?: SessionSummary[] }>(request, '/api/v1/sessions')).sessions ?? [];
    mainSessionId = sessions.find((item) => item.config === MAIN_CONFIG)?.id ?? '';
    secondSessionId = sessions.find((item) => item.config === SECOND_CONFIG)?.id ?? '';
    expect(mainSessionId, '主设备会话 id').not.toBe('');
    expect(secondSessionId, '第二台设备会话 id').not.toBe('');

    /* 5. 主机连上主设备端口，等链路 CONNECTED */
    const createdHost = await request.post('/api/v2/hosts', {
      data: { name: HOST_NAME, host: '127.0.0.1', port: MAIN_PORT, deviceId: 10 },
    });
    expect(createdHost.ok(), `创建主机失败：HTTP ${createdHost.status()}`).toBeTruthy();
    const hostBody = (await createdHost.json()) as { hostId?: string; id?: string };
    hostId = hostBody.hostId ?? hostBody.id ?? '';
    if (hostId === '') {
      const list = (await getJson<{ hosts?: HostSummary[] }>(request, '/api/v2/hosts')).hosts ?? [];
      hostId = list.find((item) => item.name === HOST_NAME)?.id ?? '';
    }
    expect(hostId, '主机 id').not.toBe('');
    await expect.poll(async () => {
      const list = (await getJson<{ hosts?: HostSummary[] }>(request, '/api/v2/hosts')).hosts ?? [];
      return list.find((item) => item.id === hostId || item.name === HOST_NAME)?.phase ?? '';
    }, { timeout: 15_000, intervals: [300, 500, 800] }).toBe('CONNECTED');
  });

  test.afterAll(async ({ request }) => {
    /* 1. 删主机 */
    if (hostId !== '') {
      await request.delete(`/api/v2/hosts/${encodeURIComponent(hostId)}`).catch(() => undefined);
    } else {
      const hosts = (await getJson<{ hosts?: HostSummary[] }>(request, '/api/v2/hosts').catch(() => ({ hosts: [] }))).hosts ?? [];
      for (const host of hosts) {
        if (host.name === HOST_NAME) {
          await request.delete(`/api/v2/hosts/${encodeURIComponent(host.id)}`).catch(() => undefined);
        }
      }
    }
    /* 2. 删测试会话与配置（含 btn-run.json / btn-run2.json 与用例临时设备） */
    await deleteMatchingDevices(request, isOwnConfigName);
    await waitNoMatchingDevices(request, isOwnConfigName).catch(() => undefined);
    /* 3. 恢复区域分组（清掉临时设备/测试区域的归属） */
    await restoreRegions(request, regionsSnapshot);
  });

  /* ───────────────────── A. 事件执行 (#panel-events) ───────────────────── */

  test('事件执行 · 离线门控与行级启动/停止/触发/单步试跑', async ({ page, request }) => {
    await disableAllPlans(request);
    await clearExecutions(request);
    await ensureLinkOffline(request);
    try {
      await openRuntimePage(page, mainSessionId, 'plans', 'panel-events');
      const panel = page.locator('#panel-events');
      const overheat = planRow(page, 'pl-overheat');
      await expect(overheat).toBeVisible();
      await expect(overheat.getByText('已停止')).toBeVisible();

      /* 离线：启动方向按钮禁用并给出原因，全部启动也禁用 */
      const startBtn = overheat.getByRole('button', { name: '启动', exact: true });
      await expect(startBtn).toBeDisabled();
      await expect(startBtn).toHaveAttribute('title', /设备离线/);
      const startAll = panel.getByRole('button', { name: '全部启动', exact: true });
      const stopAll = panel.getByRole('button', { name: '全部停止', exact: true });
      await expect(startAll).toBeDisabled();
      await expect(startAll).toHaveAttribute('title', /设备离线/);
      await expect(stopAll).toBeDisabled();
      await expect(panel.getByRole('button', { name: '批量启动', exact: true })).toBeDisabled();
      await expect(panel.getByRole('button', { name: '批量停止', exact: true })).toBeDisabled();

      /* 用页头「上线」解除门控 */
      await dismissToasts(page);
      await page.locator('.detail-actions').getByRole('button', { name: '上线', exact: true }).click();
      await expectToast(page, /已上线/);
      await expect(startBtn).toBeEnabled();

      /* 行级启动 -> 运行中，再停止 -> 已停止 */
      await dismissToasts(page);
      await startBtn.click();
      await expectToast(page, /计划操作完成/);
      await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 1 条，失败 0 条，跳过 0 条');
      await expect(overheat.getByText('运行中')).toBeVisible();
      const stopBtn = overheat.getByRole('button', { name: '停止', exact: true });
      await expect(stopBtn).toBeEnabled();
      await expect(panel.getByRole('button', { name: '全部停止', exact: true })).toBeEnabled();

      await dismissToasts(page);
      await stopBtn.click();
      await expectToast(page, /计划操作完成/);
      await expect(overheat.getByText('已停止')).toBeVisible();
      await expect(startBtn).toBeEnabled();

      /* 手动触发：记录 HTTP 成功结果 */
      await dismissToasts(page);
      await overheat.getByRole('button', { name: '触发', exact: true }).click();
      await expectToast(page, /触发 .* CEID 2003 -> HTTP 2\d\d/);

      /* 单步试跑：提示记为试跑，并落到后端执行台账（dryRun） */
      await dismissToasts(page);
      await overheat.getByRole('button', { name: '单步试跑', exact: true }).click();
      await expectToast(page, /已试跑一次/);
      await expect(overheat.getByRole('button', { name: '单步试跑', exact: true })).toBeVisible();
      await expect.poll(async () => {
        const response = await request.get(
          `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/executions?limit=100&dryRun=all`,
        );
        if (!response.ok()) {
          return false;
        }
        const body = (await response.json()) as { items?: { planId: string; dryRun: boolean }[] };
        return (body.items ?? []).some((item) => item.planId === 'pl-overheat' && item.dryRun);
      }, { timeout: 10_000 }).toBe(true);
    } finally {
      await disableAllPlans(request).catch(() => undefined);
      await clearExecutions(request).catch(() => undefined);
    }
  });

  test('事件执行 · 全部启停、勾选批量启停、搜索、归属筛选与筛选全选', async ({ page, request }) => {
    await disableAllPlans(request);
    await clearExecutions(request);
    await ensureOnline(request);
    try {
      await openRuntimePage(page, mainSessionId, 'plans', 'panel-events');
      const panel = page.locator('#panel-events');
      const table = panel.locator('table.data-table');
      const rows = table.locator('tbody tr');
      await expect(rows).toHaveCount(4);

      /* 初始无选择 */
      await expect(panel.locator('.table-selection')).toHaveText('已选 0 条');
      const batchStart = panel.getByRole('button', { name: '批量启动', exact: true });
      const batchStop = panel.getByRole('button', { name: '批量停止', exact: true });
      await expect(batchStart).toBeDisabled();
      await expect(batchStop).toBeDisabled();

      /* 全部启动 -> 四行运行中；全部停止 -> 四行已停止 */
      await dismissToasts(page);
      await panel.getByRole('button', { name: '全部启动', exact: true }).click();
      await expectToast(page, /计划操作完成/);
      await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 4 条，失败 0 条，跳过 0 条');
      for (const planId of PLAN_IDS) {
        await expect(planRow(page, planId).getByText('运行中')).toBeVisible();
      }
      const stopAll = panel.getByRole('button', { name: '全部停止', exact: true });
      await expect(stopAll).toBeEnabled();

      await dismissToasts(page);
      await stopAll.click();
      await expectToast(page, /计划操作完成/);
      await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 4 条，失败 0 条，跳过 0 条');
      for (const planId of PLAN_IDS) {
        await expect(planRow(page, planId).getByText('已停止')).toBeVisible();
      }
      await expect(stopAll).toBeDisabled();

      /* 行勾选 -> 批量启动即可用，批量停止仍禁用 */
      const checkOverheat = panel.getByRole('checkbox', { name: '选择计划 pl-overheat' });
      const checkPeriodic = panel.getByRole('checkbox', { name: '选择计划 pl-periodic' });
      await checkOverheat.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 1 条');
      await expect(batchStart).toBeEnabled();
      await expect(batchStop).toBeDisabled();
      await checkPeriodic.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 2 条');

      /* 批量启动选中的两条 */
      await dismissToasts(page);
      await batchStart.click();
      await expectToast(page, /计划操作完成/);
      await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 2 条，失败 0 条，跳过 0 条');
      await expect(planRow(page, 'pl-overheat').getByText('运行中')).toBeVisible();
      await expect(planRow(page, 'pl-periodic').getByText('运行中')).toBeVisible();
      await expect(batchStart).toBeDisabled();
      await expect(batchStop).toBeEnabled();

      /* 批量停止选中的两条 */
      await dismissToasts(page);
      await batchStop.click();
      await expectToast(page, /计划操作完成/);
      await expect(panel.locator('.inline-note[role="status"]')).toContainText('成功 2 条，失败 0 条，跳过 0 条');
      await expect(planRow(page, 'pl-overheat').getByText('已停止')).toBeVisible();
      await expect(planRow(page, 'pl-periodic').getByText('已停止')).toBeVisible();
      await expect(batchStop).toBeDisabled();

      /* 清掉选择，开始验证搜索 */
      await checkOverheat.uncheck();
      await checkPeriodic.uncheck();
      await expect(panel.locator('.table-selection')).toHaveText('已选 0 条');

      const search = panel.getByLabel('搜索计划 / CEID / 归属 / 触发规则');
      await search.fill('CH2');
      await expect(rows).toHaveCount(1);
      await expect(planRow(page, 'pl-ch2')).toBeVisible();
      await search.fill('2003');
      await expect(rows).toHaveCount(1);
      await expect(planRow(page, 'pl-overheat')).toBeVisible();
      await search.fill('svid.1001');
      await expect(rows).toHaveCount(1);
      await expect(planRow(page, 'pl-overheat')).toBeVisible();
      await search.fill('每 2000 ms');
      await expect(rows).toHaveCount(1);
      await expect(planRow(page, 'pl-periodic')).toBeVisible();
      await search.fill('no-such-plan');
      await expect(rows).toHaveCount(0);
      await expect(panel.getByText('该设备还没有事件计划——到配置区「事件计划」页定义')).toBeVisible();
      await search.fill('');
      await expect(rows).toHaveCount(4);

      /* 归属筛选：CH2 一条，CH1 三条，全部四条 */
      const ownerFilter = panel.getByLabel('按归属单元过滤计划');
      await expect(ownerFilter).toBeVisible();
      await ownerFilter.selectOption('CH2');
      await expect(rows).toHaveCount(1);
      await expect(planRow(page, 'pl-ch2')).toBeVisible();
      await ownerFilter.selectOption('CH1');
      await expect(rows).toHaveCount(3);
      await expect(planRow(page, 'pl-ch2')).toHaveCount(0);
      await ownerFilter.selectOption('');
      await expect(rows).toHaveCount(4);

      /* 全选当前筛选结果：只选可见的三条；改搜索词会清空选择；不限筛选时全选四条 */
      await search.fill('CH1');
      await expect(rows).toHaveCount(3);
      const selectAll = panel.getByRole('checkbox', { name: '全选当前筛选结果' });
      await selectAll.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 3 条');
      await search.fill('');
      await expect(rows).toHaveCount(4);
      await expect(panel.locator('.table-selection')).toHaveText('已选 0 条');
      await expect(selectAll).not.toBeChecked();
      await selectAll.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 4 条');
      await selectAll.uncheck();
      await expect(panel.locator('.table-selection')).toHaveText('已选 0 条');

      /* 事件列表导出 CSV */
      await dismissToasts(page);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        panel.locator('.table-toolbar button[aria-label="导出 CSV"]').click(),
      ]);
      expect(download.suggestedFilename()).toBe('events.csv');
      const path = await download.path();
      expect(path, 'events.csv 下载路径').toBeTruthy();
      const csv = readFileSync(path as string, 'utf8');
      expect(csv).toContain('pl-overheat');
      expect(csv).toContain('CH2');
      await expectToast(page, /已导出/);
    } finally {
      await disableAllPlans(request).catch(() => undefined);
      await clearExecutions(request).catch(() => undefined);
    }
  });

  test('事件执行 · 预览切换、参数多选、时间窗、自动刷新、重新预览与缩放', async ({ page, request }) => {
    await ensureOnline(request);
    try {
      await openRuntimePage(page, mainSessionId, 'plans', 'panel-events');
      const panel = page.locator('#panel-events');
      const preview = panel.locator('.draft-preview');
      const heading = preview.getByRole('heading', { level: 3 });
      await expect(heading).toContainText('事件预览（当前运行）');
      await expect(preview.locator('canvas')).toBeVisible({ timeout: 15_000 });
      await expect(preview.getByRole('button', { name: '查看全部计划' })).toHaveCount(0);

      /* 行内「预览」只切到该计划，并出现「查看全部计划」 */
      const planRequest = page.waitForRequest((requestItem) => (
        requestItem.url().includes('/api/v1/preview')
        && new URL(requestItem.url()).searchParams.get('plan') === 'pl-overheat'
      ));
      await planRow(page, 'pl-overheat').getByRole('button', { name: '预览', exact: true }).click();
      await planRequest;
      await expect(heading).toContainText('计划预览 · pl-overheat');
      const backButton = preview.getByRole('button', { name: '查看全部计划', exact: true });
      await expect(backButton).toBeVisible();
      await expect(preview.locator('canvas')).toBeVisible({ timeout: 15_000 });
      await backButton.click();
      await expect(heading).toContainText('事件预览（当前运行）');
      await expect(backButton).toHaveCount(0);

      /* 参数多选：全选 / 清空 / 再勾两个 */
      const paramTrigger = preview.getByRole('button', { name: '选择图上展示的参数' });
      await paramTrigger.click();
      const menu = preview.getByRole('group', { name: '参数多选' });
      await expect(menu).toBeVisible();
      const boxes = menu.locator('input[type="checkbox"]');
      const total = await boxes.count();
      expect(total, '参数多选至少应有两个可选项').toBeGreaterThan(1);
      const counter = menu.locator('.multi-select-actions');
      await expect(counter).toContainText(`已选 1 / ${total}`);
      await menu.getByRole('button', { name: '全选', exact: true }).click();
      await expect(counter).toContainText(`已选 ${total} / ${total}`);
      await menu.getByRole('button', { name: '清空', exact: true }).click();
      await expect(counter).toContainText(`已选 0 / ${total}`);
      await expect(paramTrigger).toContainText('未选');
      await paramTrigger.click();
      await expect(preview.getByText('在「参数」里勾选至少一个参数后再看图。')).toBeVisible();
      await paramTrigger.click();
      await boxes.nth(0).check();
      await boxes.nth(1).check();
      await expect(menu.locator('.multi-select-actions')).toContainText(`已选 2 / ${total}`);
      await paramTrigger.click();
      await expect(preview.locator('.event-curve-series-item')).toHaveCount(2);
      await expect(preview.locator('canvas')).toBeVisible({ timeout: 15_000 });

      /* 时间窗切换 */
      const windowSelect = preview.getByLabel('预览时间窗');
      await expect(windowSelect).toHaveValue('120000');
      await windowSelect.selectOption('60000');
      await expect(windowSelect).toHaveValue('60000');
      await expect(preview.locator('canvas')).toBeVisible({ timeout: 15_000 });

      /* 自动刷新开关 */
      const autoRefresh = preview.getByLabel('自动刷新');
      await expect(autoRefresh).toBeChecked();
      await autoRefresh.uncheck();
      await expect(autoRefresh).not.toBeChecked();
      await autoRefresh.check();

      /* 重新预览按钮触发一次 /api/v1/preview 请求 */
      const repreview = preview.getByRole('button', { name: '重新预览', exact: true });
      await expect(repreview).toBeEnabled();
      const reloadRequest = page.waitForRequest((requestItem) => requestItem.url().includes('/api/v1/preview'));
      await repreview.click();
      await reloadRequest;
      await expect(repreview).toBeEnabled();
      await expect(preview.locator('canvas')).toBeVisible({ timeout: 15_000 });

      /* 图上缩放：放大 / 缩小 / 复位，以及曲线图例隐藏与恢复 */
      const chart = preview.locator('.event-curve');
      await chart.locator('button[title="放大时间轴"]').click();
      await chart.locator('button[title="缩小时间轴"]').click();
      await chart.locator('button[title="恢复整个时间窗"]').click();
      await expect(chart.locator('canvas')).toBeVisible();
      const seriesItem = chart.locator('.event-curve-series-item').first();
      await expect(seriesItem).toHaveAttribute('aria-pressed', 'true');
      await seriesItem.click();
      await expect(seriesItem).toHaveAttribute('aria-pressed', 'false');
      await seriesItem.click();
      await expect(seriesItem).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await disableAllPlans(request).catch(() => undefined);
    }
  });

  test('事件执行 · 执行明细（试跑/只看失败/条数/刷新/导出/清理历史）', async ({ page, request }) => {
    await disableAllPlans(request);
    await clearExecutions(request);
    await ensureOnline(request);
    try {
      await openRuntimePage(page, mainSessionId, 'plans', 'panel-events');
      const panel = page.locator('#panel-events');
      const execSection = panel.locator('#plan-executions');
      await expect(execSection).toBeVisible();
      const emptyText = execSection.getByText('暂无执行记录。启用计划并等待触发，或点列表里的「单步试跑」。');
      await expect(emptyText).toBeVisible();
      const clearButton = execSection.getByRole('button', { name: '清理历史', exact: true });
      await expect(clearButton).toBeDisabled();

      /* 单步试跑：默认不含试跑，台账仍为空；勾上「含试跑」后出现试跑行 */
      await dismissToasts(page);
      await planRow(page, 'pl-overheat').getByRole('button', { name: '单步试跑', exact: true }).click();
      await expectToast(page, /已试跑一次/);
      await expect(emptyText).toBeVisible();
      await expect(clearButton).toBeDisabled();

      const includeDryRun = execSection.getByLabel('含试跑');
      await expect(includeDryRun).not.toBeChecked();
      await includeDryRun.check();
      await expect(execSection.locator('strong.mono', { hasText: 'pl-overheat' }).first()).toBeVisible();
      await expect(execSection.getByText('试跑', { exact: true })).toBeVisible();
      await expect(execSection.getByText('SENT', { exact: true }).first()).toBeVisible();
      await expect(clearButton).toBeEnabled();

      /* 只看失败：SENT 行被隐藏，取消后恢复 */
      const onlyFailures = execSection.getByLabel('只看失败');
      await onlyFailures.check();
      await expect(execSection.locator('strong.mono', { hasText: 'pl-overheat' })).toHaveCount(0);
      await expect(emptyText).toBeVisible();
      await onlyFailures.uncheck();
      await expect(execSection.locator('strong.mono', { hasText: 'pl-overheat' }).first()).toBeVisible();

      /* 条数选择触发按 limit 重新拉取 */
      const limitSelect = execSection.getByLabel('执行记录条数');
      await expect(limitSelect).toHaveValue('100');
      const limit50 = page.waitForRequest((requestItem) => (
        requestItem.url().includes('/runtime/executions') && requestItem.url().includes('limit=50')
      ));
      await limitSelect.selectOption('50');
      await limit50;
      await expect(limitSelect).toHaveValue('50');
      const limit100 = page.waitForRequest((requestItem) => (
        requestItem.url().includes('/runtime/executions') && requestItem.url().includes('limit=100')
      ));
      await limitSelect.selectOption('100');
      await limit100;
      await expect(limitSelect).toHaveValue('100');

      /* 刷新按钮重新请求台账 */
      const refreshRequest = page.waitForRequest((requestItem) => requestItem.url().includes('/runtime/executions'));
      await execSection.getByRole('button', { name: '刷新', exact: true }).click();
      await refreshRequest;
      await expect(execSection.locator('strong.mono', { hasText: 'pl-overheat' }).first()).toBeVisible();

      /* 导出执行记录 CSV */
      await dismissToasts(page);
      const [execDownload] = await Promise.all([
        page.waitForEvent('download'),
        execSection.getByRole('button', { name: '导出 CSV', exact: true }).click(),
      ]);
      expect(execDownload.suggestedFilename()).toBe('plan-executions.csv');
      const execPath = await execDownload.path();
      expect(execPath, 'plan-executions.csv 下载路径').toBeTruthy();
      const execCsv = readFileSync(execPath as string, 'utf8');
      expect(execCsv).toContain('pl-overheat');
      expect(execCsv).toContain('是');
      await expectToast(page, /已导出执行记录/);

      /* 清理历史：取消保留行，确认后清空 */
      await dismissToasts(page);
      await clearButton.click();
      let dialog = page.getByRole('dialog', { name: '清理历史事件' });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(`确定清理设备「${mainSessionId}」的全部历史执行记录`);
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(execSection.locator('strong.mono', { hasText: 'pl-overheat' }).first()).toBeVisible();

      await clearButton.click();
      dialog = page.getByRole('dialog', { name: '清理历史事件' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '清理', exact: true }).click();
      await expectToast(page, /已清理历史事件/);
      await expect(dialog).toHaveCount(0);
      await expect(execSection.locator('strong.mono', { hasText: 'pl-overheat' })).toHaveCount(0);
      await expect(emptyText).toBeVisible();
      await expect(clearButton).toBeDisabled();
      await expect.poll(async () => {
        const response = await request.get(
          `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/executions?limit=100&dryRun=all`,
        );
        if (!response.ok()) {
          return -1;
        }
        const body = (await response.json()) as { items?: unknown[] };
        return (body.items ?? []).length;
      }, { timeout: 10_000 }).toBe(0);
    } finally {
      await disableAllPlans(request).catch(() => undefined);
      await clearExecutions(request).catch(() => undefined);
    }
  });

  /* ───────────────────── B. 工艺周期 (#panel-cycle-run) ───────────────────── */

  test('工艺周期 · 离线门控、启动/停止与预览控件', async ({ page, request }) => {
    await disableAllPlans(request);
    /* 确保周期从停止态开始 */
    const cycleBefore = await getJson<{ state?: string }>(
      request,
      `/api/v2/devices/${encodeURIComponent(mainSessionId)}/cycle`,
    );
    if (cycleBefore.state === 'RUNNING') {
      const stopped = await request.post(`/api/v2/devices/${encodeURIComponent(mainSessionId)}/cycle/stop`, { data: {} });
      expect(stopped.ok()).toBeTruthy();
    }
    await clearExecutions(request);
    await ensureLinkOffline(request);
    try {
      await openRuntimePage(page, mainSessionId, 'cycle', 'panel-cycle-run');
      const runCard = page.locator('#panel-cycle-run');
      const startButton = runCard.getByRole('button', { name: '启动周期', exact: true });
      const stopButton = runCard.getByRole('button', { name: '停止周期', exact: true });
      await expect(startButton).toBeVisible();
      await expect(startButton).toBeDisabled();
      await expect(startButton).toHaveAttribute('title', /设备离线/);
      await expect(stopButton).toBeDisabled();

      /* 周期预览卡在运行卡之外，按 class 定位 */
      const preview = page.locator('.draft-preview');
      const previewHeading = preview.getByRole('heading', { level: 3 });
      await expect(previewHeading).toContainText('周期预览（当前运行）');
      await expect(preview.locator('canvas')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('#cycle-executions')).toContainText('片内事件发送记录');

      /* 页头「上线」后启动周期 */
      await dismissToasts(page);
      await page.locator('.detail-actions').getByRole('button', { name: '上线', exact: true }).click();
      await expectToast(page, /已上线/);
      await expect(startButton).toBeEnabled();
      await expect(startButton).toHaveAttribute('title', /启动周期/);

      await dismissToasts(page);
      await startButton.click();
      await expectToast(page, /工艺周期已启动/);
      await expect(runCard.locator('.state-pill')).toHaveText('运行中');
      await expect(runCard.locator('.cycle-run-state')).toContainText(/第 \d+ 片/);
      await expect(runCard.locator('.cycle-run-state')).toContainText(/进度 \d+\/25 片/);
      await expect(startButton).toBeDisabled();
      await expect(stopButton).toBeEnabled();

      /* 预览控件：参数多选叠两条曲线、时间窗、自动刷新、重新预览、缩放 */
      const paramTrigger = preview.getByRole('button', { name: '选择图上展示的参数' });
      await paramTrigger.click();
      const menu = preview.getByRole('group', { name: '参数多选' });
      await expect(menu).toBeVisible();
      await menu.locator('input[type="checkbox"]').nth(1).check();
      await paramTrigger.click();
      await expect(preview.locator('.event-curve-series-item')).toHaveCount(2);

      const windowSelect = preview.getByLabel('预览时间窗');
      await expect(windowSelect).toHaveValue('180000');
      await expect(windowSelect.locator('option', { hasText: '1 个周期' })).toHaveCount(1);
      await windowSelect.selectOption('60000');
      await expect(windowSelect).toHaveValue('60000');
      await expect(preview.locator('canvas')).toBeVisible({ timeout: 15_000 });
      const autoRefresh = preview.getByLabel('自动刷新');
      await autoRefresh.uncheck();
      await autoRefresh.check();

      const repreview = preview.getByRole('button', { name: '重新预览', exact: true });
      const reloadRequest = page.waitForRequest((requestItem) => requestItem.url().includes('/api/v1/preview'));
      await repreview.click();
      await reloadRequest;
      await expect(repreview).toBeEnabled();

      const chart = preview.locator('.event-curve');
      await chart.locator('button[title="放大时间轴"]').click();
      await chart.locator('button[title="缩小时间轴"]').click();
      await chart.locator('button[title="恢复整个时间窗"]').click();
      await expect(chart.locator('canvas')).toBeVisible();

      /* 运行态预览把片内事件混在 events 里（planId='cycle'）：周期跑起来后
         图例应按 CEID 出现，竖线与实跑同源。 */
      await expect(preview.locator('.event-legend-title')).toContainText('片内事件（');
      await expect(preview.locator('.event-legend-item').first()).toBeVisible();

      /* 等第一条片内事件（3 秒相位）真正发出去并落到执行台账。 */
      await expect.poll(async () => {
        const response = await request.get(`/api/v2/devices/${encodeURIComponent(mainSessionId)}/cycle`);
        if (!response.ok()) {
          return 0;
        }
        const body = (await response.json()) as { firedCount?: number };
        return body.firedCount ?? 0;
      }, { timeout: 15_000, intervals: [300, 500, 800] }).toBeGreaterThan(0);
      await expect.poll(async () => {
        const response = await request.get(
          `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/executions?limit=100&dryRun=all`,
        );
        if (!response.ok()) {
          return false;
        }
        const body = (await response.json()) as {
          items?: { planId: string; ceid: number; status: string }[];
        };
        return (body.items ?? []).some(
          (item) => item.planId === 'cycle' && item.ceid === 2001 && item.status === 'SENT',
        );
      }, { timeout: 10_000 }).toBe(true);

      /* 停止周期：状态徽标消失，启动恢复可用 */
      await dismissToasts(page);
      await stopButton.click();
      await expectToast(page, /工艺周期已停止/);
      await expect(runCard.locator('.state-pill')).toHaveCount(0);
      await expect(startButton).toBeEnabled();
      await expect(stopButton).toBeDisabled();
    } finally {
      const cycle = await request.get(`/api/v2/devices/${encodeURIComponent(mainSessionId)}/cycle`).catch(() => undefined);
      if (cycle !== undefined && cycle.ok()) {
        const body = (await cycle.json()) as { state?: string };
        if (body.state === 'RUNNING') {
          await request.post(`/api/v2/devices/${encodeURIComponent(mainSessionId)}/cycle/stop`, { data: {} }).catch(() => undefined);
        }
      }
    }
  });

  /* ───────────────────── C. 消息发送 (#panel-send) ───────────────────── */

  test('消息发送 · 预设填入、空内容禁用、发送 SML、压测发送与事件上报压测', async ({ page, request }) => {
    await ensureOnline(request);
    await waitBurstIdle(request);
    try {
      await openRuntimePage(page, mainSessionId, 'messages', 'panel-send');
      const panel = page.locator('#panel-send');
      const editor = panel.getByLabel('SML 报文内容');
      await expect(editor).toHaveValue('S1F1 W.');

      /* 三个预设按钮依次填入编辑器 */
      const presets = panel.getByRole('group', { name: '发送预设' });
      await presets.getByRole('button', { name: '示例 S1F1', exact: true }).click();
      await expect(editor).toHaveValue('S1F1 W.');
      await presets.getByRole('button', { name: '示例 S5F1', exact: true }).click();
      await expect(editor).toHaveValue(/S5F1 W[\s\S]*<B 0x81>[\s\S]*<U2 1001>[\s\S]*<A "ON FIRE">/);
      await presets.getByRole('button', { name: '时钟同步 S2F17', exact: true }).click();
      await expect(editor).toHaveValue('S2F17 W.');

      /* 更多预设下拉里的远程命令预设也能填入 */
      await panel.getByLabel('更多发送预设').selectOption({ label: 'START（RCMID 1 · 开始处理）' });
      await expect(editor).toHaveValue(/S2F41 W[\s\S]*<U4 1>[\s\S]*<A "SIM">/);

      /* 空内容：发送与压测按钮都禁用；点回预设恢复可用 */
      const sendButton = panel.getByRole('button', { name: '发送 SML', exact: true });
      const stressButton = panel.getByRole('button', { name: '压测发送', exact: true });
      await editor.fill('');
      await expect(sendButton).toBeDisabled();
      await expect(stressButton).toBeDisabled();
      await presets.getByRole('button', { name: '示例 S1F1', exact: true }).click();
      await expect(sendButton).toBeEnabled();
      await expect(stressButton).toBeEnabled();

      /* 发送 SML：结果区给出报文头与主机回复 */
      await dismissToasts(page);
      await sendButton.click();
      await expectToast(page, /已发送/);
      const resultBox = panel.locator('.sml-result');
      await expect(resultBox).toBeVisible();
      await expect(resultBox).toContainText(`发送 ${mainSessionId}  S1F1 W`);
      await expect(resultBox).toContainText('回复 S1F2');
      await expect(resultBox).toContainText('耗时');

      /* 压测发送：小次数，等按钮回到可点并出现结果 */
      const toolbars = panel.locator('.toolbar');
      const stressBar = toolbars.nth(0);
      await stressBar.getByLabel('次数').fill('3');
      await stressBar.getByLabel('间隔 ms').fill('0');
      await dismissToasts(page);
      await stressButton.click();
      await expectToast(page, /压测完成:成功 3 \/ 失败 0/, 20_000);
      await expect(stressButton).toBeEnabled();
      await expect(panel.locator('.burst-result')).toContainText('压测完成:成功 3');

      /* 事件上报压测：未选 CEID 时禁用；选 CEID 后跑 2 次 */
      const burstBar = toolbars.nth(1);
      const burstButton = burstBar.getByRole('button', { name: '开始压测', exact: true });
      const ceidSelect = burstBar.getByLabel('CEID');
      await expect(ceidSelect).toHaveValue('');
      await expect(burstButton).toBeDisabled();
      await expect(panel.getByText('还没选事件：上面「CEID」里挑一个才能开始压测。')).toBeVisible();
      await ceidSelect.selectOption('2001');
      await expect(burstButton).toBeEnabled();
      await burstBar.getByLabel('次数').fill('2');
      await burstBar.getByLabel('间隔 ms').fill('0');
      await dismissToasts(page);
      await burstButton.click();
      await expectToast(page, /压测完成:成功 2 \/ 失败 0/, 20_000);
      await expect(burstButton).toBeEnabled();
    } finally {
      await waitBurstIdle(request, 20_000).catch(() => undefined);
    }
  });

  /* ───────────────────── D. 报警风暴 (#panel-alarms) ───────────────────── */

  test('报警风暴 · 置位/清除报警、表单校验、风暴确认取消/确认与停止查看', async ({ page, request }) => {
    await ensureOnline(request);
    await clearAllAlarms(request);
    await waitBurstIdle(request);
    try {
      await openRuntimePage(page, mainSessionId, 'alarms', 'panel-alarms');
      const active = page.locator('#panel-active-alarms');
      const panel = page.locator('#panel-alarms');
      await expect(active).toContainText('当前没有活动报警');
      await expect(active.getByRole('table')).toHaveCount(0);

      /* 读取默认表单值并按需改写 */
      const alidInput = panel.getByLabel('ALID');
      const categoryInput = panel.getByLabel('类别');
      const textInput = panel.getByLabel('报警文本');
      await expect(alidInput).toHaveValue('1001');
      await expect(categoryInput).toHaveValue('1');
      await expect(textInput).toHaveValue('TEMP HIGH');
      await alidInput.fill('1234');
      await categoryInput.fill('2');
      await textInput.fill('BTN ALARM TEST');

      /* 置位报警 -> 活动表出现一行，后端快照同步 */
      await dismissToasts(page);
      await panel.getByRole('button', { name: '置位报警', exact: true }).click();
      await expectToast(page, /报警置位 .* ALID 1234 -> HTTP 2\d\d/);
      await expect.poll(async () => {
        const body = await getJson<{ alarms?: { alid: number }[] }>(
          request,
          `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/alarms`,
        );
        return (body.alarms ?? []).some((item) => item.alid === 1234);
      }, { timeout: 10_000 }).toBe(true);
      const activeRow = active.locator('table tbody tr');
      await expect(activeRow).toHaveCount(1);
      await expect(activeRow).toContainText('1234');
      await expect(activeRow).toContainText('BTN ALARM TEST');
      await expect(activeRow).toContainText('活动');
      await expect(activeRow).toContainText('2');

      /* 清除报警 -> 活动表清空 */
      await dismissToasts(page);
      await panel.getByRole('button', { name: '清除报警', exact: true }).click();
      await expectToast(page, /报警清除 .* ALID 1234 -> HTTP 2\d\d/);
      await expect(active.getByRole('table')).toHaveCount(0);
      await expect(active).toContainText('当前没有活动报警');
      await expect.poll(async () => {
        const body = await getJson<{ alarms?: unknown[] }>(
          request,
          `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/alarms`,
        );
        return (body.alarms ?? []).length;
      }, { timeout: 10_000 }).toBe(0);

      /* 次数 > 100 先弹确认：取消不发任何请求 */
      const stormCountInput = panel.getByLabel('风暴次数');
      const stormIntervalInput = panel.getByLabel('间隔 ms');
      await stormCountInput.fill('150');
      await stormIntervalInput.fill('20');
      const stormButton = panel.getByRole('button', { name: '报警风暴', exact: true });
      await dismissToasts(page);
      await stormButton.click();
      let dialog = page.getByRole('dialog', { name: '要发这么多报警吗？' });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('150 条 S5F1');
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(panel.getByRole('button', { name: '停止查看', exact: true })).toHaveCount(0);
      await expect.poll(async () => {
        const response = await request.get(`/api/v1/sessions/${encodeURIComponent(mainSessionId)}/burst`);
        if (!response.ok()) {
          return false;
        }
        const body = (await response.json()) as { running?: boolean };
        return body.running === true;
      }, { timeout: 3_000, intervals: [200, 400] }).toBe(false);

      /* 确认开始风暴 -> 出现进度与「停止查看」-> 点停止查看 */
      await stormButton.click();
      dialog = page.getByRole('dialog', { name: '要发这么多报警吗？' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '开始风暴', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      const stopWatching = panel.getByRole('button', { name: '停止查看', exact: true });
      await expect(stopWatching).toBeVisible({ timeout: 5_000 });
      await expect(panel.locator('.toolbar .hint-inline')).toContainText(/已发 \d+ \/ 150/);
      await dismissToasts(page);
      /* 风暴期间进度文字每 20 ms 变一次，「停止查看」位置一直抖，正常点击等不到稳定；
         直接派发 click，绕开稳定性等待，仍走按钮真实的 onClick。 */
      await stopWatching.dispatchEvent('click');
      await expectToast(page, /已停止查看这一轮风暴/);
      await waitBurstIdle(request, 20_000);
      await expect(stopWatching).toHaveCount(0);

      /* 小次数（<= 100）直接跑完，不弹确认；2 次置位/清除后报警恢复为空 */
      await stormCountInput.fill('2');
      await stormIntervalInput.fill('0');
      await dismissToasts(page);
      await stormButton.click();
      await expect(page.getByRole('dialog', { name: '要发这么多报警吗？' })).toHaveCount(0);
      await expectToast(page, /报警风暴完成:成功 2 \/ 失败 0/, 20_000);
      await expect(stormButton).toBeEnabled();
    } finally {
      await waitBurstIdle(request, 20_000).catch(() => undefined);
      await clearAllAlarms(request).catch(() => undefined);
    }
  });

  /* ───────────────────── E. 临时改动 (#panel-runtime-edits) ───────────────────── */

  test('临时改动 · 页签、新增/修改/删除状态变量、设定与取消设定、排序', async ({ page, request }) => {
    const cleanupSvid = async () => {
      await request.delete(
        `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/catalog/svid/1901`,
      ).catch(() => undefined);
      await request.delete(
        `/api/v2/devices/${encodeURIComponent(mainSessionId)}/runtime/svids/1001/pin`,
      ).catch(() => undefined);
    };
    await cleanupSvid();
    try {
      await openRuntimePage(page, mainSessionId, 'edits', 'panel-runtime-edits');
      const panel = page.locator('#panel-runtime-edits');
      const tabs = panel.getByRole('group', { name: '目录种类' });
      await expect(tabs.getByRole('button', { name: '状态变量', exact: true })).toHaveClass(/primary/);
      const table = panel.locator('table.data-table');
      await expect(table.locator('tbody tr').first()).toBeVisible({ timeout: 15_000 });
      const addSvidButton = tabs.getByRole('button', { name: '＋ 新增状态变量', exact: true });
      await expect(addSvidButton).toBeVisible();

      /* 排序表头：编号 升序 -> 降序 -> 取消排序 */
      const idHeader = table.locator('th:has(button[title="按「编号」排序"])');
      const idSort = table.locator('button[title="按「编号」排序"]');
      await expect(idHeader).toHaveAttribute('aria-sort', 'none');
      await idSort.click();
      await expect(idHeader).toHaveAttribute('aria-sort', 'ascending');
      await idSort.click();
      await expect(idHeader).toHaveAttribute('aria-sort', 'descending');
      await idSort.click();
      await expect(idHeader).toHaveAttribute('aria-sort', 'none');

      /* 新增状态变量：先取消一次，再填表确定 */
      await dismissToasts(page);
      await addSvidButton.click();
      let dialog = page.getByRole('dialog', { name: '新增状态变量' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(dialog).toHaveCount(0);

      await addSvidButton.click();
      dialog = page.getByRole('dialog', { name: '新增状态变量' });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('编号').fill('1901');
      await dialog.getByLabel('槽位').fill('BUTTON_SVID');
      await dialog.getByLabel('所属').fill('');
      await dialog.getByLabel('数据类型').selectOption('F4');
      await dialog.getByLabel('单位').fill('C');
      await dialog.getByRole('button', { name: '确定', exact: true }).click();
      await expectToast(page, /新增状态变量 1901成功/);
      await expect(dialog).toHaveCount(0);
      const addedRow = table.locator('tbody tr').filter({ hasText: 'BUTTON_SVID' });
      await expect(addedRow).toBeVisible();
      await expect(addedRow).toContainText('1901');

      /* 修改：编号锁定，改槽位后保存 */
      await dismissToasts(page);
      await addedRow.getByRole('button', { name: '改', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '修改状态变量' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('编号')).toBeDisabled();
      await dialog.getByLabel('槽位').fill('BUTTON_SVID_EDIT');
      await dialog.getByRole('button', { name: '确定', exact: true }).click();
      await expectToast(page, /修改状态变量 1901成功/);
      await expect(dialog).toHaveCount(0);
      const editedRow = table.locator('tbody tr').filter({ hasText: 'BUTTON_SVID_EDIT' });
      await expect(editedRow).toBeVisible();
      await expect(editedRow).toContainText('1901');

      /* 删除：取消保留，确认后行消失且后端目录也没有了 */
      await dismissToasts(page);
      await editedRow.getByRole('button', { name: '删', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '删除状态变量' });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('1901');
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(editedRow).toBeVisible();

      await editedRow.getByRole('button', { name: '删', exact: true }).click();
      dialog = page.getByRole('dialog', { name: '删除状态变量' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '删除', exact: true }).click();
      await expectToast(page, /删除状态变量 1901成功/);
      await expect(dialog).toHaveCount(0);
      await expect(table.locator('tbody tr').filter({ hasText: 'BUTTON_SVID_EDIT' })).toHaveCount(0);
      await expect.poll(async () => {
        const body = await getJson<{ svids?: { svid: number }[] }>(
          request,
          `/api/v1/sessions/${encodeURIComponent(mainSessionId)}/catalog`,
        );
        return (body.svids ?? []).some((item) => item.svid === 1901);
      }, { timeout: 10_000 }).toBe(false);

      /* 设定值：空值报错；填数值后行变「已设定」；取消后恢复 */
      const pinInput = panel.getByLabel('SVID 1001 的设定值');
      const row1001 = table.locator('tbody tr').filter({
        has: page.locator('input[aria-label="SVID 1001 的设定值"]'),
      });
      await expect(row1001).toContainText('1001');
      const pinButton = row1001.getByRole('button', { name: '设定', exact: true });
      const unpinButton = row1001.getByRole('button', { name: '取消', exact: true });
      await expect(unpinButton).toBeDisabled();

      await dismissToasts(page);
      await pinButton.click();
      await expectToast(page, /设定值必须是数字/);
      await pinInput.fill('123.5');
      await dismissToasts(page);
      await pinButton.click();
      await expectToast(page, /设定 SVID 1001成功/);
      await expect(row1001).toContainText('已设定');
      await expect(unpinButton).toBeEnabled();

      await dismissToasts(page);
      await unpinButton.click();
      await expectToast(page, /取消设定 SVID 1001成功/);
      await expect(row1001).not.toContainText('已设定');
      await expect(unpinButton).toBeDisabled();

      /* 其余两个页签：按钮文案随页签切换，表格有对应目录数据 */
      const catalog = await getJson<{
        reports?: { rptid: number }[];
        ceids?: { ceid: number }[];
      }>(request, `/api/v1/sessions/${encodeURIComponent(mainSessionId)}/catalog`);
      await tabs.getByRole('button', { name: '报告', exact: true }).click();
      await expect(tabs.getByRole('button', { name: '＋ 新增报告', exact: true })).toBeVisible();
      await expect(table.locator('tbody tr').first()).toBeVisible();
      const firstReport = catalog.reports?.[0]?.rptid;
      expect(firstReport, '报告目录应有第一条').toBeDefined();
      await expect(table).toContainText(String(firstReport));

      await tabs.getByRole('button', { name: '采集事件', exact: true }).click();
      await expect(tabs.getByRole('button', { name: '＋ 新增采集事件', exact: true })).toBeVisible();
      await expect(table.locator('tbody tr').first()).toBeVisible();
      const firstCeid = catalog.ceids?.[0]?.ceid;
      expect(firstCeid, '采集事件目录应有第一条').toBeDefined();
      await expect(table).toContainText(String(firstCeid));
    } finally {
      await cleanupSvid();
    }
  });

  /* ───────────────────── F. 工作台设备清单 (#panel-sessions) ───────────────────── */

  test('设备清单 · 单台新建（不自动启动）与行级启动/重启/停止/删除', async ({ page, request }) => {
    const cleanupTemp = async () => {
      await deleteMatchingDevices(request, (name) => name.startsWith('btnnew'));
      await waitNoMatchingDevices(request, (name) => name.startsWith('btnnew')).catch(() => undefined);
    };
    await cleanupTemp();
    try {
      await openWorkbench(page);
      const panel = page.locator('#panel-sessions');
      await dismissToasts(page);
      await panel.getByRole('button', { name: '新建设备', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新增设备' });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('新建设备使用的模板').selectOption('etch');
      await dialog.getByLabel('设备名称').fill('btnnew1');
      await dialog.getByLabel('端口').fill('5634');
      await dialog.getByLabel('Device ID').fill('11');
      /* 新增只建记录：弹框不再提供「立即启动」开关 */
      await expect(dialog.getByLabel('立即启动设备')).toHaveCount(0);
      await expect(dialog.getByLabel('所属区域')).toHaveValue('Default');
      await dialog.getByRole('button', { name: '创建设备', exact: true }).click();
      await expectToast(page, /已新建设备 btnnew1/);
      await expect(dialog).toHaveCount(0);

      const row = deviceRow(page, 'btnnew1');
      await expect(row).toBeVisible({ timeout: 10_000 });
      await expect(row).toContainText('停止');
      await expect(row.getByRole('button', { name: '重启', exact: true })).toBeDisabled();
      await expect(row.getByRole('button', { name: '启动', exact: true })).toBeEnabled();

      /* 启动：按配置创建会话并监听端口 */
      await dismissToasts(page);
      await row.getByRole('button', { name: '启动', exact: true }).click();
      await expectToast(page, /新建会话成功/);
      const stopButton = row.getByRole('button', { name: '停止', exact: true });
      await expect(stopButton).toBeVisible({ timeout: 10_000 });
      await expect(row.getByRole('button', { name: '重启', exact: true })).toBeEnabled();

      /* 重启：按当前配置重载 */
      await dismissToasts(page);
      await row.getByRole('button', { name: '重启', exact: true }).click();
      await expectToast(page, /重启设备 .*成功/);
      await expect(row.getByRole('button', { name: '停止', exact: true })).toBeVisible();

      /* 停止：确认框取消保留运行，确认后回到停止态 */
      await dismissToasts(page);
      await row.getByRole('button', { name: '停止', exact: true }).click();
      let dialogStop = page.getByRole('dialog', { name: '停止设备' });
      await expect(dialogStop).toBeVisible();
      await dialogStop.getByRole('button', { name: '取消', exact: true }).click();
      await expect(dialogStop).toHaveCount(0);
      await expect(row.getByRole('button', { name: '停止', exact: true })).toBeVisible();

      await row.getByRole('button', { name: '停止', exact: true }).click();
      dialogStop = page.getByRole('dialog', { name: '停止设备' });
      await expect(dialogStop).toBeVisible();
      await dialogStop.getByRole('button', { name: '停止', exact: true }).click();
      await expectToast(page, /停止设备 .*成功/);
      await expect(row.getByRole('button', { name: '启动', exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(row).toContainText('停止');

      /* 删除：取消保留行，确认后行消失且配置被删 */
      await dismissToasts(page);
      await row.getByRole('button', { name: '删除', exact: true }).click();
      let dialogDelete = page.getByRole('dialog', { name: '删除设备' });
      await expect(dialogDelete).toBeVisible();
      await expect(dialogDelete).toContainText('设备 btnnew1');
      await dialogDelete.getByRole('button', { name: '取消', exact: true }).click();
      await expect(dialogDelete).toHaveCount(0);
      await expect(row).toBeVisible();

      await row.getByRole('button', { name: '删除', exact: true }).click();
      dialogDelete = page.getByRole('dialog', { name: '删除设备' });
      await expect(dialogDelete).toBeVisible();
      await dialogDelete.getByRole('button', { name: '删除', exact: true }).click();
      await expectToast(page, /已删除 1 台设备/);
      await expect(row).toHaveCount(0);
      await expect.poll(async () => {
        const body = await getJson<{ configs?: { name: string }[] }>(request, '/api/v1/configs');
        return (body.configs ?? []).some((item) => item.name === 'btnnew1.json');
      }, { timeout: 10_000 }).toBe(false);
    } finally {
      await cleanupTemp();
      await restoreRegions(request, regionsSnapshot).catch(() => undefined);
    }
  });

  test('设备清单 · 批量新建、选择态、批量同步取消、批量重启/停止/删除', async ({ page, request }) => {
    const cleanupTemp = async () => {
      await deleteMatchingDevices(request, (name) => name.startsWith('btnbatch'));
      await waitNoMatchingDevices(request, (name) => name.startsWith('btnbatch')).catch(() => undefined);
    };
    await cleanupTemp();
    try {
      await openWorkbench(page);
      const panel = page.locator('#panel-sessions');
      await dismissToasts(page);
      await panel.getByRole('button', { name: '新建设备', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toHaveAttribute('aria-label', '新增设备');
      await dialog.getByLabel('批量新建设备').check();
      await expect(dialog).toHaveAttribute('aria-label', '批量新建设备');
      await dialog.getByLabel('新建设备使用的模板').selectOption('etch');
      await dialog.getByLabel('批量数量').fill('2');
      await dialog.getByLabel('批次前缀').fill('btnbatch');
      await dialog.getByLabel('起始序号').fill('1');
      await dialog.getByLabel('起始端口').fill('5640');
      /* 新增只建记录：弹框不再提供「立即启动」开关 */
      await expect(dialog.getByLabel('立即启动设备')).toHaveCount(0);
      await dialog.getByRole('button', { name: '创建 2 台设备', exact: true }).click();
      await expectToast(page, /已批量新建设备 2 台/);
      await expect(dialog).toHaveCount(0);

      const row1 = deviceRow(page, 'btnbatch1');
      const row2 = deviceRow(page, 'btnbatch2');
      await expect(row1).toBeVisible({ timeout: 10_000 });
      await expect(row2).toBeVisible();
      await expect(row1).toContainText('5640');
      await expect(row2).toContainText('5641');
      /* 批量新增不自动启动：两台都停在停止态，动作列是「启动」 */
      await expect(row1).toContainText('停止');
      await expect(row2).toContainText('停止');
      await expect(row1.getByRole('button', { name: '启动', exact: true })).toBeEnabled();

      /* 逐台点「启动」建会话，再验证后面的批量动作 */
      await dismissToasts(page);
      await row1.getByRole('button', { name: '启动', exact: true }).click();
      await expectToast(page, /新建会话成功/);
      await expect(row1.getByRole('button', { name: '停止', exact: true })).toBeVisible({ timeout: 10_000 });
      await dismissToasts(page);
      await row2.getByRole('button', { name: '启动', exact: true }).click();
      await expectToast(page, /新建会话成功/);
      await expect(row2.getByRole('button', { name: '停止', exact: true })).toBeVisible({ timeout: 10_000 });

      /* 勾选两台 -> 批量按钮启用 */
      const check1 = panel.getByRole('checkbox', { name: '选择 btnbatch1' });
      const check2 = panel.getByRole('checkbox', { name: '选择 btnbatch2' });
      const syncButton = panel.getByRole('button', { name: '批量同步配置', exact: true });
      const reloadButton = panel.getByRole('button', { name: '批量重启', exact: true });
      const stopButton = panel.getByRole('button', { name: '批量停止', exact: true });
      const deleteButton = panel.getByRole('button', { name: '批量删除', exact: true });
      await expect(syncButton).toBeDisabled();
      await expect(reloadButton).toBeDisabled();
      await expect(stopButton).toBeDisabled();
      await expect(deleteButton).toBeDisabled();

      await check1.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 1 台');
      await expect(syncButton).toBeDisabled();
      await expect(reloadButton).toBeEnabled();
      await expect(stopButton).toBeEnabled();
      await expect(deleteButton).toBeEnabled();
      await check2.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 2 台');
      await expect(syncButton).toBeEnabled();

      /* 批量同步配置：可改起始端口/Device ID，点取消关闭且不改任何配置 */
      await syncButton.click();
      let syncDialog = page.getByRole('dialog', { name: '批量同步配置' });
      await expect(syncDialog).toBeVisible();
      await expect(syncDialog).toContainText('以选中的第一台（ses_');
      await expect(syncDialog).toContainText('其余 1 台');
      await expect(syncDialog.getByLabel('起始端口')).toHaveValue('5100');
      await expect(syncDialog.getByLabel('起始 Device ID')).toHaveValue('0');
      await syncDialog.getByLabel('起始端口').fill('5670');
      await syncDialog.getByLabel('起始 Device ID').fill('21');
      await expect(syncDialog.getByLabel('起始端口')).toHaveValue('5670');
      await expect(syncDialog.getByLabel('起始 Device ID')).toHaveValue('21');
      await syncDialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(syncDialog).toHaveCount(0);
      await expect(panel.locator('.table-selection')).toHaveText('已选 2 台');

      /* 确认同步：以第一台为源把第二台配置改成一致（端口 5670 / 设备号 21），
         成功提示后弹框关闭 */
      await dismissToasts(page);
      await syncButton.click();
      syncDialog = page.getByRole('dialog', { name: '批量同步配置' });
      await expect(syncDialog).toBeVisible();
      await expect(syncDialog.getByLabel('起始端口')).toHaveValue('5670');
      await expect(syncDialog.getByLabel('起始 Device ID')).toHaveValue('21');
      await syncDialog.getByRole('button', { name: '开始同步', exact: true }).click();
      await expectToast(page, /已同步 1 台设备/, 15_000);
      await expect(syncDialog).toHaveCount(0);
      await expect.poll(async () => {
        const snapshot = await getJson<{ text?: string }>(request, '/api/v1/configs/btnbatch2.json');
        const root = JSON.parse(snapshot.text ?? '{}') as JsonObject;
        return `${root.session?.port}/${root.session?.deviceId}`;
      }, { timeout: 10_000 }).toBe('5670/21');

      /* 批量重启 */
      await dismissToasts(page);
      await reloadButton.click();
      await expectToast(page, /批量重启完成：成功 2，失败 0/, 15_000);
      await expect(row1).toBeVisible({ timeout: 10_000 });
      await expect(row2).toBeVisible();

      /* 重置选择后批量停止：先取消，再确认 */
      if (!(await check1.isChecked())) {
        await check1.check();
      }
      if (!(await check2.isChecked())) {
        await check2.check();
      }
      await expect(panel.locator('.table-selection')).toHaveText('已选 2 台');
      await stopButton.click();
      let stopDialog = page.getByRole('dialog', { name: '停止设备' });
      await expect(stopDialog).toBeVisible();
      await expect(stopDialog).toContainText('停止选中的 2 台设备');
      await stopDialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(stopDialog).toHaveCount(0);
      await expect(row1.getByRole('button', { name: '停止', exact: true })).toBeVisible();

      await stopButton.click();
      stopDialog = page.getByRole('dialog', { name: '停止设备' });
      await expect(stopDialog).toBeVisible();
      await stopDialog.getByRole('button', { name: '停止', exact: true }).click();
      await expectToast(page, /批量断开完成：成功 2，失败 0/, 15_000);
      await expect(row1.getByRole('button', { name: '启动', exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(row2.getByRole('button', { name: '启动', exact: true })).toBeVisible();

      /* 只选一台时：同步不可用，重启/停止/删除仍可用；两台都选则同步可用 */
      await check1.check();
      await check2.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 2 台');
      await check2.uncheck();
      await expect(panel.locator('.table-selection')).toHaveText('已选 1 台');
      await expect(syncButton).toBeDisabled();
      await expect(reloadButton).toBeEnabled();
      await expect(stopButton).toBeEnabled();
      await expect(deleteButton).toBeEnabled();
      await check2.check();
      await expect(panel.locator('.table-selection')).toHaveText('已选 2 台');
      await expect(syncButton).toBeEnabled();

      /* 批量删除：取消保留，确认后两台都消失 */
      await dismissToasts(page);
      await deleteButton.click();
      let deleteDialog = page.getByRole('dialog', { name: '删除设备' });
      await expect(deleteDialog).toBeVisible();
      await expect(deleteDialog).toContainText('删除选中的 2 台设备');
      await deleteDialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(deleteDialog).toHaveCount(0);
      await expect(row1).toBeVisible();

      await deleteButton.click();
      deleteDialog = page.getByRole('dialog', { name: '删除设备' });
      await expect(deleteDialog).toBeVisible();
      await deleteDialog.getByRole('button', { name: '删除', exact: true }).click();
      await expectToast(page, /已删除 2 台设备/);
      await expect(row1).toHaveCount(0);
      await expect(row2).toHaveCount(0);
      await expect.poll(async () => {
        const body = await getJson<{ configs?: { name: string }[] }>(request, '/api/v1/configs');
        return (body.configs ?? []).filter((item) => item.name.startsWith('btnbatch')).length;
      }, { timeout: 10_000 }).toBe(0);
    } finally {
      await cleanupTemp();
      await restoreRegions(request, regionsSnapshot).catch(() => undefined);
    }
  });

  test('设备清单 · 行级上线/下线、搜索、状态筛选与表头排序', async ({ page, request }) => {
    await ensureLinkOffline(request);
    await openWorkbench(page);
    const panel = page.locator('#panel-sessions');
    const rowMain = deviceRow(page, 'BTN-RUN');
    const rowSecond = deviceRow(page, 'BTN-RUN2');
    await expect(rowMain).toBeVisible();
    await expect(rowSecond).toBeVisible();

    /* 主设备已连主机但离线：行内出现「上线」；第二台没连主机：状态是「启动」，没有上线/下线 */
    await expect(rowMain).toContainText('离线');
    await expect(rowMain.getByRole('button', { name: '上线', exact: true })).toBeVisible();
    await expect(rowMain.getByRole('button', { name: '下线', exact: true })).toHaveCount(0);
    await expect(rowSecond).toContainText('启动');
    await expect(rowSecond.getByRole('button', { name: '上线', exact: true })).toHaveCount(0);
    await expect(rowSecond.getByRole('button', { name: '下线', exact: true })).toHaveCount(0);
    await expect(rowSecond.getByRole('button', { name: '停止', exact: true })).toBeVisible();

    /* 搜索：会话 id / 配置名 / 无匹配空态 */
    const search = panel.getByLabel('搜索设备名 / 会话 id / 状态');
    const rows = panel.locator('table.data-table tbody tr');
    await search.fill(mainSessionId);
    await expect(rows).toHaveCount(1);
    await expect(rowMain).toBeVisible();
    await search.fill('btn-run2.json');
    await expect(rows).toHaveCount(1);
    await expect(rowSecond).toBeVisible();
    await expect(rowMain).toHaveCount(0);
    await search.fill('no-such-device');
    await expect(rows).toHaveCount(0);
    await expect(panel.getByText('没有匹配「no-such-device」的行')).toBeVisible();
    await search.fill('');
    await expect(rowMain).toBeVisible();
    await expect(rowSecond).toBeVisible();

    /* 状态筛选：离线只留主设备，启动只留第二台，在线无行 */
    const stateSelect = panel.getByLabel('按状态筛选设备');
    await search.fill('btn-run');
    await expect(rows).toHaveCount(2);
    await stateSelect.selectOption('offline');
    await expect(rows).toHaveCount(1);
    await expect(rowMain).toBeVisible();
    await expect(rowSecond).toHaveCount(0);
    await stateSelect.selectOption('started');
    await expect(rows).toHaveCount(1);
    await expect(rowSecond).toBeVisible();
    await expect(rowMain).toHaveCount(0);
    await stateSelect.selectOption('online');
    await expect(rows).toHaveCount(0);
    await stateSelect.selectOption('');
    await search.fill('');
    await expect(rowMain).toBeVisible();
    await expect(rowSecond).toBeVisible();

    /* 行级上线：在线、按钮切成下线；状态筛选在线只留主设备 */
    await dismissToasts(page);
    await rowMain.getByRole('button', { name: '上线', exact: true }).click();
    await expectToast(page, /已上线/);
    await expect(rowMain).toContainText('在线', { timeout: 10_000 });
    await expect(rowMain.getByRole('button', { name: '下线', exact: true })).toBeVisible();
    await search.fill('btn-run');
    await stateSelect.selectOption('online');
    await expect(rows).toHaveCount(1);
    await expect(rowMain).toBeVisible();
    await expect(rowSecond).toHaveCount(0);
    await stateSelect.selectOption('');
    await search.fill('');

    /* 行级下线：提示已下线，后端控制状态不再是 ONLINE；链路还在（hasPeer=true），
       行回到「离线」并保留「上线」入口 */
    await dismissToasts(page);
    await rowMain.getByRole('button', { name: '下线', exact: true }).click();
    await expectToast(page, /已下线/);
    await expect.poll(async () => (await getSessionById(request, mainSessionId))?.controlState, {
      timeout: 10_000,
    }).not.toBe('ONLINE');
    await expect(rowMain).toContainText('离线', { timeout: 10_000 });
    await expect(rowMain.getByRole('button', { name: '上线', exact: true })).toBeVisible();
    await expect(rowMain.getByRole('button', { name: '下线', exact: true })).toHaveCount(0);

    /* 表头排序按钮：设备 升序 -> 降序 -> 取消；端口 升序 -> 降序；最后恢复设备升序 */
    const table = panel.locator('table.data-table');
    const deviceHeader = table.locator('th:has(button[title="按「设备」排序"])');
    const deviceSort = table.locator('button[title="按「设备」排序"]');
    await expect(deviceHeader).toHaveAttribute('aria-sort', 'ascending');
    await deviceSort.click();
    await expect(deviceHeader).toHaveAttribute('aria-sort', 'descending');
    await deviceSort.click();
    await expect(deviceHeader).toHaveAttribute('aria-sort', 'none');
    await deviceSort.click();
    await expect(deviceHeader).toHaveAttribute('aria-sort', 'ascending');

    const portHeader = table.locator('th:has(button[title="按「端口」排序"])');
    const portSort = table.locator('button[title="按「端口」排序"]');
    await portSort.click();
    await expect(portHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(deviceHeader).toHaveAttribute('aria-sort', 'none');
    await portSort.click();
    await expect(portHeader).toHaveAttribute('aria-sort', 'descending');
    await deviceSort.click();
    await expect(deviceHeader).toHaveAttribute('aria-sort', 'ascending');

    /* 恢复在线态，便于后续用例 */
    await ensureOnline(request);
  });

  test('设备清单 · 新建区域、区域归属与筛选、导出 CSV、导入 CSV', async ({ page, request }) => {
    await restoreRegions(request, regionsSnapshot);
    /* 准备一份不占端口的临时配置用于 CSV 导入 */
    await deleteMatchingDevices(request, (name) => name === 'btnimp.json');
    await waitNoMatchingDevices(request, (name) => name === 'btnimp.json');
    await configureFromTemplate(request, 'btnimp.json', 'etch', (root) => {
      root.session = { ...(root.session ?? {}), id: 'btnimp', port: 5655, bindHost: '127.0.0.1' };
      root.equipment = { ...(root.equipment ?? {}), name: 'BTN-IMP' };
    });
    let importRowRemoved = false;
    try {
      await openWorkbench(page);
      const panel = page.locator('#panel-sessions');
      await expect(panel.locator('table.data-table tbody tr').first()).toBeVisible();

      /* 新建区域：取消不新增；创建后出现在筛选下拉并自动筛选 */
      const regionFilter = panel.getByLabel('按区域筛选设备');
      await expect(regionFilter).toHaveValue('');
      await regionFilter.selectOption('__new__');
      let dialog = page.getByRole('dialog', { name: '新建区域' });
      await expect(dialog).toBeVisible();
      const createRegionButton = dialog.getByRole('button', { name: '创建', exact: true });
      await expect(createRegionButton).toBeDisabled();
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(regionFilter).toHaveValue('');
      const optionsAfterCancel = await regionFilter.locator('option').allTextContents();
      expect(optionsAfterCancel).not.toContain(TEST_REGION);

      await regionFilter.selectOption('__new__');
      dialog = page.getByRole('dialog', { name: '新建区域' });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('区域名称').fill(TEST_REGION);
      await expect(createRegionButton).toBeEnabled();
      await createRegionButton.click();
      await expect(dialog).toHaveCount(0);
      await expect(regionFilter).toHaveValue(TEST_REGION);
      await expect(regionFilter.locator('option', { hasText: TEST_REGION })).toHaveCount(1);
      await expect(panel.getByText(/暂无设备/)).toBeVisible();

      /* 把第二台设备归到新区域：侧栏出现新区域分组，筛选只显示它 */
      await regionFilter.selectOption('');
      const rowSecond = deviceRow(page, 'BTN-RUN2');
      await expect(rowSecond).toBeVisible();
      const regionCell = rowSecond.getByLabel('BTN-RUN2 的区域');
      await expect(regionCell).toHaveValue('Default');
      await regionCell.selectOption(TEST_REGION);
      await expect(regionCell).toHaveValue(TEST_REGION);
      const sideRegion = page.locator('.sidenav .nav-region-name', { hasText: TEST_REGION });
      await expect(sideRegion).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('.sidenav .nav-item', { hasText: 'BTN-RUN2' }).first()).toBeVisible();

      await regionFilter.selectOption(TEST_REGION);
      const rows = panel.locator('table.data-table tbody tr');
      await expect(rows).toHaveCount(1);
      await expect(rowSecond).toBeVisible();
      await expect(deviceRow(page, 'BTN-RUN')).toHaveCount(0);
      await regionFilter.selectOption('');
      await expect(deviceRow(page, 'BTN-RUN')).toBeVisible();

      /* 导出 CSV */
      await dismissToasts(page);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        panel.locator('.table-toolbar button[aria-label="导出 CSV"]').click(),
      ]);
      expect(download.suggestedFilename()).toBe('sessions.csv');
      const downloadPath = await download.path();
      expect(downloadPath, 'sessions.csv 下载路径').toBeTruthy();
      const csvText = readFileSync(downloadPath as string, 'utf8');
      expect(csvText).toContain('配置');
      expect(csvText).toContain('BTN-RUN');
      expect(csvText).toContain('BTN-RUN2');
      await expectToast(page, /已导出/);

      /* 导入 CSV：按「配置」列创建会话，行出现且提示成功 */
      await dismissToasts(page);
      await panel.locator('input[type="file"]').setInputFiles({
        name: 'import.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('配置\r\nbtnimp.json\r\n', 'utf8'),
      });
      await expectToast(page, /已按配置导入 1 个会话/, 15_000);
      const importedRow = deviceRow(page, 'BTN-IMP');
      await expect(importedRow).toBeVisible({ timeout: 10_000 });
      await expect(importedRow).toContainText('启动');

      /* 删除导入的设备，行消失 */
      await dismissToasts(page);
      await importedRow.getByRole('button', { name: '删除', exact: true }).click();
      const deleteDialog = page.getByRole('dialog', { name: '删除设备' });
      await expect(deleteDialog).toBeVisible();
      await deleteDialog.getByRole('button', { name: '删除', exact: true }).click();
      await expectToast(page, /已删除 1 台设备/);
      await expect(importedRow).toHaveCount(0);
      importRowRemoved = true;
    } finally {
      if (!importRowRemoved) {
        await deleteMatchingDevices(request, (name) => name === 'btnimp.json').catch(() => undefined);
      }
      await deleteMatchingDevices(request, (name) => name === 'btnimp.json').catch(() => undefined);
      await restoreRegions(request, regionsSnapshot).catch(() => undefined);
    }
  });
});

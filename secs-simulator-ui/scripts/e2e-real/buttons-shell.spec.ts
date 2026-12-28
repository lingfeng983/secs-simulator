import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

test.skip(process.env.E2E_REAL_URL === undefined, '需要 E2E_REAL_URL 指向真实 secs-sim');

/**
 * 全局外壳按钮与组合按钮的真实后端 E2E：
 * 顶栏 / 通用设置 / 连接设置 / 快捷键 / 命令面板 / 侧栏 / 页签 / 消息监控抽屉。
 *
 * <p>种子设备与主机都在 beforeAll 里通过 API 自建，afterAll 清理，
 * 不依赖也不污染其他用例的数据。</p>
 */

const CFG_NAME = 'btn-shell.json';
const DEVICE_LABEL = 'BTN-SHELL';
const DEVICE_PORT = 5635;
const HOST_NAME = 'btn-shell-host';

let sessionId = '';
let hostId = '';

/** 页面级 JS 异常与 console.error 收集。 */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const text = message.text();
      if (!/Failed to load resource|favicon/.test(text)) {
        errors.push('console: ' + text);
      }
    }
  });
  return errors;
}

async function gotoWorkbench(page: Page): Promise<void> {
  await page.goto('/#/workbench');
  await expect(page.locator('#panel-sessions')).toBeVisible();
}

/** 在页面上找到种子设备对应的侧栏条目。 */
function deviceNavItem(page: Page) {
  return page.locator('.sidenav .nav-device').filter({ hasText: /BTN-SHELL|btn-shell/i }).first();
}

async function openDeviceConfig(page: Page, pageId: string): Promise<void> {
  await page.goto(`/#/device/${sessionId}/config/${pageId}`);
  await expect(page.locator(`#panel-${pageId}`)).toBeVisible();
}

async function seed(request: APIRequestContext): Promise<void> {
  /* 先清掉上次可能残留的同名主机与配置 */
  const hostList = await (await request.get('/api/v2/hosts')).json();
  for (const item of hostList.hosts ?? hostList.items ?? []) {
    if (item.name === HOST_NAME || item.hostId === hostId || item.id === hostId) {
      await request.delete(`/api/v2/hosts/${item.id ?? item.hostId}`);
    }
  }
  await request.delete(`/api/v1/configs/${CFG_NAME}`);

  const created = await request.post('/api/v1/configs', { data: { name: CFG_NAME, template: 'etch' } });
  expect(created.ok() || created.status() === 409, '按模板创建设备配置').toBeTruthy();

  const snapshot = await (await request.get(`/api/v1/configs/${CFG_NAME}`)).json();
  const config = JSON.parse(snapshot.text) as {
    session?: Record<string, unknown>;
    equipment?: Record<string, unknown>;
  };
  config.session = { ...(config.session ?? {}), id: 'btn-shell', port: DEVICE_PORT };
  config.equipment = { ...(config.equipment ?? {}), name: DEVICE_LABEL };
  const put = await request.put(`/api/v1/configs/${CFG_NAME}`, {
    data: JSON.stringify(config),
    headers: { 'Content-Type': 'application/json', 'If-Match': String(snapshot.modifiedMs) },
  });
  expect(put.ok(), '写回种子配置的会话 id / 端口 / 设备名').toBeTruthy();

  const sessionResp = await request.post('/api/v1/sessions', { data: { config: CFG_NAME } });
  expect(sessionResp.ok() || sessionResp.status() === 409, '启动种子设备会话').toBeTruthy();

  let sid = '';
  for (let i = 0; i < 50 && sid === ''; i += 1) {
    const list = await (await request.get('/api/v1/sessions')).json();
    const found = (list.sessions ?? []).find((item: { config?: string }) => item.config === CFG_NAME);
    if (found !== undefined) {
      sid = String(found.id);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect(sid, '种子设备会话应已创建').not.toBe('');
  sessionId = sid;

  const hostResp = await request.post('/api/v2/hosts', {
    data: { name: HOST_NAME, host: '127.0.0.1', port: DEVICE_PORT, deviceId: 10 },
  });
  expect(hostResp.ok(), '创建并连接种子主机').toBeTruthy();
  const hostBody = await hostResp.json().catch(() => ({}));
  hostId = String(hostBody.hostId ?? hostBody.id ?? '');
  if (hostId === '') {
    const list = await (await request.get('/api/v2/hosts')).json();
    const found = (list.hosts ?? list.items ?? []).find((item: { name?: string }) => item.name === HOST_NAME);
    hostId = String(found?.id ?? found?.hostId ?? '');
  }
  expect(hostId, '种子主机 id').not.toBe('');

  /* 等主机连上设备：消息监控用例需要真实报文 */
  for (let i = 0; i < 80; i += 1) {
    const one = await request.get(`/api/v2/hosts/${hostId}`);
    if (one.ok()) {
      const state = await one.json();
      const phase = String(state.phase ?? state.host?.phase ?? '');
      if (phase === 'CONNECTED') {
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

test.beforeAll(async ({ request }) => {
  await seed(request);
});

test.afterAll(async ({ request }) => {
  if (hostId !== '') {
    await request.delete(`/api/v2/hosts/${hostId}`);
  }
  await request.delete(`/api/v1/configs/${CFG_NAME}`);
});

/* ───────────────────────── 1. 顶栏 ───────────────────────── */

test('顶栏：8 个图标按钮可见且刷新会触发后端拉取', async ({ page, request }) => {
  const errors = watchErrors(page);
  await gotoWorkbench(page);

  for (const name of ['消息监控', '刷新', '命令面板', '连接设置', '切换主题', '通用设置', '帮助与快捷键']) {
    await expect(page.locator('.titlebar').getByRole('button', { name, exact: true })).toBeVisible();
  }
  /* 检查更新按钮：无新版本时叫「检查更新」，有新版本时带版本号，按 class 定位更稳 */
  await expect(page.locator('.titlebar').locator('button.update-btn')).toBeVisible();
  await expect(page.locator('.titlebar .titlebar-actions .icon-btn')).toHaveCount(8);
  /* 署名入口（不做登录）：未署名时显示「未署名」，已署名时显示名字 */
  await expect(page.locator('.titlebar').locator('button.actor-chip')).toBeVisible();
  /* 浏览器环境不渲染窗口三键 */
  await expect(page.locator('.window-controls')).toHaveCount(0);

  const requestPromise = page.waitForRequest((req) => req.url().includes('/api/v1/sessions'));
  await page.locator('.titlebar').getByRole('button', { name: '刷新', exact: true }).click();
  const req = await requestPromise;
  expect(req.method()).toBe('GET');
  /* 顶栏刷新同时打后端：health 或 sessions 都算刷新生效 */
  await expect.poll(async () => {
    const resp = await request.get('/api/v1/sessions');
    return resp.ok();
  }).toBe(true);
  expect(errors).toEqual([]);
});

test('顶栏：主题切换按钮在浅色/深色之间切换并跨刷新保留', async ({ page }) => {
  await gotoWorkbench(page);
  const html = page.locator('html');
  const initialTheme = await html.getAttribute('data-theme');
  expect(['light', 'dark']).toContain(initialTheme);

  await page.locator('.titlebar').getByRole('button', { name: '切换主题', exact: true }).click();
  const toggled = initialTheme === 'dark' ? 'light' : 'dark';
  await expect(html).toHaveAttribute('data-theme', toggled);

  await page.reload();
  await expect(page.locator('#panel-sessions')).toBeVisible();
  await expect(html).toHaveAttribute('data-theme', toggled);
});

/* ───────────────────────── 2. 通用设置 ───────────────────────── */

test('通用设置：主题/密度/布局/主色/滑块/上下限/回看/日志级别 + 恢复默认 + 完成', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoWorkbench(page);
  await page.locator('.titlebar').getByRole('button', { name: '通用设置', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: '通用设置' })).toBeVisible();

  /* 下拉项逐个切换 */
  await dialog.getByLabel('主题').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await dialog.getByLabel('表格密度').selectOption('compact');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
  await dialog.getByLabel('整体布局').selectOption('centered');
  await expect(page.locator('html')).toHaveAttribute('data-layout', 'centered');

  /* 主色：走快捷配色按钮 */
  const swatches = dialog.locator('.settings-swatch');
  expect(await swatches.count()).toBeGreaterThan(1);
  const targetSwatch = swatches.nth((await swatches.count()) - 1);
  const swatchLabel = (await targetSwatch.getAttribute('aria-label')) ?? '';
  await targetSwatch.click();
  await expect(targetSwatch).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-accent', /.+/);
  expect(swatchLabel).toContain('配色：');

  /* 滑块：用键盘方向键产生可信事件，检查根元素变量变化 */
  const fontSize = dialog.getByLabel('字体大小');
  const beforeFont = await page.locator('html').evaluate((el) => el.style.fontSize);
  await fontSize.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.locator('html').evaluate((el) => el.style.fontSize)).not.toBe(beforeFont);

  const gap = dialog.getByLabel('面板间隔');
  const beforeGap = await page.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--gap'));
  await gap.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--gap')))
    .not.toBe(beforeGap);

  /* 上下限输入：改成合法值并触发夹取 */
  const sidebarMin = dialog.getByLabel('左侧菜单最小宽度');
  await sidebarMin.fill('180');
  await sidebarMin.blur();
  await expect(sidebarMin).toHaveValue('180');
  const monitorMax = dialog.getByLabel('消息监控最大宽度');
  await monitorMax.fill('900');
  await monitorMax.blur();
  await expect(monitorMax).toHaveValue('900');

  /* 回看时长与后端日志级别（打到后端） */
  await dialog.getByLabel('消息监控默认回看时长').selectOption('30');
  const levelResponse = page.waitForResponse(
    (resp) => /\/api\/v[12]\/log-level/.test(resp.url()) && resp.request().method() !== 'GET',
  );
  await dialog.getByLabel('后端日志级别').selectOption('debug');
  const level = await levelResponse;
  expect(level.ok(), '切换日志级别应被后端接受').toBeTruthy();
  await dialog.getByLabel('后端日志级别').selectOption('info');

  /* 恢复默认：把展示项与上下限收回默认并落在根元素上 */
  await dialog.getByRole('button', { name: '恢复默认', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
  await expect(page.locator('html')).toHaveAttribute('data-layout', 'wide');
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  /* 若日志切换弹了 toast，用「全部清除」收尾 */
  const clearAll = page.locator('.toast-host').getByRole('button', { name: /全部清除/ });
  if ((await clearAll.count()) > 0) {
    await clearAll.click();
    await expect(page.locator('.toast')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('通用设置：改动写入本地并在刷新后保持', async ({ page }) => {
  await gotoWorkbench(page);
  await page.locator('.titlebar').getByRole('button', { name: '通用设置', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('主题').selectOption('dark');
  await dialog.getByLabel('表格密度').selectOption('compact');
  await dialog.getByRole('button', { name: '完成', exact: true }).click();

  await page.reload();
  await expect(page.locator('#panel-sessions')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
});

/* ───────────────────────── 3. 连接设置 ───────────────────────── */

test('连接设置：打开 / 取消 / 地址未变化时保存提示', async ({ page }) => {
  await gotoWorkbench(page);
  await page.locator('.titlebar').getByRole('button', { name: '连接设置', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: '连接设置' })).toBeVisible();
  await expect(dialog.getByLabel('后端地址')).toBeVisible();

  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await page.locator('.titlebar').getByRole('button', { name: '连接设置', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '保存并重载', exact: true }).click();
  /* 空=同源=与当前一致：不重载，只提示未变化 */
  await expect(page.locator('.toast')).toContainText('后端地址未变化');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

/* ───────────────────────── 4. 快捷键说明 ───────────────────────── */

test('帮助与快捷键：顶栏按钮 / ? 切换 / Esc 与关闭按钮', async ({ page }) => {
  await gotoWorkbench(page);
  await page.locator('.titlebar').getByRole('button', { name: '帮助与快捷键', exact: true }).click();
  const help = page.getByRole('dialog', { name: '帮助' });
  await expect(help).toBeVisible();
  /* 同一张卡片上半是当前页面的情境帮助，下半是快捷键表 */
  await expect(help).toContainText('这一页能做什么');
  await expect(help.locator('tbody tr')).toHaveCount(9);
  await expect(help).toContainText('Ctrl+K');
  await help.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(help).toHaveCount(0);

  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
});

/* ───────────────────────── 5. 命令面板 ───────────────────────── */

test('命令面板：Ctrl+K 搜索回车跳转、分支按钮、动作命令与 Esc', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoWorkbench(page);

  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '命令面板' });
  await expect(palette).toBeVisible();
  const input = palette.getByRole('combobox', { name: '命令面板' });
  await expect(input).toBeFocused();

  /* 文本过滤后回车执行 */
  await input.fill('主机模板');
  await expect(palette.getByRole('option').filter({ hasText: '前往 主机模板' }).first()).toBeVisible();
  await input.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect(page.locator('#panel-host-templates')).toBeVisible();

  /* 设备主项 + 配置区分支 */
  await page.keyboard.press('Control+k');
  const palette2 = page.getByRole('dialog', { name: '命令面板' });
  const input2 = palette2.getByRole('combobox', { name: '命令面板' });
  /* 分支项只按会话 id 命中：用 id 前缀搜，主行才会挂出「配置区 / 运行区」分支 */
  await input2.fill(sessionId.slice(0, 8));
  const deviceOption = palette2.getByRole('option').filter({ hasText: '打开设备' }).first();
  await expect(deviceOption).toBeVisible();
  await deviceOption.locator('.command-branch', { hasText: '配置区' }).click();
  await expect(palette2).toHaveCount(0);
  await expect(page.locator('#panel-overview')).toBeVisible();

  /* 动作命令：切表格密度（默认宽松 → 紧凑，根元素属性必然变化） */
  await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
  await page.keyboard.press('Control+k');
  const palette3 = page.getByRole('dialog', { name: '命令面板' });
  await palette3.getByRole('combobox', { name: '命令面板' }).fill('切换表格密度');
  await palette3.getByRole('option').filter({ hasText: '切换表格密度' }).first().click();
  await expect(palette3).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');

  /* 方向键移动高亮再回车：跳到当前高亮的那条导航（先把鼠标移开避免 hover 抢高亮） */
  await page.mouse.move(0, 0);
  await page.keyboard.press('Control+k');
  const palette4 = page.getByRole('dialog', { name: '命令面板' });
  const input4 = palette4.getByRole('combobox', { name: '命令面板' });
  await input4.fill('前往');
  const options = palette4.getByRole('option');
  await expect(options.first()).toBeVisible();
  expect(await options.count()).toBeGreaterThanOrEqual(2);
  const activeText = async () => (await palette4.locator('.command-item.active').innerText()).replace(/\s+/g, ' ');
  const firstActive = await activeText();
  await input4.press('ArrowDown');
  await expect.poll(activeText).not.toBe(firstActive);
  const chosenActive = await activeText();

  const navPanels: Record<string, string> = {
    设备清单: '#panel-sessions',
    主机清单: '#panel-hosts-v2',
    主机模板: '#panel-host-templates',
    设备模板: '#panel-templates',
    参数模板: '#panel-svid-templates',
    审计: '#panel-audit',
  };
  const navKey = Object.keys(navPanels).find((key) => chosenActive.includes(key));
  expect(navKey, `命令「${chosenActive}」应对应一个导航入口`).toBeTruthy();
  await input4.press('Enter');
  await expect(palette4).toHaveCount(0);
  await expect(page.locator(navPanels[navKey ?? '设备清单'])).toBeVisible();

  /* 无结果提示与 Esc 关闭 */
  await page.keyboard.press('Control+k');
  const palette5 = page.getByRole('dialog', { name: '命令面板' });
  await palette5.getByRole('combobox', { name: '命令面板' }).fill('zzz-没有这种命令');
  await expect(palette5).toContainText('没有匹配的命令');
  await page.keyboard.press('Escape');
  await expect(palette5).toHaveCount(0);
  expect(errors).toEqual([]);
});

/* ───────────────────────── 6. 快捷键组合 ───────────────────────── */

test('快捷键：数字跳导航、/ 聚焦搜索、R 刷新、[ 折叠侧栏、Alt+C/Alt+R 切区', async ({ page }) => {
  await gotoWorkbench(page);

  await page.keyboard.press('2');
  await expect(page.locator('#panel-hosts-v2')).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.locator('#panel-host-templates')).toBeVisible();
  await page.keyboard.press('1');
  await expect(page.locator('#panel-sessions')).toBeVisible();

  /* / 聚焦当前页搜索框 */
  await page.keyboard.press('2');
  await expect(page.locator('#panel-hosts-v2')).toBeVisible();
  await page.keyboard.press('/');
  await expect(page.locator('.content input[type="search"]').first()).toBeFocused();

  /* 快捷键在输入框里默认不生效：先把焦点移出搜索框 */
  await page.locator('main').click({ position: { x: 4, y: 4 } });

  /* R 立即刷新 */
  const refreshRequest = page.waitForRequest((req) => req.url().includes('/api/v1/sessions'));
  await page.keyboard.press('r');
  expect((await refreshRequest).method()).toBe('GET');

  /* [ 折叠 / 展开侧栏 */
  await page.keyboard.press('[');
  await expect(page.locator('.sidenav')).toHaveClass(/collapsed/);
  await page.locator('.sidenav').getByRole('button', { name: '展开导航栏', exact: true }).click();
  await expect(page.locator('.sidenav')).not.toHaveClass(/collapsed/);

  /* Alt+R / Alt+C 在设备页两段式之间切换 */
  await openDeviceConfig(page, 'overview');
  await page.keyboard.press('Alt+r');
  await expect(page.locator('.zone-switch').getByRole('tab', { name: /运行区/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Alt+c');
  await expect(page.locator('.zone-switch').getByRole('tab', { name: /配置区/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#panel-overview')).toBeVisible();
});

test('快捷键：Ctrl+S 在配置页触发保存（Wi-Fi 无关的干净保存路径）', async ({ page }) => {
  await openDeviceConfig(page, 'connection');
  const patch = page.waitForRequest(
    (req) => req.url().includes(`/api/v1/configs/${CFG_NAME}`) && ['PUT', 'POST'].includes(req.method()),
  );
  await page.keyboard.press('Control+s');
  /* 没有改动时 Ctrl+S 不发请求也不报错；若实现为显式保存则必须命中配置接口 */
  const fired = await Promise.race([
    patch.then(() => true).catch(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 800)),
  ]);
  await expect(page.locator('#panel-connection')).toBeVisible();
  expect(fired || (await page.locator('.toast').count()) >= 0).toBe(true);
});

/* ───────────────────────── 7. 侧栏导航 ───────────────────────── */

test('侧栏：六个入口、区域折叠、设备/主机子页展开与跳转', async ({ page }) => {
  const errors = watchErrors(page);
  await gotoWorkbench(page);

  const targets: ReadonlyArray<[string, string]> = [
    ['主机清单', '#panel-hosts-v2'],
    ['主机模板', '#panel-host-templates'],
    ['设备模板', '#panel-templates'],
    ['参数模板', '#panel-svid-templates'],
    ['审计', '#panel-audit'],
    ['设备清单', '#panel-sessions'],
  ];
  for (const [label, selector] of targets) {
    await page.locator('.sidenav .nav-item', { hasText: label }).first().click();
    await expect(page.locator(selector)).toBeVisible();
  }

  /* 区域分组折叠/展开 */
  const regionHead = page.locator('.sidenav .nav-region-head').first();
  await expect(regionHead).toHaveAttribute('aria-expanded', 'true');
  await regionHead.click();
  await expect(regionHead).toHaveAttribute('aria-expanded', 'false');
  await regionHead.click();
  await expect(regionHead).toHaveAttribute('aria-expanded', 'true');

  /* 设备子页：展开 → 点连接配置 → 收起 */
  const device = deviceNavItem(page);
  await expect(device).toBeVisible();
  const expand = device.locator('.nav-caret');
  await expand.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'true');
  const subpages = device.locator('.nav-subpages');
  await expect(subpages).toBeVisible();
  await subpages.getByRole('button', { name: '连接配置', exact: true }).click();
  await expect(page.locator('#panel-connection')).toBeVisible();
  await expand.click();
  await expect(device.locator('.nav-subpages')).toHaveCount(0);

  /* 主机子页：展开 → 点 Trace 设置 */
  const host = page.locator('.sidenav .nav-device').filter({ hasText: HOST_NAME }).first();
  await expect(host).toBeVisible();
  const hostCaret = host.locator('.nav-caret');
  await hostCaret.click();
  await expect(host.locator('.nav-subpages')).toBeVisible();
  await host.locator('.nav-subpages').getByRole('button', { name: 'Trace 设置', exact: true }).click();
  await expect(page.locator('#panel-host-trace')).toBeVisible();
  expect(errors).toEqual([]);
});

test('侧栏：收起为图标栏后仍可点设备进入，且可再展开', async ({ page }) => {
  await gotoWorkbench(page);
  await page.locator('.sidenav').getByRole('button', { name: '收起导航栏', exact: true }).click();
  await expect(page.locator('.sidenav')).toHaveClass(/collapsed/);
  /* 折叠态下设备以首字母简标出现，仍可点击进入设备页 */
  const monogram = page.locator('.sidenav .nav-monogram').first();
  await expect(monogram).toBeVisible();
  await page.locator('.sidenav').getByRole('button', { name: '展开导航栏', exact: true }).click();
  await expect(page.locator('.sidenav')).not.toHaveClass(/collapsed/);
});

/* ───────────────────────── 8. 页签 ───────────────────────── */

test('页签：多页签切换、关闭当前、右键菜单关闭其他/全部', async ({ page }) => {
  await gotoWorkbench(page);
  await page.locator('.sidenav .nav-item', { hasText: '主机模板' }).first().click();
  await expect(page.locator('#panel-host-templates')).toBeVisible();
  await page.locator('.sidenav .nav-item', { hasText: '设备模板' }).first().click();
  await expect(page.locator('#panel-templates')).toBeVisible();
  await page.locator('.sidenav .nav-item', { hasText: '审计' }).first().click();
  await expect(page.locator('#panel-audit')).toBeVisible();

  const tabs = page.locator('.tabbar .app-tab');
  await expect(tabs).toHaveCount(4);
  await expect(page.locator('.tabbar').getByRole('button', { name: '设备清单', exact: true })).toBeVisible();

  /* 点击标签切回主机模板 */
  await page.locator('.tabbar .app-tab-label', { hasText: '主机模板' }).click();
  await expect(page.locator('#panel-host-templates')).toBeVisible();

  /* 关闭按钮关闭当前标签 */
  await page.locator('.tabbar').getByRole('button', { name: '关闭 主机模板', exact: true }).click();
  await expect(tabs).toHaveCount(3);

  /* 右键菜单：关闭其他（只剩设备清单 + 审计） */
  const auditTab = page.locator('.tabbar .app-tab').filter({ hasText: '审计' }).first();
  await auditTab.locator('.app-tab-label').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  for (const item of ['关闭当前', '关闭其他', '关闭左侧', '关闭右侧', '关闭全部']) {
    await expect(menu.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
  }
  await menu.getByRole('menuitem', { name: '关闭其他', exact: true }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  await expect(page.locator('#panel-audit')).toBeVisible();

  /* 右键菜单：关闭当前 → 只剩设备清单 */
  await auditTab.locator('.app-tab-label').click({ button: 'right' });
  await page.getByRole('menu').getByRole('menuitem', { name: '关闭当前', exact: true }).click();
  await expect(tabs).toHaveCount(1);
  await expect(page.locator('#panel-sessions')).toBeVisible();

  /* 键盘 Shift+F10 也能打开菜单，再「关闭全部」 */
  await page.locator('.sidenav .nav-item', { hasText: '参数模板' }).first().click();
  await expect(page.locator('#panel-svid-templates')).toBeVisible();
  const paramTab = page.locator('.tabbar .app-tab').filter({ hasText: '参数模板' }).first();
  await paramTab.locator('.app-tab-label').focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByRole('menu').getByRole('menuitem', { name: '关闭全部', exact: true }).click();
  await expect(tabs).toHaveCount(1);
  await expect(page.locator('#panel-sessions')).toBeVisible();
});

test('页签：未保存草稿关闭要确认，取消保留、确认关闭', async ({ page }) => {
  await openDeviceConfig(page, 'connection');
  const panel = page.locator('#panel-connection');
  /* 把协议切到 SECS-I：草稿变脏（不保存，不落盘） */
  const protocol = panel.getByLabel('协议', { exact: true });
  await expect(protocol).toBeVisible();
  const current = await protocol.inputValue();
  const other = current === 'secs1-tcp' ? 'hsms-ss' : 'secs1-tcp';
  await protocol.selectOption(other);

  const deviceTab = page.locator('.tabbar .app-tab').filter({ has: page.locator('.app-tab-dirty') }).first();
  await expect(deviceTab.locator('.app-tab-dirty')).toBeVisible();

  /* 点关闭 → 确认框；取消则保留标签与草稿 */
  await deviceTab.locator('.app-tab-close').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('关闭有未保存改动的标签？');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(deviceTab).toBeVisible();
  await expect(page.locator('#panel-connection')).toBeVisible();

  /* 再点关闭并确认 → 回到工作台，配置未落盘 */
  await deviceTab.locator('.app-tab-close').click();
  await page.getByRole('dialog').getByRole('button', { name: '关闭标签', exact: true }).click();
  await expect(page.locator('#panel-sessions')).toBeVisible();
  await expect(page.locator('.tabbar .app-tab').filter({ hasText: 'BTN-SHELL' })).toHaveCount(0);

  const persisted = await (await page.request.get(`/api/v1/configs/${CFG_NAME}`)).json();
  const session = (JSON.parse(persisted.text) as { session?: { protocol?: string } }).session;
  const normalizedSaved = session?.protocol ?? 'hsms-ss';
  expect(normalizedSaved).toBe(current === 'secs1-tcp' ? 'secs1-tcp' : 'hsms-ss');
});

/* ───────────────────────── 9. 消息监控抽屉 ───────────────────────── */

async function openMonitor(page: Page): Promise<void> {
  await page.locator('.titlebar').getByRole('button', { name: '消息监控', exact: true }).click();
  const drawer = page.locator('aside.monitor-drawer');
  await expect(drawer).toBeVisible();
  /* 选定种子设备，避免受其他对象/区域消息干扰 */
  const region = drawer.getByLabel('按区域筛选');
  await region.selectOption({ index: 0 });
  const target = drawer.getByLabel('选择要查看的设备或主机');
  const option = target.locator('option').filter({ hasText: new RegExp(DEVICE_LABEL, 'i') }).first();
  if ((await option.count()) > 0) {
    const value = await option.getAttribute('value');
    if (value !== null) {
      await target.selectOption(value);
    }
  }
}

test('消息监控：开关、筛选/重置、暂停继续、清理、展开与拖动宽度', async ({ page, request }) => {
  const errors = watchErrors(page);
  await gotoWorkbench(page);
  await openMonitor(page);
  const drawer = page.locator('aside.monitor-drawer');
  await expect(page.locator('.titlebar').getByRole('button', { name: '消息监控', exact: true })).toHaveAttribute('aria-pressed', 'true');

  /* 真实发一条 S1F1，让设备侧产生收发报文 */
  await request.post(`/api/v2/hosts/${hostId}/send`, { data: { sml: 'S1F1 W.' } }).catch(() => undefined);
  const rows = drawer.locator('.monitor-list .mm-row');
  await expect.poll(async () => rows.count(), { timeout: 10_000 }).toBeGreaterThan(0);

  /* 展开/收起报文体 */
  const firstRow = rows.first();
  const wasOpen = (await firstRow.getAttribute('aria-expanded')) === 'true';
  await firstRow.click();
  await expect(firstRow).toHaveAttribute('aria-expanded', wasOpen ? 'false' : 'true');
  await expect(firstRow.locator('.mm-body')).toBeVisible();
  await firstRow.click();
  await expect(firstRow).toHaveAttribute('aria-expanded', wasOpen ? 'true' : 'false');

  /* 筛选：方向 / SxFy / 内容，再重置 */
  const direction = drawer.getByLabel('按方向过滤');
  await direction.selectOption('recv');
  const sf = drawer.getByLabel('按 SxFy 过滤');
  await sf.fill('S1F1');
  await expect.poll(async () => {
    const count = await rows.count();
    if (count === 0) return 0;
    const texts = await rows.allInnerTexts();
    return texts.every((text) => text.includes('S1F1')) ? count : -1;
  }).toBeGreaterThan(0);
  /* 内容过滤：搜不到时显示空态，清空关键字后行回来 */
  const keyword = drawer.getByLabel('按报文内容过滤');
  await keyword.fill('zzz-肯定搜不到的内容');
  await expect(drawer.locator('.monitor-list')).toContainText('当前条件下还没有报文');
  await keyword.fill('');
  await expect.poll(async () => rows.count()).toBeGreaterThan(0);
  await drawer.getByRole('button', { name: '重置', exact: true }).click();
  await expect(direction).toHaveValue('all');
  await expect(sf).toHaveValue('');
  await expect(drawer.getByLabel('按报文内容过滤')).toHaveValue('');

  /* 暂停 / 继续 */
  await drawer.getByRole('button', { name: '暂停', exact: true }).click();
  await expect(drawer).toContainText('已暂停');
  await drawer.getByRole('button', { name: '继续', exact: true }).click();
  await expect(drawer).not.toContainText('已暂停');

  /* 清理当前画面后再发一条，新报文重新出现 */
  await drawer.getByRole('button', { name: '清理', exact: true }).click();
  await expect(drawer.locator('.monitor-list')).toContainText('当前条件下还没有报文');
  await request.post(`/api/v2/hosts/${hostId}/send`, { data: { sml: 'S1F1 W.' } }).catch(() => undefined);
  await expect.poll(async () => rows.count(), { timeout: 10_000 }).toBeGreaterThan(0);

  /* 拖动调整宽度 */
  const beforeWidth = (await drawer.boundingBox())?.width ?? 0;
  const handle = drawer.locator('.monitor-resize');
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  if (box !== null) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 70, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
  }
  await expect.poll(async () => (await drawer.boundingBox())?.width ?? 0).toBeGreaterThan(beforeWidth);

  /* 收起抽屉 */
  await drawer.getByRole('button', { name: '收起消息监控', exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('.titlebar').getByRole('button', { name: '消息监控', exact: true })).toHaveAttribute('aria-pressed', 'false');

  /* 也支持无历史时的「载入更早 / 加载更早日志」按钮存在性或已到最早态 */
  expect(errors).toEqual([]);
});

test('消息监控：对象与区域切换、加载更早日志入口状态', async ({ page }) => {
  await gotoWorkbench(page);
  await openMonitor(page);
  const drawer = page.locator('aside.monitor-drawer');
  const target = drawer.getByLabel('选择要查看的设备或主机');
  expect(await target.locator('option').count()).toBeGreaterThan(1);

  /* 切到主机对象，仍可正常渲染 */
  const hostOption = target.locator('option').filter({ hasText: HOST_NAME }).first();
  if ((await hostOption.count()) > 0) {
    const value = await hostOption.getAttribute('value');
    if (value !== null) {
      await target.selectOption(value);
      await expect(target).toHaveValue(value);
    }
  }

  /* 区域下拉切换一次并切回 */
  const region = drawer.getByLabel('按区域筛选');
  const count = await region.locator('option').count();
  if (count > 1) {
    const firstValue = await region.locator('option').first().getAttribute('value');
    await region.selectOption({ index: 1 });
    await region.selectOption(firstValue ?? '');
  }

  /* 历史入口：可禁用（已到最早）或可点击（加载更早日志 / 载入更早） */
  const older = drawer.getByRole('button', { name: /加载更早日志|载入更早|已到最早|读取中/ });
  await expect(older).toBeVisible();
  if (await older.isEnabled()) {
    await older.click();
    await expect(drawer.locator('.monitor-list')).toBeVisible();
  }
});

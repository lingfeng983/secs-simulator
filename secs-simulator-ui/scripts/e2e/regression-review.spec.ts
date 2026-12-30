import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

/**
 * 评审报告 P1/P2/P3 修复的浏览器级回归契约：
 * 1. 输入框未失焦按 Ctrl+S 先提交草稿，只改 T3 热生效不弹断链确认；
 * 2. 顶部统一状态条只有一个「保存」，支持按页放弃草稿；
 * 3. 主机 FAILED 区分「连接失败」与「重连中」；
 * 4. 新建主机端口 / Device ID 常驻约束与就地报错；
 * 5. 800×700 窄屏下消息监控抽屉不被侧栏/页签栏盖住，子导航收起；
 * 6. 后端不可达时只显示「连不上后端」横幅与重试入口，不铺假骨架、不弹误导性权限提示和上手引导。
 */

test('输入框聚焦未失焦按 Ctrl+S：只改 T3 直接保存生效、不弹断链确认', async ({ page }) => {
  const state = await mockApi(page);
  await page.goto('/#/device/line1/config/connection');
  const panel = page.locator('#panel-connection');
  await expect(panel).toBeVisible();

  const saveBtn = panel.getByRole('button', { name: '保存', exact: true });
  await expect(saveBtn).toHaveCount(1);
  await expect(saveBtn).toBeDisabled();
  await expect(panel.getByText('已保存', { exact: true })).toBeVisible();

  const t3 = panel.getByLabel(/T3 回复/);
  await t3.click();
  const before = Number(await t3.inputValue()) || 45;
  await t3.fill(String(before + 3));
  /* 不切焦点直接 Ctrl+S：必须先把输入框里的值提交进草稿再触发保存 */
  await t3.press('Control+s');

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => state.calls.filter((call) => call.startsWith('PUT /api/v1/configs/') && call.includes('/sections')).length)
    .toBeGreaterThan(0);
  await expect(saveBtn).toBeDisabled({ timeout: 10_000 });
  await expect(panel.getByText('已保存', { exact: true })).toBeVisible();
});

test('只改端口等非热键仍要确认断链重建；顶部「放弃」按段回滚草稿', async ({ page }) => {
  await mockApi(page);
  await page.goto('/#/device/line1/config/connection');
  const panel = page.locator('#panel-connection');
  await expect(panel).toBeVisible();

  const port = panel.locator('.modal-field').filter({ hasText: 'HSMS 端口' }).locator('input');
  const originalPort = await port.inputValue();
  await port.fill('5023');
  await port.press('Enter');
  await expect(panel.getByText('有未保存改动')).toBeVisible();

  /* 点顶部「放弃」只回滚本页段，不弹重启框 */
  await panel.getByRole('button', { name: '放弃', exact: true }).click();
  await expect(port).toHaveValue(originalPort);
  await expect(panel.getByText('已保存', { exact: true })).toBeVisible();

  /* 再改端口 → 保存仍弹重启确认 */
  await port.fill('5024');
  await port.press('Enter');
  await panel.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('保存连接参数并重启会话');
  await page.getByRole('dialog').getByRole('button', { name: '保存并重启会话' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.getByText('已保存', { exact: true })).toBeVisible();
});

test('主机 FAILED：未开自动重连显示「连接失败」，开了才显示「重连中」', async ({ page }) => {
  const state = await mockApi(page);
  const failedHost = state.hosts.find((item) => item.id === 'host-2');
  if (failedHost === undefined) throw new Error('fixture 缺少 host-2');
  failedHost.phase = 'FAILED';
  failedHost.open = false;
  failedHost.autoReconnect = false;
  failedHost.retryCount = 0;
  failedHost.lastError = '';

  await page.goto('/#/hosts');
  const panel = page.locator('#panel-hosts-v2');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.badge', { hasText: '连接失败' })).toBeVisible();
  await expect(panel).toContainText('连接未建立：目标端口未监听或网络不可达');
  await expect(panel.locator('.badge', { hasText: '重连中' })).toHaveCount(0);
});

test('新建主机弹框：端口与 Device ID 常驻约束可见，越界就地报错并禁用创建', async ({ page }) => {
  await mockApi(page);
  await page.goto('/#/hosts');
  await page.getByRole('button', { name: '新建主机' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const createBtn = dialog.getByRole('button', { name: '创建', exact: true });
  await expect(dialog.locator('.field-constraint')).toHaveCount(2);
  await expect(createBtn).toBeEnabled();

  const portInput = dialog.getByLabel('端口', { exact: true });
  await portInput.fill('70000');
  await expect(dialog.locator('.modal-field-error').filter({ hasText: '1–65535' })).toBeVisible();
  await expect(createBtn).toBeDisabled();

  await portInput.fill('5090');
  const deviceIdInput = dialog.getByLabel('Device ID');
  await deviceIdInput.fill('40000');
  await expect(dialog.locator('.modal-field-error').filter({ hasText: '0–32767' })).toBeVisible();
  await expect(createBtn).toBeDisabled();

  await deviceIdInput.fill('10');
  await expect(createBtn).toBeEnabled();
});

test('800×700 窄屏：侧栏子导航收起，消息监控抽屉提到导航之上不被遮挡', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto('/');
  await expect(page.locator('#panel-sessions')).toBeVisible();

  /* ≤960px 侧栏改横向条：二级子导航与展开箭头不再占行 */
  await expect(page.locator('.sidenav .nav-subpages').first()).toBeHidden();
  await expect(page.locator('.sidenav .nav-caret').first()).toBeHidden();
  const sidenavBox = await page.locator('.sidenav').first().boundingBox();
  expect(sidenavBox).not.toBeNull();
  if (sidenavBox !== null) expect(sidenavBox.height).toBeLessThan(60);

  await page.getByRole('button', { name: '消息监控' }).click();
  const drawer = page.locator('.monitor-drawer');
  await expect(drawer).toBeVisible();
  const zIndex = await drawer.evaluate((el) => Number(getComputedStyle(el).zIndex));
  expect(zIndex).toBeGreaterThanOrEqual(55);

  /* 抽屉头部中心点的命中元素落在抽屉内部（没有被横栏/页签栏盖住） */
  const box = await drawer.locator('.monitor-head').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) return;
  const hitInside = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el !== null && el.closest('.monitor-drawer') !== null;
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  expect(hitInside).toBe(true);
});

test('后端不可达：只报连不上后端并给重试入口，不铺假骨架也不误报目录权限', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/**', (route) => route.abort('connectionrefused'));
  await page.goto('/');

  const alertBar = page.locator('.alert-bar[role="alert"]');
  await expect(alertBar.first()).toBeVisible({ timeout: 10_000 });
  await expect(alertBar).toHaveCount(1);
  await expect(alertBar.first()).toContainText(/连不上后端|后端不可达/);
  await expect(alertBar.first()).not.toContainText('配置目录权限');
  await expect(alertBar.first().getByRole('button', { name: '重试', exact: true })).toBeVisible();
  await expect(alertBar.first().getByRole('button', { name: '连接设置', exact: true })).toBeVisible();
  await expect(alertBar.first().getByRole('button', { name: '复制详情', exact: true })).toBeVisible();

  const panel = page.locator('#panel-sessions');
  await expect(panel).toContainText('连不上后端，设备清单暂时读不到');
  await expect(panel.locator('.onboarding')).toHaveCount(0);
  await expect(panel.getByText('暂无设备：', { exact: false })).toHaveCount(0);
});

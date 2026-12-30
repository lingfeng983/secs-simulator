import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

/**
 * 本轮 UI 整改的回归：端口列、状态提示、设备子页操作条、导出落点、侧栏拖宽。
 *
 * <p>这些是"看着对"最容易回退的部分：DOM 结构在、CSS 一改就可能又变回
 * 一排高度不一的按钮。用计算样式与交互结果断言，而不是只查 class 名。</p>
 */

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('工作台端口列只显示数字，不带冒号', async ({ page }) => {
  await page.goto('/#/workbench');

  const row = page.locator('.data-table tbody tr').first();
  await expect(row.locator('td').nth(2)).toHaveText('5000');
  await expect(page.locator('.data-table tbody')).not.toContainText(':5000');
});

test('配置页不再显示"与磁盘一致"', async ({ page }) => {
  await page.goto('/#/device/line1/config/document');
  await expect(page.locator('#panel-config')).toBeVisible();

  await expect(page.getByText('与磁盘一致')).toHaveCount(0);
});

test('工作台在桌面宽度下没有横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/workbench');

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test.describe('表格横向滚动条（P1-2）', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const [label, hash] of [
    ['设备清单', '#/workbench'],
    ['主机清单', '#/hosts'],
    ['主机模板', '#/host-templates'],
    ['审计', '#/system/audit'],
  ] as const) {
    test(`${label}在 1440 下没有横向溢出`, async ({ page }) => {
      await page.goto(`/${hash}`);
      await expect(page.locator('.table-scroll').first()).toBeVisible();

      const overflow = await page.locator('.table-scroll').first().evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      );
      expect(overflow, `${label} 横向溢出 ${overflow}px`).toBeLessThanOrEqual(1);
    });
  }

  test('末列手柄收窄后仍能拖动改列宽', async ({ page }) => {
    await page.goto('/#/workbench');
    const handle = page.locator('.data-table thead th').last().locator('.col-resize');
    await expect(handle).toBeVisible();

    const before = await page.locator('.data-table thead th').last().evaluate(
      (element) => element.getBoundingClientRect().width,
    );
    const box = await handle.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) {
      return;
    }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();

    const after = await page.locator('.data-table thead th').last().evaluate(
      (element) => element.getBoundingClientRect().width,
    );
    expect(before - after).toBeGreaterThan(20);
  });
});

test('禁用态的危险按钮掉成中性灰，不再是红色（P1-1）', async ({ page }) => {
  await page.goto('/#/workbench');

  const bulkDelete = page.getByRole('button', { name: '批量删除' });
  await expect(bulkDelete).toBeDisabled();

  const disabled = await bulkDelete.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, opacity: Number(style.opacity) };
  });
  /* 未勾选 = 禁用：不再用半透明压暗文字（保证禁用文案对比度 ≥ 4.5），颜色仍是中性灰而非危险红 */
  expect(disabled.opacity).toBe(1);
  const [r, g, b] = disabled.color.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
  /* 中性灰：三个通道几乎一样；危险红是 r 明显高于 g/b */
  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(40);

  /* 勾选一行后变成可点：恢复成危险色。
     颜色有过渡（--fast），立刻读 computed style 拿到的是过渡起点值，得等它走完。 */
  await page.locator('.data-table tbody tr').first().locator('input[type="checkbox"]').first().check();
  await expect(bulkDelete).toBeEnabled();
  await expect.poll(
    () => bulkDelete.evaluate((element) => getComputedStyle(element).color),
  ).not.toBe(disabled.color);
});

test('事件编排的计划显示归属，并按 CEID 的归属过滤', async ({ page }) => {
  await page.goto('/#/device/line1/runtime/plans');

  const panel = page.locator('#panel-events');
  await expect(panel.locator('th', { hasText: '归属' })).toBeVisible();
  /* 计划 beat 引用 CEID 2001，mock 目录里它属于 CH1 */
  await expect(panel.locator('tbody tr').first()).toContainText('CH1');
});

test('导出会弹出保存位置，并在提示里说明存到哪里', async ({ page }) => {
  await page.addInitScript(() => {
    const host = window as unknown as {
      __savedNames: string[];
      showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<unknown>;
    };
    host.__savedNames = [];
    host.showSaveFilePicker = async (options) => {
      host.__savedNames.push(options?.suggestedName ?? '');
      return {
        name: options?.suggestedName ?? 'export.json',
        createWritable: async () => ({
          write: async () => undefined,
          close: async () => undefined,
        }),
      };
    };
  });

  await page.goto('/#/device/line1/config/document');
  await page.getByRole('button', { name: '导出 JSON' }).click();

  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __savedNames: string[] }).__savedNames),
  ).toContain('line1.json');
  await expect(page.getByText(/已保存到「line1\.json」/)).toBeVisible();
});

test('不支持保存对话框时退回下载，并提示下载目录', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  });

  await page.goto('/#/workbench');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 CSV' }).click();

  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('sessions.csv');
  await expect(page.getByText(/已开始下载「sessions\.csv」/)).toBeVisible();
});

test.describe('窄屏（390px）', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('设备子页在窄屏下换行，页面不横向溢出', async ({ page }) => {
    for (const hash of ['#/device/line1/config/document', '#/device/line1/runtime/manual', '#/device/line1/config/connection']) {
      await page.goto(`/${hash}`);
      /* hash 导航是同文档切换：刷新一次，确保量到的是这一页自己的布局 */
      await page.reload();
      await expect(page.locator('.tab-page .panel').first()).toBeVisible();

      await expect.poll(
        () => page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        { message: `横向溢出：${hash}` },
      ).toBeLessThanOrEqual(1);
    }
  });
});

test.describe('900×600（P1-12）', () => {
  test.use({ viewport: { width: 900, height: 600 } });

  test('导航条最后一个入口能滚到并点开（审计）', async ({ page }) => {
    await page.goto('/#/workbench');

    const nav = page.locator('.sidenav-nav');
    await expect(nav).toBeVisible();

    /* 溢出提示：右端有内容时 data-overflow 至少是 'end'，而不是 'none' */
    await expect.poll(() => nav.getAttribute('data-overflow')).not.toBe('none');

    /* 最后一个入口原本被裁在视口外：滚到最右后必须落在导航条可见范围内，且能点 */
    const audit = nav.getByRole('button', { name: '审计' });
    await audit.scrollIntoViewIfNeeded();

    const box = await audit.boundingBox();
    const navBox = await nav.boundingBox();
    expect(box).not.toBeNull();
    expect(navBox).not.toBeNull();
    if (box === null || navBox === null) {
      return;
    }
    expect(box.x, '审计入口滚到后仍被裁在导航条右缘之外').toBeLessThan(navBox.x + navBox.width);
    expect(box.x + box.width, '审计入口滚到后仍被裁在导航条左缘之外').toBeGreaterThan(navBox.x);

    await audit.click();
    await expect(page.locator('#panel-audit')).toBeVisible();
  });

  test('设备清单的「操作」列钉在右缘，不横向滚动也看得见', async ({ page }) => {
    await page.goto('/#/workbench');

    const scroll = page.locator('.table-scroll').first();
    await expect(scroll).toBeVisible();

    /* 精简吞吐列后 900px 下一屏即可放下：操作列不横向滚也在可见范围（P2-11） */
    const overflow = await scroll.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow, '900 下精简列后设备清单应能一屏放下').toBeLessThanOrEqual(1);

    /* 更窄到 640px 让表格重新溢出，验证粘性「操作」列仍然钉在右缘 */
    await page.setViewportSize({ width: 640, height: 600 });
    const narrowOverflow = await scroll.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(narrowOverflow, '640 下设备清单应当横向溢出，否则粘性列无从验证').toBeGreaterThan(1);

    /* 没滚过：操作列的表头仍在滚动容器可见范围内 */
    const scrollLeft = await scroll.evaluate((element) => element.scrollLeft);
    expect(scrollLeft).toBe(0);

    const actions = page.locator('.data-table thead th.sticky-end');
    await expect(actions).toHaveCount(1);
    const box = await actions.boundingBox();
    const scrollBox = await scroll.boundingBox();
    expect(box).not.toBeNull();
    expect(scrollBox).not.toBeNull();
    if (box === null || scrollBox === null) {
      return;
    }
    expect(box.x + box.width, '操作列表头应在滚动容器右缘之内').toBeLessThanOrEqual(scrollBox.x + scrollBox.width + 1);
    expect(box.x, '操作列表头应在滚动容器左缘之内').toBeGreaterThanOrEqual(scrollBox.x - 1);

    /* 单元格同样钉住：随便挑一行，横向滚到最右后操作按钮仍在容器内 */
    await scroll.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
    const cell = page.locator('.data-table tbody td.sticky-end').first();
    await expect(cell).toBeVisible();
    const cellBox = await cell.boundingBox();
    expect(cellBox).not.toBeNull();
    if (cellBox === null) {
      return;
    }
    expect(cellBox.x + cellBox.width).toBeLessThanOrEqual(scrollBox.x + scrollBox.width + 1);
  });

  test('900×600 下主要页面没有横向溢出', async ({ page }) => {
    for (const hash of ['#/workbench', '#/hosts', '#/system/audit', '#/device/line1/config/document']) {
      await page.goto(`/${hash}`);
      /* hash 导航是同文档切换：刷新一次，确保量到的是这一页自己的布局 */
      await page.reload();
      await expect(page.locator('.panel').first()).toBeVisible();

      await expect.poll(
        () => page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
        { message: `横向溢出：${hash}` },
      ).toBeLessThanOrEqual(1);
    }
  });
});

test('左侧菜单可以拖动改变宽度，并记住宽度', async ({ page }) => {
  await page.goto('/#/workbench');

  const handle = page.locator('.sidenav-resizer');
  await expect(handle).toBeVisible();

  const before = await page.locator('.sidenav').evaluate((element) => element.getBoundingClientRect().width);
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }

  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + 200, { steps: 6 });
  await page.mouse.up();

  const after = await page.locator('.sidenav').evaluate((element) => element.getBoundingClientRect().width);
  expect(after - before).toBeGreaterThan(50);

  const stored = await page.evaluate(() => {
    const raw = localStorage.getItem('secs-sim-ui:preferences');
    return raw === null ? 0 : (JSON.parse(raw) as { sidebarWidth?: number }).sidebarWidth ?? 0;
  });
  expect(stored).toBeGreaterThan(240);

  /* 键盘也能调：焦点在手柄上按方向键 */
  await handle.focus();
  const beforeKey = await page.locator('.sidenav').evaluate((element) => element.getBoundingClientRect().width);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(
    () => page.locator('.sidenav').evaluate((element) => element.getBoundingClientRect().width),
  ).toBeLessThan(beforeKey);

  /* 双击恢复默认宽度 */
  await handle.dblclick();
  await expect.poll(
    () => page.locator('.sidenav').evaluate((element) => Math.round(element.getBoundingClientRect().width)),
  ).toBe(248);

  /* 折叠后手柄必须消失：折叠态没有"宽度"可拖 */
  await page.getByRole('button', { name: '收起导航栏' }).click();
  await expect(page.locator('.sidenav-resizer')).toHaveCount(0);
});

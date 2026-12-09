import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

/**
 * 走查基线：固定清单截图（12 页 × 浅/深 = 24 张）。
 *
 * <p>本项目没有自动视觉回归，而区域切换令牌化、字号档位、弹窗居中、抽屉宽度、
 * 900×600 导航这几包都是**纯视觉改动**——改完只能靠人眼看图。这里把"看哪几页、
 * 什么视口、什么主题"钉死，改动前后各跑一次人工对比即可。</p>
 *
 * <p>默认跳过（不拖慢门禁）；需要时：</p>
 * <pre>
 * UI_SHEET=1 npm --prefix secs-simulator-ui run test:e2e -- scripts/e2e/ui-sheet.spec.ts
 * </pre>
 *
 * <p>截图落在 {@code test-results/ui-sheet/}（已被 .gitignore 覆盖），不做像素 diff。</p>
 */

const OUTPUT = 'test-results/ui-sheet';

/** 走查清单：名字 + 打开方式。页签类用"先落页再点子页签"的写法，和真实使用一致。 */
interface Shot {
  name: string;
  hash: string;
  /** 需要额外点开的子页签（配置区 / 运行区都在同一张表里）。 */
  subTab?: string;
}

const SHOTS: Shot[] = [
  { name: '01-工作台', hash: '#/workbench' },
  { name: '02-设备配置概览', hash: '#/device/line1/config/overview' },
  { name: '03-设备变量配置', hash: '#/device/line1/config/svids' },
  { name: '04-设备全量配置', hash: '#/device/line1/config/document' },
  { name: '05-运行区事件执行', hash: '#/device/line1/runtime/plans' },
  { name: '06-运行区报警', hash: '#/device/line1/runtime/alarms' },
  { name: '07-主机清单', hash: '#/hosts' },
  { name: '08-主机概览', hash: '#/hosts/host-1/config/overview' },
  { name: '09-主机报文模板', hash: '#/hosts/host-1/config/presets' },
  { name: '10-主机模板', hash: '#/host-templates' },
  { name: '11-审计', hash: '#/system/audit' },
];

/** 主题写在 localStorage 的偏好里；直接改 <html> 的 data-theme 更稳（避开系统深色探测）。 */
async function applyTheme(page: import('@playwright/test').Page, theme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript((next) => {
    const raw = localStorage.getItem('secs-sim-ui:preferences');
    const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
    localStorage.setItem('secs-sim-ui:preferences', JSON.stringify({ ...stored, theme: next }));
  }, theme);
}

test.describe('走查基线截图', () => {
  test.skip(process.env.UI_SHEET !== '1', '需要 UI_SHEET=1 才跑（视觉回归靠人工看图，不进日常门禁）');

  for (const theme of ['light', 'dark'] as const) {
    for (const shot of SHOTS) {
      test(`${theme} · ${shot.name}`, async ({ page }) => {
        await mockApi(page);
        await applyTheme(page, theme);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`/${shot.hash}`);
        /* 主题确实落到根元素上：截图前先确认，别截出一张"看起来没切"的图 */
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('.panel').first()).toBeVisible();

        if (shot.subTab !== undefined) {
          await page.locator('.subtabs').getByRole('tab', { name: shot.subTab, exact: true }).click();
        }
        /* 等一帧，让图表 / 骨架 / 动画落定 */
        await page.waitForTimeout(300);

        await page.screenshot({
          path: `${OUTPUT}/${theme}-${shot.name}.png`,
          fullPage: false,
        });
      });
    }

    /* 通用设置弹窗：主色预设与字号档位都在这里，改色值时必须看 */
    test(`${theme} · 12-通用设置弹窗`, async ({ page }) => {
      await mockApi(page);
      await applyTheme(page, theme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/#/workbench');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      await page.getByRole('button', { name: '通用设置' }).click();
      await expect(page.getByRole('dialog')).toContainText('通用设置');
      await page.waitForTimeout(300);

      await page.screenshot({ path: `${OUTPUT}/${theme}-12-通用设置弹窗.png` });
    });
  }
});

import { defineConfig, devices } from '@playwright/test';

/*
 * 本机 npm 配了代理（.npmrc 里的 proxy / https-proxy）时，`npm run` 会把它导出成
 * npm_config_proxy，Playwright 的 webServer 就绪探测跟着走代理去访问 127.0.0.1:4173，
 * 代理回 500 → 探测永远不通过，120 秒后只报一句 "Timed out waiting from config.webServer"，
 * 看起来像构建挂了。探测与用例都必须直连本机 preview，所以这里把回环地址固定加进
 * NO_PROXY（只影响本机地址，不放宽任何断言）。
 */
const noProxy = (process.env.NO_PROXY ?? process.env.no_proxy ?? '')
  .split(',')
  .map((entry) => entry.trim())
  .filter((entry) => entry !== '');
for (const host of ['127.0.0.1', 'localhost']) {
  if (!noProxy.includes(host)) {
    noProxy.push(host);
  }
}
process.env.NO_PROXY = noProxy.join(',');
process.env.no_proxy = process.env.NO_PROXY;
/* .npmrc 里配了 noproxy 时 npm 会导出它，且它优先于 NO_PROXY：一起钉住。 */
process.env.npm_config_no_proxy = process.env.NO_PROXY;

/**
 * 前端 E2E：用 Vite preview 托管构建产物，API 全部由 Playwright 拦截。
 *
 * 这样不需要真的启动 Java 进程，也不会受本机端口/防火墙影响；
 * 测试证明的是"页面在真实 Chromium 里能加载、能点击、能渲染 uPlot"。
 */
export default defineConfig({
  testDir: './scripts/e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 1100 } },
    },
  ],
});

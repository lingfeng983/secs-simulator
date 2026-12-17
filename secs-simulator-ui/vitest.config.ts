import { defineConfig } from 'vitest/config';

/** Vitest 只跑 src 下的单元/组件测试；e2e/ 归 Playwright。 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    /* 覆盖率基线：只出报告、不设阈值。npm run test:coverage 查看 summary/html。 */
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/vite-env.d.ts'],
    },
  },
});

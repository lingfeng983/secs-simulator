import { defineConfig } from 'vitest/config';

/** Vitest 只跑 src 下的单元/组件测试；e2e/ 归 Playwright。 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    /* 覆盖率基线：下限护栏，只升不降；补测后请同步调高 thresholds。 */
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/vite-env.d.ts'],
      thresholds: {
        statements: 37,
        branches: 75,
        functions: 46,
        lines: 37,
      },
    },
  },
});

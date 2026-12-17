import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

/**
 * 前端静态检查（告警模式）：先让 hooks 规则在 CI 可见，不阻断现有代码。
 *
 * <p>规则全部设为 warn：`npm run lint` 有告警时退出码仍为 0；
 * 等存量告警清完再把 rules-of-hooks 升为 error。</p>
 */
export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'test-results/**',
      'playwright-report/**',
      'blob-report/**',
      'shots/**',
    ],
  },
  {
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.ts', '*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
);

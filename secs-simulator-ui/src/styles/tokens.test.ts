import { describe, expect, it } from 'vitest';

/**
 * 样式令牌的完整性。
 *
 * <p>设计令牌的规矩是"组件不写死颜色，只用语义令牌"，
 * 而 {@code var(--没这个令牌, 兜底值)} 这种写法最危险：
 * 兜底值一旦生效，深色模式就被写死的浅色盖掉了（--surface-1 就是这么让
 * 下拉框在深色下变成白色的）。</p>
 *
 * <p>这里把整棵样式树扫一遍：每个 {@code var(--x)} 都得在令牌表里找得到，
 * 找得到不了的要么改用真令牌，要么列进"由 JS 内联写入"的例外名单。</p>
 */

/**
 * 读样式文件。
 *
 * <p>用动态 import 拿 node:fs：项目没有装 @types/node，
 * 直接 {@code import ... from 'node:fs'} 过不了类型检查；
 * 变量形式的说明符 TS 不会去解析模块，类型自己断言即可。</p>
 */
async function readStyleFiles(): Promise<Array<{ name: string; css: string }>> {
  const specifier = 'node:fs';
  const fs = (await import(/* @vite-ignore */ specifier)) as {
    readFileSync: (path: string, encoding: string) => string;
    readdirSync: (path: string) => string[];
    statSync: (path: string) => { isDirectory: () => boolean };
  };
  /* pathname 在 Windows 上是 /E:/...（盘符前多一个斜杠），在 Linux 上是 /home/...。
     只有盘符前那个斜杠该剥；无条件剥掉开头斜杠会让 Linux 上的绝对路径变成相对路径。 */
  const root = new URL('.', import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, '');
  const result: Array<{ name: string; css: string }> = [];
  const walk = (folder: string, prefix: string): void => {
    for (const entry of fs.readdirSync(folder)) {
      const full = `${folder}/${entry}`;
      if (fs.statSync(full).isDirectory()) {
        walk(full, `${prefix}${entry}/`);
        continue;
      }
      if (!entry.endsWith('.css')) {
        continue;
      }
      result.push({ name: `${prefix}${entry}`, css: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(root, '');
  return result;
}

/** 由 JS 内联写进 style 的令牌（不在 CSS 里定义，但确实存在）。 */
const INLINE_TOKENS = new Set(['--monitor-w', '--swatch']);

describe('样式令牌', () => {
  it('每个 var(--x) 都得在令牌表里找得到', async () => {
    const files = await readStyleFiles();
    expect(files.length).toBeGreaterThan(10);

    const defined = new Set<string>();
    for (const file of files) {
      for (const match of file.css.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
        defined.add(match[1]);
      }
    }
    /* 令牌表本身要齐：--surface-1 这种"看起来像令牌、其实没有"的正是这次的坑 */
    expect(defined.has('--surface')).toBe(true);
    expect(defined.has('--surface-1')).toBe(false);

    const missing = new Map<string, string[]>();
    for (const file of files) {
      for (const match of file.css.matchAll(/var\((--[a-zA-Z0-9-]+)/g)) {
        const token = match[1];
        if (defined.has(token) || INLINE_TOKENS.has(token)) {
          continue;
        }
        missing.set(token, [...(missing.get(token) ?? []), file.name]);
      }
    }
    expect([...missing.entries()]).toEqual([]);
  });

  it('深色模式下不靠写死的兜底色：下拉框用真令牌', async () => {
    const files = await readStyleFiles();
    const pages = files.find((file) => file.name === 'panels/05-pages.css');
    expect(pages).not.toBeUndefined();
    expect(pages?.css).not.toContain('var(--surface-1');
    expect(pages?.css).toContain('background: var(--surface);');
  });
});

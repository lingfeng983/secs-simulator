import { describe, expect, it } from 'vitest';

/**
 * 图标图元的守卫：全站不得再回退到 Unicode 字形。
 *
 * <p>▣ ◉ ▾ ▸ 的线宽与 1.8px 的 SVG 体系不可比，16px 下粗细也不一致；
 * 补齐 IconName 之后这些位置一律用同一套图标。</p>
 *
 * <p>「×」需要白名单：正文文案里（不是图标位）也可能出现乘号。</p>
 */
async function readSourceFiles(): Promise<Array<{ name: string; code: string }>> {
  const specifier = 'node:fs';
  const fs = (await import(/* @vite-ignore */ specifier)) as {
    readFileSync: (path: string, encoding: string) => string;
    readdirSync: (path: string) => string[];
    statSync: (path: string) => { isDirectory: () => boolean };
  };
  const root = new URL('../../', import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, '');
  const result: Array<{ name: string; code: string }> = [];
  const walk = (folder: string, prefix: string): void => {
    for (const entry of fs.readdirSync(folder)) {
      const full = `${folder}/${entry}`;
      if (fs.statSync(full).isDirectory()) {
        walk(full, `${prefix}${entry}/`);
        continue;
      }
      if (!entry.endsWith('.tsx') && !entry.endsWith('.ts')) {
        continue;
      }
      result.push({ name: `${prefix}${entry}`, code: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(root, '');
  return result;
}

describe('图标图元', () => {
  it('源码里不再出现 ▣ ◉ ▾ ▸ 这类 Unicode 图标回退', async () => {
    const files = await readSourceFiles();
    expect(files.length).toBeGreaterThan(20);

    const offenders: string[] = [];
    for (const file of files) {
      /* 本文件与 Icon.tsx 的注释里要提到这些字形（说明历史），白名单掉 */
      if (file.name.endsWith('Icon.test.ts') || file.name.endsWith('Icon.tsx')) {
        continue;
      }
      for (const glyph of ['▣', '◉', '▾', '▸']) {
        if (file.code.includes(glyph)) {
          offenders.push(`${file.name}: ${glyph}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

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

/** `#rrggbb` → 色相（度，0–360）。 */
function hueOf(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) {
    return 0;
  }
  const delta = max - min;
  let hue = 0;
  if (max === r) {
    hue = (g - b) / delta + (g < b ? 6 : 0);
  } else if (max === g) {
    hue = (b - r) / delta + 2;
  } else {
    hue = (r - g) / delta + 4;
  }
  return Math.round(hue * 60);
}

/** 色环上两个色相的最小夹角。 */
function hueGap(a: number, b: number): number {
  const delta = Math.abs(a - b) % 360;
  return Math.min(delta, 360 - delta);
}

/**
 * 读 tokens.css 里某个选择器块内的某个令牌值。
 *
 * <p>只做文本扫描：测试文件不引入 CSS 解析器，块用"选择器 { … }"的朴素切分
 * （tokens.css 的每条规则都是单层、没有嵌套）。</p>
 */
function readToken(css: string, selector: string, token: string): string {
  const index = css.indexOf(selector);
  expect(index, `tokens.css 里找不到 ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf('{', index);
  const close = css.indexOf('}', open);
  const block = css.slice(open, close);
  const match = block.match(new RegExp(`${token}\\s*:\\s*(#[0-9a-fA-F]{6})`));
  expect(match, `${selector} 里没有 ${token}`).not.toBeNull();
  return (match as RegExpMatchArray)[1];
}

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

  it('outline 只引用颜色令牌：box-shadow 字符串写进 outline-color 会被整条丢弃', async () => {
    const files = await readStyleFiles();
    const offenders: string[] = [];
    for (const file of files) {
      /* 逐条声明看：outline 后面跟着的值里不能出现 --ring / --shadow-*。
         --ring-color 是纯颜色，是允许的；所以用负向先行断言卡住令牌名边界。 */
      for (const match of file.css.matchAll(/outline(?:-color)?\s*:\s*([^;{}]+)[;}]/g)) {
        const value = match[1];
        if (/var\(--(?:ring|shadow-[a-z0-9-]*)(?![a-z0-9-])/.test(value)) {
          offenders.push(`${file.name}: outline: ${value.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('除 tokens.css 外，样式树里不出现颜色字面量（#hex / rgb / hsl）', async () => {
    const files = await readStyleFiles();
    const offenders: string[] = [];
    for (const file of files) {
      if (file.name === 'tokens.css') {
        continue;
      }
      const lines = file.css.split('\n');
      lines.forEach((line, index) => {
        /* 注释里的说明文字不算 */
        const code = line.replace(/\/\*.*?\*\//g, '');
        if (/#[0-9a-fA-F]{3,8}\b/.test(code) || /\b(?:rgba?|hsla?)\s*\(/.test(code)) {
          offenders.push(`${file.name}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('主色预设与警告 / 危险色的色相差 ≥ 25°（主按钮不该看起来像告警）', async () => {
    const files = await readStyleFiles();
    const tokens = files.find((file) => file.name === 'tokens.css')?.css ?? '';
    expect(tokens).not.toBe('');

    const semantic: Record<'light' | 'dark', { warn: number; danger: number }> = {
      light: {
        warn: hueOf(readToken(tokens, ':root', '--warn')),
        danger: hueOf(readToken(tokens, ':root', '--danger')),
      },
      dark: {
        warn: hueOf(readToken(tokens, "[data-theme='dark']", '--warn')),
        danger: hueOf(readToken(tokens, "[data-theme='dark']", '--danger')),
      },
    };

    const presets = ['blue', 'indigo', 'violet', 'rose', 'amber', 'emerald', 'slate'];
    const offenders: string[] = [];
    for (const preset of presets) {
      const light = readToken(tokens, `[data-accent='${preset}']`, '--accent');
      const dark = readToken(tokens, `[data-theme='dark'][data-accent='${preset}']`, '--accent');
      for (const [theme, value] of [['light', light], ['dark', dark]] as const) {
        const hue = hueOf(value);
        const warnGap = hueGap(hue, semantic[theme].warn);
        const dangerGap = hueGap(hue, semantic[theme].danger);
        if (warnGap < 25 || dangerGap < 25) {
          offenders.push(
            `${theme}/${preset} ${value} (hue ${hue})：距 warn ${warnGap}°、距 danger ${dangerGap}°`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('显式字号只从六档取：var(--fs-*) 或 calc(Npx * var(--font-scale))，N ∈ {11,12,13,16,18,20}', async () => {
    const files = await readStyleFiles();
    const ALLOWED = new Set(['11', '12', '13', '16', '18', '20']);
    const offenders: string[] = [];

    for (const file of files) {
      /* 令牌表自己定义六档，定义处不参与检查 */
      if (file.name === 'tokens.css') {
        continue;
      }
      const lines = file.css.split('\n');
      lines.forEach((line, index) => {
        const code = line.replace(/\/\*.*?\*\//g, '');
        /* 根字号（body）与相对父级的 em（code）不在这条规则的管辖范围内：
           前者是档位的基准，后者跟随父元素而不是根字号。 */
        if (/font-size:\s*calc\(var\(--font-base\)/.test(code) || /font-size:\s*[\d.]+em\b/.test(code)) {
          return;
        }
        /* font-size 声明 + font 简写里的字号部分都查 */
        for (const match of code.matchAll(/(?:font-size|font)\s*:\s*([^;{}]+)[;}]/g)) {
          const value = match[1].trim();
          if (/^inherit$/.test(value)) {
            continue;
          }
          if (/var\(--fs-[a-z]+\)/.test(value)) {
            continue;
          }
          const calc = value.match(/calc\(\s*([\d.]+)px\s*\*\s*var\(--font-scale\)\s*\)/);
          if (calc !== null && ALLOWED.has(calc[1])) {
            continue;
          }
          offenders.push(`${file.name}:${index + 1}: ${value}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('不允许 rem 字号：根字号基准是 16px 而非 13px，rem 会落在档外', async () => {
    const files = await readStyleFiles();
    const offenders: string[] = [];
    for (const file of files) {
      const lines = file.css.split('\n');
      lines.forEach((line, index) => {
        const code = line.replace(/\/\*.*?\*\//g, '');
        if (/(?:font-size|font)\s*:[^;{}]*[\d.]rem\b/.test(code)) {
          offenders.push(`${file.name}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it('断点只有四档：布局文件的 @media 必须与 --bp-* 一一对应', async () => {
    const files = await readStyleFiles();
    const tokens = files.find((file) => file.name === 'tokens.css')?.css ?? '';
    const expected = ['1280', '1180', '960', '680'];
    for (const value of expected) {
      expect(tokens).toMatch(new RegExp(`--bp-[a-z]+:\\s*${value}px`));
    }
    const offenders: string[] = [];
    for (const file of files) {
      if (!['tokens.css', 'responsive.css', 'layout.css', 'shell.css'].includes(file.name)) {
        continue;
      }
      for (const match of file.css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g)) {
        if (!expected.includes(match[1])) {
          offenders.push(`${file.name}: ${match[1]}px`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('z-index 只能取 --z-* 阶梯：不许在组件里另起一个数字', async () => {
    const files = await readStyleFiles();
    const tokens = files.find((file) => file.name === 'tokens.css')?.css ?? '';
    const ladder = [...tokens.matchAll(/--z-[a-z]+:\s*(\d+)\s*;/g)].map((match) => Number(match[1]));
    expect(ladder.length).toBe(12);
    expect([...ladder].sort((a, b) => a - b)).toEqual(ladder);

    const offenders: string[] = [];
    for (const file of files) {
      if (file.name === 'tokens.css') {
        continue;
      }
      file.css.split('\n').forEach((line, index) => {
        const code = line.replace(/\/\*.*?\*\//g, '');
        if (/z-index\s*:\s*\d/.test(code)) {
          offenders.push(`${file.name}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});

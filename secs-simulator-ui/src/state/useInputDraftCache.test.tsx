// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInputDraftCache } from './useInputDraftCache';
import { actSync, flush, renderHook } from '../test/renderHook';

/**
 * 输入草稿缓存的两条底线：
 *
 * <ul>
 *   <li><b>不能填错字段</b>：同类控件靠"第几个"区分，插一行、删一行、排个序，
 *       序号就漂移，存好的草稿会跑到别的字段里去。</li>
 *   <li><b>不能无限攒</b>：控件 key 的缓存与"初始值"记录都不能一直堆着。</li>
 * </ul>
 */

const STORE_KEY = 'secs.ui.input-drafts.v1';

let content: HTMLDivElement;

function mountContent(html: string): void {
  content = document.createElement('div');
  content.className = 'content';
  content.innerHTML = html;
  document.body.appendChild(content);
}

function readStore(): Record<string, Record<string, string>> {
  return JSON.parse(window.localStorage.getItem(STORE_KEY) ?? '{}') as Record<string, Record<string, string>>;
}

/** 模拟用户敲了一个键。 */
function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  actSync(() => {
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('useInputDraftCache · 草稿不能串字段', () => {
  it('行里的控件换了顺序：草稿还落在原来那一行', async () => {
    mountContent(`
      <table><tbody>
        <tr data-row-id="r1"><td><input aria-label="值" value="a1" /></td></tr>
        <tr data-row-id="r2"><td><input aria-label="值" value="a2" /></td></tr>
      </tbody></table>
    `);
    const inputs = Array.from(content.querySelectorAll('input'));
    let scope = 'p1';
    const hook = renderHook(() => useInputDraftCache(scope));
    actSync(() => {
      vi.advanceTimersByTime(1);
    });

    /* 在第一行里敲一个字 */
    type(inputs[0], 'A');
    actSync(() => {
      vi.advanceTimersByTime(400);
    });
    expect(readStore().p1).toBeDefined();

    /* 换个页面再回来：值应该回到原来那一行 */
    scope = 'p2';
    actSync(() => {
      hook.rerender();
    });
    scope = 'p1';
    actSync(() => {
      hook.rerender();
    });
    inputs[0].value = '';
    inputs[1].value = '';
    actSync(() => {
      vi.advanceTimersByTime(800);
    });

    expect(inputs[0].value).toBe('A');
    expect(inputs[1].value).toBe('');

    /* 行顺序调换：草稿不能跟着序号跑到另一行去 */
    const body = content.querySelector('tbody') as HTMLElement;
    body.insertBefore(body.children[1], body.children[0]);
    await flush();
    inputs[0].value = '';
    inputs[1].value = '';
    /* 再走一圈页面（触发回填）：此时第一行已经是 r2 */
    scope = 'p2';
    actSync(() => {
      hook.rerender();
    });
    scope = 'p1';
    actSync(() => {
      hook.rerender();
    });
    actSync(() => {
      vi.advanceTimersByTime(800);
    });

    /* 换序后第一个 input 是 r2 那一行：它不该拿到 r1 的草稿 */
    const reordered = Array.from(content.querySelectorAll('input'));
    expect(reordered[0].value).toBe('');
    expect(reordered[1].value).toBe('A');
    hook.unmount();
  });

  it('同类控件又拿不到稳定身份：宁可不缓存，也不填错字段', async () => {
    mountContent(`
      <div><input aria-label="值" value="a1" /><input aria-label="值" value="a2" /></div>
    `);
    const inputs = Array.from(content.querySelectorAll('input'));
    let scope = 'p1';
    const hook = renderHook(() => useInputDraftCache(scope));
    actSync(() => {
      vi.advanceTimersByTime(1);
    });

    type(inputs[0], 'A');
    actSync(() => {
      vi.advanceTimersByTime(400);
    });

    /* 这两个控件分不清谁是谁：草稿不进缓存 */
    expect(readStore().p1).toBeUndefined();

    scope = 'p2';
    actSync(() => {
      hook.rerender();
    });
    scope = 'p1';
    actSync(() => {
      hook.rerender();
    });
    inputs[0].value = '';
    actSync(() => {
      vi.advanceTimersByTime(800);
    });

    expect(inputs[0].value).toBe('');
    hook.unmount();
  });

  it('显式给了 data-draft-key 的控件照旧缓存', async () => {
    mountContent(`
      <div><input data-draft-key="line1.port" value="5000" /><input data-draft-key="line2.port" value="6000" /></div>
    `);
    const inputs = Array.from(content.querySelectorAll('input'));
    let scope = 'p1';
    const hook = renderHook(() => useInputDraftCache(scope));
    actSync(() => {
      vi.advanceTimersByTime(1);
    });

    type(inputs[0], '5100');
    actSync(() => {
      vi.advanceTimersByTime(400);
    });
    expect(Object.values(readStore().p1 ?? {})).toContain('5100');

    scope = 'p2';
    actSync(() => {
      hook.rerender();
    });
    scope = 'p1';
    actSync(() => {
      hook.rerender();
    });
    inputs[0].value = '';
    actSync(() => {
      vi.advanceTimersByTime(800);
    });

    expect(inputs[0].value).toBe('5100');
    expect(inputs[1].value).toBe('6000');
    hook.unmount();
  });
});

describe('useInputDraftCache · 缓存不无限攒', () => {
  it('.content 之外的 DOM 变化不该把控件表作废', async () => {
    mountContent('<div><input aria-label="值" value="a1" /></div>');
    const input = content.querySelector('input') as HTMLInputElement;
    let scope = 'p1';
    const hook = renderHook(() => useInputDraftCache(scope));
    actSync(() => {
      vi.advanceTimersByTime(1);
    });

    type(input, 'A');
    actSync(() => {
      vi.advanceTimersByTime(400);
    });

    /* .content 外面插东西（消息监控那类面板）：不该影响 .content 里的控件 */
    const outside = document.createElement('div');
    outside.className = 'monitor';
    document.body.appendChild(outside);
    await flush();

    scope = 'p2';
    actSync(() => {
      hook.rerender();
    });
    scope = 'p1';
    actSync(() => {
      hook.rerender();
    });
    input.value = '';
    actSync(() => {
      vi.advanceTimersByTime(800);
    });

    expect(input.value).toBe('A');
    hook.unmount();
  });
});

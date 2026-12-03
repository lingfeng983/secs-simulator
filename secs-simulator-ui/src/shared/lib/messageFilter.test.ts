import { describe, expect, it } from 'vitest';
import type { WireMessage } from '../../api';
import {
  categorizeMessage,
  mergeKeyRebuildCount,
  mergeMessages,
  messageCounts,
  messageKey,
} from './messageFilter';

function message(partial: Partial<WireMessage>): WireMessage {
  return {
    sessionId: 'line1',
    direction: 'in',
    stream: 1,
    function: 1,
    wbit: true,
    body: '',
    at: 1,
    ...partial,
  };
}

describe('messageFilter', () => {
  it('按 SxFy 把报文归类', () => {
    expect(categorizeMessage(1, 1)).toBe('probe');
    expect(categorizeMessage(1, 2)).toBe('probe');
    expect(categorizeMessage(1, 3)).toBe('collection');
    expect(categorizeMessage(1, 4)).toBe('collection');
    expect(categorizeMessage(6, 1)).toBe('trace');
    expect(categorizeMessage(6, 2)).toBe('trace');
    expect(categorizeMessage(6, 11)).toBe('event');
    expect(categorizeMessage(6, 12)).toBe('event');
    expect(categorizeMessage(1, 13)).toBe('control');
    expect(categorizeMessage(1, 18)).toBe('control');
    expect(categorizeMessage(5, 1)).toBe('alarm');
    expect(categorizeMessage(10, 3)).toBe('terminal');
    expect(categorizeMessage(2, 41)).toBe('other');
  });

  it('合并时去重、按时间排序并保留最近 N 条', () => {
    const a = message({ at: 1, body: 'a' });
    const b = message({ at: 3, body: 'b' });
    const c = message({ at: 2, body: 'c' });

    const merged = mergeMessages([b], [a, b, c], 10);
    expect(merged.map((item) => item.body)).toEqual(['a', 'c', 'b']);

    const capped = mergeMessages([a], [b, c], 2);
    expect(capped.map((item) => item.body)).toEqual(['c', 'b']);
  });

  it('去重键区分方向与内容', () => {
    const left = message({ direction: 'in', at: 1, body: 'x' });
    const right = message({ direction: 'out', at: 1, body: 'x' });
    expect(messageKey(left)).not.toBe(messageKey(right));
    expect(mergeMessages([left], [left, right])).toHaveLength(2);
  });

  it('统计各分类条数', () => {
    const counts = messageCounts([
      message({ stream: 1, function: 1 }),
      message({ stream: 1, function: 2 }),
      message({ stream: 6, function: 11 }),
      message({ stream: 6, function: 1 }),
      message({ stream: 2, function: 41 }),
    ]);
    expect(counts.probe).toBe(2);
    expect(counts.event).toBe(1);
    expect(counts.trace).toBe(1);
    expect(counts.other).toBe(1);
  });
});

/**
 * 合并是高频路径：界面上每 150 ms 一次，缓冲里最多几千条。
 * 每轮都重建一份去重键集合，就是每轮几千个字符串的无用分配。
 */
describe('mergeMessages · 高频路径不复用键集合', () => {
  it('上一轮的结果数组带着键集合：下一轮不用重建', () => {
    const existing: WireMessage[] = [];
    for (let index = 0; index < 500; index += 1) {
      existing.push(message({ seq: index, at: index, body: `b${index}` }));
    }

    const before = mergeKeyRebuildCount();
    const first = mergeMessages(existing, [], 500);
    const afterFirst = mergeKeyRebuildCount();
    /* 第一次合并没有可复用的集合：重建一次 */
    expect(afterFirst).toBe(before + 1);

    const second = mergeMessages(first, [], 500);
    /* 第二次直接复用：不再重建 */
    expect(mergeKeyRebuildCount()).toBe(afterFirst);
    expect(second).toHaveLength(500);
  });

  it('调用方自带集合时直接用它（不再另建一份）', () => {
    const seen = new Set<string>();
    const left = message({ seq: 1, at: 1, body: 'a' });
    const before = mergeKeyRebuildCount();

    const merged = mergeMessages([], [left], 10, seen);

    expect(merged).toHaveLength(1);
    expect(seen.has(messageKey(left))).toBe(true);
    expect(mergeKeyRebuildCount()).toBe(before);
  });

  it('去重与顺序照旧：复用集合不能改变结果', () => {
    const a = message({ seq: 1, at: 1, body: 'a' });
    const b = message({ seq: 2, at: 3, body: 'b' });
    const c = message({ seq: 3, at: 2, body: 'c' });

    const first = mergeMessages([b], [a, b, c], 10);
    const second = mergeMessages(first, [c], 10);

    expect(second.map((item) => item.body)).toEqual(['a', 'c', 'b']);
  });
});

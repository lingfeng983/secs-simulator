// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  beginSelfSave,
  discardSections,
  endSelfSave,
  getDraftSnapshot,
  isDirtySnapshot,
  loadDraft,
  setDraftModifiedMs,
  setDraftText,
  waitForSelfSave,
} from './configDraftStore';
import { changedSections, sectionPayload } from '../shared/lib/configSections';
import { parseConfigDocument } from '../features/editors/templateConfig';

const BASE = JSON.stringify({
  session: { id: 'D1', port: 5000, timeouts: { T3: 45 } },
  equipment: {
    name: 'ETCH-01',
    idSpace: { svidBase: 1000, ceidBase: 2000 },
    units: [{ unitId: 1, name: 'CH1', svids: [{ offset: 1, slot: 'TEMP_PV' }], reports: [], ceids: [] }],
  },
  events: { maxPerSec: 50, s6f11Wbit: true, s6f1Wbit: false, plans: [{ id: 'p1', ceid: 2001 }] },
}, null, 2);

describe('草稿按段放弃与自写保护', () => {
  it('discardSections 只回滚指定段，保留其它页的草稿改动', async () => {
    const name = `discard-${Date.now()}-${Math.random()}.json`;
    await loadDraft(name, async () => ({ text: BASE, modifiedMs: 10 }));
    const doc = parseConfigDocument(BASE);
    if (!doc.ok) throw new Error('BASE 解析失败');
    const baseSession = sectionPayload(['session'], doc.config.root);
    const root = structuredClone(doc.config.root) as Record<string, unknown>;
    (root.session as Record<string, unknown>).port = 5999;
    (root.equipment as Record<string, unknown>).constants = [{ id: 501, value: 999 }];
    setDraftText(name, JSON.stringify(root, null, 2));
    expect(changedSections(getDraftSnapshot(name).current, getDraftSnapshot(name).baseline))
      .toEqual(expect.arrayContaining(['session', 'constants']));

    discardSections(name, ['session']);
    const snap = getDraftSnapshot(name);
    expect(changedSections(snap.current, snap.baseline)).toEqual(['constants']);
    const after = parseConfigDocument(snap.text);
    if (!after.ok) throw new Error('草稿解析失败');
    expect(sectionPayload(['session'], after.config.root)).toEqual(baseSession);
    expect(isDirtySnapshot(snap)).toBe(true);
  });

  it('setDraftModifiedMs 只刷新时间戳时不覆盖基线原文（自写回读防误报）', async () => {
    const name = `mtime-${Date.now()}-${Math.random()}.json`;
    await loadDraft(name, async () => ({ text: BASE, modifiedMs: 1 }));
    /* 服务端把内容 pretty-print 成紧凑格式回读：若拿它覆盖 baselineText 就会误判外部修改 */
    setDraftModifiedMs(name, 2);
    expect(getDraftSnapshot(name).modifiedMs).toBe(2);
    expect(getDraftSnapshot(name).baselineText).toBe(BASE);
  });

  it('waitForSelfSave 等所有并发本端写入结束后才返回', async () => {
    const name = 'self-save-counter.json';
    await waitForSelfSave(name);
    beginSelfSave(name);
    beginSelfSave(name);
    let done = false;
    const waiter = waitForSelfSave(name).then(() => { done = true; });
    endSelfSave(name);
    await Promise.resolve();
    expect(done).toBe(false);
    endSelfSave(name);
    await waiter;
    expect(done).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { contextHelpFor } from './contextHelp';
import {
  DEVICE_CONFIG_PAGES,
  DEVICE_RUNTIME_PAGES,
  HOST_CONFIG_PAGES,
  HOST_RUNTIME_PAGES,
  type Route,
} from '../router';

/**
 * 情境帮助：每个页面都要有内容，且写的是"能做什么/下一步"，不是空话。
 *
 * <p>漏掉一页的代价是那一页按 ? 什么也看不到——比没有帮助更糟，因为它让人以为
 * 帮助在别处。所以这里按页签清单逐页过一遍。</p>
 */

function check(help: ReturnType<typeof contextHelpFor>): void {
  expect(help.title.trim()).not.toBe('');
  expect(help.goals.length).toBeGreaterThan(0);
  for (const goal of help.goals) {
    expect(goal.trim()).not.toBe('');
  }
  for (const tip of help.next) {
    expect(tip.trim()).not.toBe('');
  }
}

describe('contextHelpFor', () => {
  it('顶层页面都有帮助', () => {
    const routes: Route[] = [
      { name: 'workbench' },
      { name: 'hosts' },
      { name: 'templates' },
      { name: 'svid-templates' },
      { name: 'host-templates' },
      { name: 'system', page: 'audit' },
    ];

    for (const route of routes) {
      check(contextHelpFor(route));
    }
  });

  it('设备配置区与运行区的每一页都有帮助', () => {
    for (const page of DEVICE_CONFIG_PAGES) {
      check(contextHelpFor({ name: 'device', sessionId: 's1', zone: 'config', page }));
    }
    for (const page of DEVICE_RUNTIME_PAGES) {
      check(contextHelpFor({ name: 'device', sessionId: 's1', zone: 'runtime', page }));
    }
  });

  it('主机配置区与运行区的每一页都有帮助', () => {
    for (const page of HOST_CONFIG_PAGES) {
      check(contextHelpFor({ name: 'host', hostId: 'h1', zone: 'config', page }));
    }
    for (const page of HOST_RUNTIME_PAGES) {
      check(contextHelpFor({ name: 'host', hostId: 'h1', zone: 'runtime', page }));
    }
  });

  it('同一页的标题稳定，不随设备或主机 id 变化', () => {
    const first = contextHelpFor({ name: 'device', sessionId: 'a', zone: 'config', page: 'svids' });
    const second = contextHelpFor({ name: 'device', sessionId: 'b', zone: 'config', page: 'svids' });

    expect(first.title).toBe(second.title);
    expect(first.title).toContain('变量配置');
  });
});

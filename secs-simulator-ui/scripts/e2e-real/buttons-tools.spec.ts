import { expect, test, type APIRequestContext, type Download, type Locator, type Page } from '@playwright/test';

/**
 * 独立工具页 · 按钮全覆盖（真实后端）。
 *
 * <p>覆盖设备模板 / 参数模板 / 主机模板 / 审计四页的可见按钮与组合：
 * 新建、编辑、删除确认（取消/确认）、复制、预览（播放/暂停）、套用新建主机、
 * 导入/导出、校验、过滤、排序、载入更早与导入视图。用例自带清理：
 * 只清理本文件创建的前缀资源（e2e-btn- / E2E按钮），绝不动内置条目。</p>
 */

test.skip(process.env.E2E_REAL_URL === undefined, '需要 E2E_REAL_URL 指向真实 secs-sim');

const ID_PREFIX = 'e2e-btn-';
const NAME_PREFIX = 'E2E按钮';

/**
 * 生成带本次运行随机后缀的资源标识。
 *
 * <p>让每次运行的模板 id 彼此不同：历史软删记录仍留在库里，用例之间互不干扰，
 * 审计种子配置名也一并唯一，避免与历史记录混淆。</p>
 */
function uniqueId(label: string): string {
  return `${ID_PREFIX}${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 浏览器里去掉 showSaveFilePicker，让导出统一走可断言的下载回退路径。 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
});

/** 清理本文件创建的资源（前缀匹配，不碰内置与用户数据）。 */
async function cleanupArtifacts(request: APIRequestContext): Promise<void> {
  try {
    const configs = await (await request.get('/api/v1/configs')).json() as { configs?: Array<{ name?: string }> };
    for (const item of configs.configs ?? []) {
      if (typeof item.name === 'string' && item.name.startsWith(ID_PREFIX)) {
        await request.delete(`/api/v1/configs/${encodeURIComponent(item.name)}`).catch(() => undefined);
      }
    }
  } catch {
    /* 清理失败不影响用例结论 */
  }
  try {
    const templates = await (await request.get('/api/v1/templates')).json() as { templates?: Array<{ id?: string; source?: string }> };
    for (const item of templates.templates ?? []) {
      if (item.source === 'custom' && typeof item.id === 'string' && item.id.startsWith(ID_PREFIX)) {
        await request.delete(`/api/v1/templates/${encodeURIComponent(item.id)}`).catch(() => undefined);
      }
    }
  } catch {
    /* 同上 */
  }
  try {
    const paramTemplates = await (await request.get('/api/v2/param-templates')).json() as { templates?: Array<{ id?: string; source?: string; name?: string }> };
    for (const item of paramTemplates.templates ?? []) {
      if (item.source === 'custom' && typeof item.name === 'string' && item.name.startsWith(NAME_PREFIX)) {
        await request.delete(`/api/v2/param-templates/${encodeURIComponent(item.id ?? '')}`).catch(() => undefined);
      }
    }
  } catch {
    /* 同上 */
  }
  try {
    const hostTemplates = await (await request.get('/api/v2/host-templates')).json() as { templates?: Array<{ id?: string; name?: string }> };
    for (const item of hostTemplates.templates ?? []) {
      if (typeof item.name === 'string' && item.name.startsWith(NAME_PREFIX)) {
        await request.delete(`/api/v2/host-templates/${encodeURIComponent(item.id ?? '')}`).catch(() => undefined);
      }
    }
  } catch {
    /* 同上 */
  }
  try {
    const hosts = await (await request.get('/api/v2/hosts')).json() as { hosts?: Array<{ id?: string; name?: string }> };
    for (const item of hosts.hosts ?? []) {
      if (typeof item.name === 'string' && item.name.startsWith(NAME_PREFIX)) {
        await request.delete(`/api/v2/hosts/${encodeURIComponent(item.id ?? '')}`).catch(() => undefined);
      }
    }
  } catch {
    /* 同上 */
  }
}

test.beforeAll(async ({ request }) => {
  await cleanupArtifacts(request);
});

test.afterEach(async ({ request }) => {
  await cleanupArtifacts(request);
});

/** 直接进 hash 路由并等目标面板可见。 */
async function gotoPanel(page: Page, hash: string, panelSelector: string): Promise<void> {
  await page.goto(`/#${hash}`);
  await expect(page.locator(panelSelector)).toBeVisible({ timeout: 15_000 });
}

/** 侧栏「独立工具」入口进入。 */
async function openViaNav(page: Page, label: string, panelSelector: string): Promise<void> {
  await page.locator('.sidenav .nav-item', { hasText: label }).first().click();
  await expect(page.locator(panelSelector)).toBeVisible({ timeout: 15_000 });
}

/** 失焦才提交的文本框：填值后 blur 一次。 */
async function fillCommit(input: Locator, value: string): Promise<void> {
  await input.fill(value);
  await input.blur();
}

/** 读取下载文件文本（createReadStream + TextDecoder，不依赖 Node 类型）。 */
async function readDownload(download: Download): Promise<string> {
  const stream = await download.createReadStream();
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of stream as AsyncIterable<Uint8Array>) {
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * 构造上传负载：用运行时 Node Buffer 生成，避免在无 @types/node 的 tsc 下报类型。
 * 返回的 buffer 在运行时就是真实 Buffer，类型上收成 never 以满足 setFiles 的入参约束。
 */
function uploadPayload(name: string, mimeType: string, content: string): { name: string; mimeType: string; buffer: never } {
  const nodeBuffer = (globalThis as unknown as {
    Buffer: { from(input: string, encoding: string): unknown };
  }).Buffer;
  return { name, mimeType, buffer: nodeBuffer.from(content, 'utf8') as never };
}

/** 取表格一列文本（按列序号）。 */
async function columnTexts(panel: Locator, columnIndex: number): Promise<string[]> {
  const rows = panel.locator('tbody tr');
  const count = await rows.count();
  const values: string[] = [];
  for (let i = 0; i < count; i += 1) {
    values.push((await rows.nth(i).locator('td').nth(columnIndex).innerText()).trim());
  }
  return values;
}

/** 与前端 compareValues 一致的字符串比较（小写按码元）。 */
function compareText(left: string, right: string): number {
  const l = left.toLowerCase();
  const r = right.toLowerCase();
  if (l === r) {
    return 0;
  }
  return l < r ? -1 : 1;
}

/** 按比较器给数组稳定排序。 */
function stableSort<T>(items: readonly T[], compare: (left: T, right: T) => number): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const result = compare(left.item, right.item);
      return result !== 0 ? result : left.index - right.index;
    })
    .map((entry) => entry.item);
}

test('独立工具：侧栏导航进入四页面板且无脚本异常', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/#/workbench');
  const tools: ReadonlyArray<[string, string]> = [
    ['主机模板', '#panel-host-templates'],
    ['设备模板', '#panel-templates'],
    ['参数模板', '#panel-svid-templates'],
    ['审计', '#panel-audit'],
  ];
  for (const [label, selector] of tools) {
    await openViaNav(page, label, selector);
    await expect(page.locator(selector)).toBeVisible();
  }
  expect(errors, '导航遍历期间不应有脚本异常').toEqual([]);
});

/* ==== 设备模板 ==== */

test('设备模板：新建弹框禁用态、源切换确认、校验与保存创建', async ({ page, request }) => {
  const templateId = uniqueId('tpl-a');
  await gotoPanel(page, '/templates', '#panel-templates');
  const panel = page.locator('#panel-templates');
  await expect(panel.locator('tbody tr', { hasText: 'etch' }).first()).toBeVisible();
  await expect(panel.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);

  await panel.getByRole('button', { name: /新建模板/ }).click();
  const dialog = page.getByRole('dialog', { name: '新建设备模板' });
  await expect(dialog).toBeVisible();
  const idInput = dialog.getByLabel('模板 id');
  const copySelect = dialog.getByLabel('从哪个模板复制');
  const saveButton = dialog.locator('.modal-foot').getByRole('button', { name: '保存并创建' });
  const status = dialog.locator('.template-editor-status');

  await expect(idInput).toHaveValue('');
  await expect(copySelect).toHaveValue('bare');
  await expect(status).toHaveText('尚未创建');
  await expect(saveButton).toBeDisabled();
  await expect(saveButton).toHaveAttribute('title', '请在概览中填写有效的模板 id');
  await expect(dialog.getByRole('button', { name: '取消' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: '导入 JSON' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: '导出 JSON' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: '校验' })).toBeEnabled();
  await expect(dialog.getByLabel('设备名称')).toHaveValue('DEVICE');

  /* 非法 id 与重复 id 都禁用保存并说明原因 */
  await idInput.fill('-bad id');
  await expect(saveButton).toBeDisabled();
  await expect(saveButton).toHaveAttribute('title', '请在概览中填写有效的模板 id');
  await idInput.fill('etch');
  await expect(dialog.locator('.problems', { hasText: '模板 id 已存在，请换一个。' })).toBeVisible();
  await expect(saveButton).toBeDisabled();
  await expect(saveButton).toHaveAttribute('title', '模板 id 已存在');

  await idInput.fill(templateId);
  await expect(saveButton).toBeEnabled();
  await expect(dialog.locator('.problems', { hasText: '模板 id 已存在' })).toHaveCount(0);

  /* 未改动时切换复制源：直接读取源模板并替换基线 */
  await copySelect.selectOption('etch');
  await expect(copySelect).toHaveValue('etch');
  await expect(dialog.locator('.modal-body .inline-note')).toHaveText('已复制源模板，可切换页签继续配置，保存后才会创建。');
  await expect(status).toHaveText('尚未创建');

  /* 改动后切换复制源：先确认；取消保留当前改动，确认才替换 */
  await fillCommit(dialog.getByLabel('设备名称'), 'E2E-DEV-DIRTY');
  await expect(dialog.getByLabel('设备名称')).toHaveValue('E2E-DEV-DIRTY');
  /* 新建态下状态文案固定为「尚未创建」，是否可保存看按钮与脏关闭确认 */
  await expect(status).toHaveText('尚未创建');
  await copySelect.selectOption('cvd');
  const changeSource = page.getByRole('dialog', { name: '更换源模板' });
  await expect(changeSource).toBeVisible();
  await expect(changeSource).toContainText('更换源模板会替换各页尚未保存的配置');
  await changeSource.getByRole('button', { name: '取消', exact: true }).click();
  await expect(changeSource).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(copySelect).toHaveValue('etch');
  await expect(status).toHaveText('尚未创建');
  await expect(dialog.getByLabel('设备名称')).toHaveValue('E2E-DEV-DIRTY');

  await copySelect.selectOption('cvd');
  await expect(changeSource).toBeVisible();
  await changeSource.getByRole('button', { name: '更换', exact: true }).click();
  await expect(changeSource).toHaveCount(0);
  await expect(dialog.locator('.modal-body .inline-note')).toHaveText('已复制源模板，可切换页签继续配置，保存后才会创建。');
  await expect(status).toHaveText('尚未创建');
  await expect(copySelect).toHaveValue('cvd');
  await expect(dialog.getByLabel('设备名称')).toHaveValue('DEVICE');

  /* 校验通过后保存创建，弹框留在原地转为编辑自定义模板 */
  await dialog.getByRole('button', { name: '校验', exact: true }).click();
  await expect(dialog.locator('.modal-body .inline-note')).toHaveText('校验通过');
  await expect(dialog.locator('.problems')).toHaveCount(0);
  await saveButton.click();
  await expect(page.locator('.toast-success', { hasText: `已保存模板 ${templateId}` })).toBeVisible();
  const savedDialog = page.getByRole('dialog', { name: `编辑设备模板 · ${templateId}` });
  await expect(savedDialog).toBeVisible();
  await expect(savedDialog.locator('.template-editor-status')).toHaveText('已保存');
  await expect(savedDialog.locator('.modal-body .inline-note')).toHaveText(`已保存模板 ${templateId}`);
  await expect(savedDialog.locator('.modal-foot').getByRole('button', { name: '保存', exact: true })).toBeDisabled();

  const templates = await (await request.get('/api/v1/templates')).json() as {
    templates: Array<{ id: string; label: string; description: string; source: string }>;
  };
  const created = templates.templates.find((item) => item.id === templateId);
  expect(created, '保存后模板清单里应出现新模板').toBeTruthy();
  expect(created?.source).toBe('custom');
  expect(created?.label).toBe(templateId);
  expect(created?.description).toBe('自定义模板');

  /* 无未保存改动时取消直接关闭；列表出现自定义行与删除按钮 */
  await savedDialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const row = panel.locator('tbody tr', { hasText: templateId });
  await expect(row).toBeVisible();
  await expect(row).toContainText('自定义');
  await expect(row.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: '删除', exact: true })).toBeVisible();
});

test('设备模板：内置另存为、自定义行编辑、删除确认取消/确认', async ({ page, request }) => {
  const templateId = uniqueId('as-etch');
  await gotoPanel(page, '/templates', '#panel-templates');
  const panel = page.locator('#panel-templates');
  const originalEtch = (await (await request.get('/api/v1/templates/etch')).json() as { text: string }).text;

  /* 内置行编辑：只能另存，重复 id 禁用保存 */
  await panel.locator('tbody tr', { hasText: 'etch' }).first().getByRole('button', { name: '编辑', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '编辑设备模板 · etch' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.template-editor-status')).toHaveText('内置模板 · 只能另存');
  const saveAsId = dialog.getByLabel('另存为模板 id');
  await expect(saveAsId).toHaveValue('etch-custom');
  const saveAsButton = dialog.locator('.modal-foot').getByRole('button', { name: '另存为模板' });
  await expect(saveAsButton).toBeEnabled();

  await saveAsId.fill('etch');
  await expect(dialog.locator('.problems', { hasText: '模板 id 已存在，请换一个。' })).toBeVisible();
  await expect(saveAsButton).toBeDisabled();
  await expect(saveAsButton).toHaveAttribute('title', '模板 id 已存在');

  await saveAsId.fill(templateId);
  await expect(saveAsButton).toBeEnabled();
  await saveAsButton.click();
  await expect(page.locator('.toast-success', { hasText: `已保存模板 ${templateId}` })).toBeVisible();
  const savedDialog = page.getByRole('dialog', { name: `编辑设备模板 · ${templateId}` });
  await expect(savedDialog).toBeVisible();
  await expect(savedDialog.locator('.template-editor-status')).toHaveText('已保存');
  await expect(savedDialog.locator('.modal-foot').getByRole('button', { name: '保存', exact: true })).toBeDisabled();

  /* 内置模板内容未被覆盖 */
  const etchAfter = (await (await request.get('/api/v1/templates/etch')).json() as { text: string }).text;
  expect(etchAfter).toBe(originalEtch);

  await savedDialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  /* 自定义行编辑：模板 id 锁定，改设备名称后可保存 */
  const customRow = panel.locator('tbody tr', { hasText: templateId });
  await expect(customRow).toContainText('自定义');
  await customRow.getByRole('button', { name: '编辑', exact: true }).click();
  const editDialog = page.getByRole('dialog', { name: `编辑设备模板 · ${templateId}` });
  await expect(editDialog).toBeVisible();
  const editId = editDialog.getByLabel('模板 id');
  await expect(editId).toHaveValue(templateId);
  await expect(editId).toBeDisabled();
  const saveButton = editDialog.locator('.modal-foot').getByRole('button', { name: '保存', exact: true });
  await expect(saveButton).toBeDisabled();
  await fillCommit(editDialog.getByLabel('设备名称'), 'E2E-DEV-EDITED');
  await expect(editDialog.locator('.template-editor-status')).toHaveText('有未保存改动');
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(editDialog.locator('.template-editor-status')).toHaveText('已保存');
  await expect.poll(async () => {
    const text = (await (await request.get(`/api/v1/templates/${encodeURIComponent(templateId)}`)).json() as { text: string }).text;
    return (JSON.parse(text) as { equipment: { name: string } }).equipment.name;
  }).toBe('E2E-DEV-EDITED');
  await editDialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  /* 删除确认：取消保留，确认后才消失 */
  await customRow.getByRole('button', { name: '删除', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '删除模板' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText(`确定删除模板 ${templateId}？`);
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(customRow).toBeVisible();

  await customRow.getByRole('button', { name: '删除', exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.locator('.modal-foot').getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: `已删除模板 ${templateId}` })).toBeVisible();
  await expect(customRow).toHaveCount(0);
  await expect.poll(async () => (await request.get(`/api/v1/templates/${encodeURIComponent(templateId)}`)).status()).toBe(404);
  await expect(panel.locator('tbody tr', { hasText: 'etch' }).first()).toBeVisible();

  /* 软删后同 id 可重新创建（复活删除记录，而不是撞主键回 409） */
  const bareText = (await (await request.get('/api/v1/templates/bare')).json() as { text: string }).text;
  const recreated = await request.post('/api/v1/templates', { data: { id: templateId, text: bareText } });
  expect(recreated.status(), '软删后同 id 应可重新创建').toBe(200);
  const afterRecreate = await (await request.get('/api/v1/templates')).json() as {
    templates: Array<{ id: string; source: string }>;
  };
  expect(afterRecreate.templates.find((item) => item.id === templateId)?.source).toBe('custom');
  await request.delete(`/api/v1/templates/${encodeURIComponent(templateId)}`);
});

test('设备模板：导入导出 JSON、校验失败不保存、脏关闭确认取消/丢弃', async ({ page, request }) => {
  const importedId = uniqueId('imported');
  await gotoPanel(page, '/templates', '#panel-templates');
  const panel = page.locator('#panel-templates');
  const initialRows = await panel.locator('tbody tr').count();
  const bareText = (await (await request.get('/api/v1/templates/bare')).json() as { text: string }).text;
  const modified = JSON.parse(bareText) as { equipment: { name: string } };
  modified.equipment.name = 'E2E-BTN-IMPORT';
  const importedText = JSON.stringify(modified, null, 2);

  await panel.getByRole('button', { name: /新建模板/ }).click();
  const dialog = page.getByRole('dialog', { name: '新建设备模板' });
  await expect(dialog).toBeVisible();

  /* 模板 id 为空时导出回落到 template.json */
  const firstDownload = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出 JSON' }).click();
  const emptyIdDownload = await firstDownload;
  expect(emptyIdDownload.suggestedFilename()).toBe('template.json');
  await expect(page.locator('.toast-success', { hasText: '已导出模板' })).toContainText('已开始下载「template.json」');
  expect(await readDownload(emptyIdDownload)).toBe(bareText);

  /* 导入 JSON：切到全量配置、标脏、保留原文 */
  const chooserPromise = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: '导入 JSON' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(uploadPayload('e2e-import.json', 'application/json', importedText));
  await expect(dialog.locator('.modal-body .inline-note')).toHaveText('已导入 e2e-import.json（未保存，请先校验）');
  await expect(dialog.locator('.template-editor-status')).toHaveText('尚未创建');
  await expect(dialog.getByRole('tab', { name: '全量配置', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByLabel('模板 JSON 原文')).toHaveValue(importedText);

  /* 回概览填 id 并校验通过 */
  await dialog.getByRole('tab', { name: '概览', exact: true }).click();
  await dialog.getByLabel('模板 id').fill(importedId);
  await dialog.getByRole('button', { name: '校验', exact: true }).click();
  await expect(dialog.locator('.modal-body .inline-note')).toHaveText('校验通过');
  await expect(dialog.locator('.problems')).toHaveCount(0);

  /* 有合法 id 时导出文件名取模板 id，内容与当前原文一致 */
  const secondDownload = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出 JSON' }).click();
  const idDownload = await secondDownload;
  expect(idDownload.suggestedFilename()).toBe(`${importedId}.json`);
  await expect(page.locator('.toast-success', { hasText: '已导出模板' }).last()).toContainText(`已开始下载「${importedId}.json」`);
  expect(await readDownload(idDownload)).toBe(importedText);

  /* 改成非法 JSON：校验失败，保存被拦下且不创建模板 */
  await dialog.getByRole('tab', { name: '全量配置', exact: true }).click();
  await dialog.getByLabel('模板 JSON 原文').fill('{"schemaVersion": 7,');
  await dialog.getByRole('button', { name: '校验', exact: true }).click();
  await expect(dialog.locator('.modal-body .inline-note')).toHaveText('校验未通过');
  await expect(dialog.locator('ul.problems li').first()).toBeVisible();
  await dialog.locator('.modal-foot').getByRole('button', { name: '保存并创建' }).click();
  await expect(dialog.locator('.modal-body .inline-note')).toHaveText('未保存，请检查提示');
  const afterFail = await (await request.get('/api/v1/templates')).json() as { templates: Array<{ id: string }> };
  expect(afterFail.templates.some((item) => item.id === importedId)).toBe(false);

  /* 脏关闭：先取消确认留在编辑框，再 Esc 唤起确认后丢弃关闭 */
  await dialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  const discard = page.getByRole('dialog', { name: '丢弃未保存的改动' });
  await expect(discard).toBeVisible();
  await expect(discard).toContainText('关闭后会丢弃各页尚未保存的修改');
  await discard.getByRole('button', { name: '取消', exact: true }).click();
  await expect(discard).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('模板 JSON 原文')).toHaveValue('{"schemaVersion": 7,');

  await page.keyboard.press('Escape');
  await expect(discard).toBeVisible();
  await discard.getByRole('button', { name: '丢弃并关闭', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await panel.locator('tbody tr').count()).toBe(initialRows);
  const afterDiscard = await (await request.get('/api/v1/templates')).json() as { templates: Array<{ id: string }> };
  expect(afterDiscard.templates.some((item) => item.id === importedId)).toBe(false);

  /* 干净的新建弹框取消直接关闭，不出现丢弃确认 */
  await panel.getByRole('button', { name: /新建模板/ }).click();
  const cleanDialog = page.getByRole('dialog', { name: '新建设备模板' });
  await expect(cleanDialog).toBeVisible();
  await cleanDialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await panel.locator('tbody tr').count()).toBe(initialRows);
});

test('设备模板：搜索、排序表头与搜索加排序组合', async ({ page, request }) => {
  const sortId = uniqueId('sort');
  const bareText = (await (await request.get('/api/v1/templates/bare')).json() as { text: string }).text;
  const seeded = await request.post('/api/v1/templates', { data: { id: sortId, text: bareText } });
  expect(seeded.ok()).toBeTruthy();

  await gotoPanel(page, '/templates', '#panel-templates');
  const panel = page.locator('#panel-templates');
  const seedRow = panel.locator('tbody tr', { hasText: sortId });
  await expect(seedRow).toBeVisible();

  const templates = (await (await request.get('/api/v1/templates')).json() as {
    templates: Array<{ id: string; label: string; source: string; description: string }>;
  }).templates;
  type Item = (typeof templates)[number];
  const specs: ReadonlyArray<{
    header: string;
    column: number;
    key: (item: Item) => string;
    domToValue: (text: string) => string;
  }> = [
    { header: '模板 id', column: 0, key: (item) => item.id, domToValue: (text) => text },
    { header: '名称', column: 1, key: (item) => item.label, domToValue: (text) => text },
    { header: '来源', column: 2, key: (item) => item.source, domToValue: (text) => (text === '内置' ? 'builtin' : 'custom') },
    { header: '说明', column: 3, key: (item) => item.description, domToValue: (text) => text },
  ];
  const initialByColumn = new Map<number, string[]>();
  for (const spec of specs) {
    initialByColumn.set(spec.column, (await columnTexts(panel, spec.column)).map(spec.domToValue));
  }

  for (const spec of specs) {
    const sortButton = panel.getByTitle(`按「${spec.header}」排序`);
    const headerCell = panel.locator('th', { hasText: spec.header }).first();
    const ascExpected = stableSort(templates, (left, right) => compareText(spec.key(left), spec.key(right))).map(spec.key);
    const descExpected = stableSort(templates, (left, right) => -compareText(spec.key(left), spec.key(right))).map(spec.key);

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'ascending');
    expect((await columnTexts(panel, spec.column)).map(spec.domToValue)).toEqual(ascExpected);

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'descending');
    expect((await columnTexts(panel, spec.column)).map(spec.domToValue)).toEqual(descExpected);

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'none');
    expect((await columnTexts(panel, spec.column)).map(spec.domToValue)).toEqual(initialByColumn.get(spec.column));
  }

  /* 搜索框：命中 id / 说明，无匹配时空态；搜索与排序叠加 */
  const search = panel.getByLabel('搜索模板 id / 名称 / 说明');
  await search.fill(sortId);
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('.table-count')).toHaveText(`1 / ${templates.length} 条`);
  await panel.getByTitle('按「名称」排序').click();
  await expect(panel.locator('th', { hasText: '名称' }).first()).toHaveAttribute('aria-sort', 'ascending');
  await expect(seedRow).toBeVisible();
  await search.fill('自定义');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(seedRow).toBeVisible();
  await search.fill('zzz不存在');
  await expect(panel.locator('.empty-state')).toContainText('没有匹配「zzz不存在」的行');
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(templates.length);
  const namesAfter = await columnTexts(panel, 1);
  const sortedByLabel = stableSort(templates, (left, right) => compareText(left.label, right.label)).map((item) => item.label);
  expect(namesAfter).toEqual(sortedByLabel);
});

/* ==== 参数模板 ==== */

test('参数模板：新建弹框校验、取消不改列表、曲线编辑与保存', async ({ page, request }) => {
  await gotoPanel(page, '/svid-templates', '#panel-svid-templates');
  const panel = page.locator('#panel-svid-templates');
  await expect(panel.locator('tbody tr').first()).toBeVisible();
  const initialRows = await panel.locator('tbody tr').count();
  await expect(panel.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0);
  const firstRow = panel.locator('tbody tr').first();
  await expect(firstRow.getByRole('button', { name: '复制', exact: true })).toBeVisible();
  await expect(firstRow.getByRole('button', { name: '预览', exact: true })).toBeVisible();

  /* 打开新建弹框：名称为空时保存禁用；取消不影响列表 */
  await panel.getByRole('button', { name: /新建模板/ }).click();
  let dialog = page.getByRole('dialog', { name: '新建参数模板' });
  await expect(dialog).toBeVisible();
  const saveButton = dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true });
  const nameInput = dialog.locator('input[placeholder="例如 炉温三段程序"]');
  const descInput = dialog.locator('input[placeholder="一句话说明变化逻辑与量纲参考"]');
  await expect(nameInput).toHaveValue('');
  await expect(saveButton).toBeDisabled();
  await expect(dialog.getByLabel('值定义形态')).toHaveValue('curve');
  await expect(dialog.locator('svg.param-curve-chart').first()).toBeVisible();
  await expect(dialog.locator('.template-form-preview-shape')).toContainText('曲线');
  await fillCommit(nameInput, 'E2E按钮参数-放弃');
  await expect(saveButton).toBeEnabled();
  await dialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await panel.locator('tbody tr').count()).toBe(initialRows);
  const beforeCreate = await (await request.get('/api/v2/param-templates')).json() as { templates: Array<{ name: string }> };
  expect(beforeCreate.templates.some((item) => item.name === 'E2E按钮参数-放弃')).toBe(false);

  /* 重新打开：填名称说明，改曲线参数并实时预览，保存创建 */
  await panel.getByRole('button', { name: /新建模板/ }).click();
  dialog = page.getByRole('dialog', { name: '新建参数模板' });
  await expect(dialog).toBeVisible();
  await fillCommit(dialog.locator('input[placeholder="例如 炉温三段程序"]'), 'E2E按钮参数-新建');
  await fillCommit(dialog.locator('input[placeholder="一句话说明变化逻辑与量纲参考"]'), 'E2E按钮参数说明');
  await expect(saveButton).toBeEnabled();
  await fillCommit(dialog.getByLabel('最大值'), '200');
  await fillCommit(dialog.getByLabel('周期 ms'), '30000');
  await expect(dialog.locator('svg.param-curve-chart').first()).toBeVisible();
  await saveButton.click();
  await expect(page.locator('.toast-success', { hasText: '已新建参数模板「E2E按钮参数-新建」' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const row = panel.locator('tbody tr', { hasText: 'E2E按钮参数-新建' });
  await expect(row).toBeVisible();
  await expect(row).toContainText('曲线');
  await expect(row).toContainText('自定义');
  await expect(row).toContainText('E2E按钮参数说明');
  await expect(row.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: '预览', exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: '删除', exact: true })).toBeVisible();

  const created = (await (await request.get('/api/v2/param-templates')).json() as {
    templates: Array<{ id: string; name: string; description: string; source: string; body: { source: { mode: string; curve?: { max: number; periodMs: number } } } }>;
  }).templates.find((item) => item.name === 'E2E按钮参数-新建');
  expect(created, '保存后库里应出现新参数模板').toBeTruthy();
  expect(created?.source).toBe('custom');
  expect(created?.description).toBe('E2E按钮参数说明');
  expect(created?.body.source.mode).toBe('curve');
  expect(created?.body.source.curve?.max).toBe(200);
  expect(created?.body.source.curve?.periodMs).toBe(30000);
});

test('参数模板：内置复制保存、自定义编辑（切换形态）与删除确认', async ({ page, request }) => {
  await gotoPanel(page, '/svid-templates', '#panel-svid-templates');
  const panel = page.locator('#panel-svid-templates');
  const builtinRow = panel.locator('tbody tr', { hasText: '正弦炉温波动' });
  await expect(builtinRow).toBeVisible();
  await expect(builtinRow).toContainText('内置');

  /* 内置行复制：取消不改列表；确认保存后生成自定义副本 */
  await builtinRow.getByRole('button', { name: '复制', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '复制参数模板 正弦炉温波动' });
  await expect(dialog).toBeVisible();
  const nameInput = dialog.locator('input[placeholder="例如 炉温三段程序"]');
  await expect(nameInput).toHaveValue('正弦炉温波动 副本');
  await expect(dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true })).toBeEnabled();
  await dialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.locator('tbody tr', { hasText: '正弦炉温波动 副本' })).toHaveCount(0);

  await builtinRow.getByRole('button', { name: '复制', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '复制参数模板 正弦炉温波动' });
  await expect(dialog).toBeVisible();
  await fillCommit(dialog.locator('input[placeholder="例如 炉温三段程序"]'), 'E2E按钮参数-复制');
  await dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: '已新建参数模板「E2E按钮参数-复制」' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const copiedRow = panel.locator('tbody tr', { hasText: 'E2E按钮参数-复制' });
  await expect(copiedRow).toBeVisible();
  await expect(copiedRow).toContainText('自定义');
  await expect(copiedRow).toContainText('曲线');
  await expect(builtinRow).toContainText('内置');

  const afterCopy = (await (await request.get('/api/v2/param-templates')).json() as {
    templates: Array<{ id: string; name: string; description: string; source: string; body: { source: { mode: string; value?: number } } }>;
  }).templates;
  const copied = afterCopy.find((item) => item.name === 'E2E按钮参数-复制');
  expect(copied, '复制保存后应生成自定义参数模板').toBeTruthy();
  expect(copied?.source).toBe('custom');
  const copiedId = copied?.id ?? '';

  /* 自定义行编辑：改名并切到常量形态，保存后列表与库同步更新 */
  await copiedRow.getByRole('button', { name: '编辑', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '编辑参数模板 E2E按钮参数-复制' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input[placeholder="例如 炉温三段程序"]')).toHaveValue('E2E按钮参数-复制');
  await fillCommit(dialog.locator('input[placeholder="例如 炉温三段程序"]'), 'E2E按钮参数-已编辑');
  const modeSelect = dialog.getByLabel('值定义形态');
  await modeSelect.focus();
  await page.keyboard.press('ArrowUp');
  await expect(modeSelect).toHaveValue('const');
  const valueInput = dialog.locator('.svid-source-detail input[type=number]');
  await expect(valueInput).toHaveCount(1);
  await fillCommit(valueInput, '42');
  await expect(dialog.locator('svg.param-curve-chart').first()).toBeVisible();
  await dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: '已保存参数模板「E2E按钮参数-已编辑」' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const editedRow = panel.locator('tbody tr', { hasText: 'E2E按钮参数-已编辑' });
  await expect(editedRow).toBeVisible();
  await expect(editedRow).toContainText('常量');
  await expect(panel.locator('tbody tr', { hasText: 'E2E按钮参数-复制' })).toHaveCount(0);
  const afterEdit = (await (await request.get('/api/v2/param-templates')).json() as {
    templates: Array<{ id: string; name: string; body: { source: { mode: string; value?: number } } }>;
  }).templates;
  const edited = afterEdit.find((item) => item.id === copiedId);
  expect(edited?.name).toBe('E2E按钮参数-已编辑');
  expect(edited?.body.source).toEqual({ mode: 'const', value: 42 });
  expect(afterEdit.filter((item) => item.name === 'E2E按钮参数-已编辑')).toHaveLength(1);

  /* 删除确认：取消保留，确认后删除 */
  await editedRow.getByRole('button', { name: '删除', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '删除参数模板' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('确定删除参数模板「E2E按钮参数-已编辑」？');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(editedRow).toBeVisible();

  await editedRow.getByRole('button', { name: '删除', exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.locator('.modal-foot').getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: '已删除参数模板「E2E按钮参数-已编辑」' })).toBeVisible();
  await expect(editedRow).toHaveCount(0);
  await expect.poll(async () => {
    const list = (await (await request.get('/api/v2/param-templates')).json() as { templates: Array<{ id: string }> }).templates;
    return list.some((item) => item.id === copiedId);
  }).toBe(false);
  await expect(builtinRow).toBeVisible();
});

test('参数模板：预览播放暂停、搜索与排序表头', async ({ page, request }) => {
  const seeded = await request.post('/api/v2/param-templates', {
    data: {
      name: 'E2E按钮参数-排序',
      description: 'zzz 排序说明',
      body: JSON.stringify({ source: { mode: 'const', value: 7 } }),
    },
  });
  expect(seeded.ok()).toBeTruthy();

  await gotoPanel(page, '/svid-templates', '#panel-svid-templates');
  const panel = page.locator('#panel-svid-templates');
  const seedRow = panel.locator('tbody tr', { hasText: 'E2E按钮参数-排序' });
  await expect(seedRow).toBeVisible();
  const total = Number((await panel.locator('.table-count').innerText()).replace(/[^\d]/g, ''));

  /* 预览模态：曲线渲染、播放/暂停、时长与速度、重新模拟、关闭与 Esc */
  const constRow = panel.locator('tbody tr', { hasText: '恒温保温' });
  await constRow.getByRole('button', { name: '预览', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '预览参数模板 · 恒温保温' });
  await expect(preview).toBeVisible();
  await expect(preview.locator('svg.param-curve-chart')).toBeVisible();
  await expect(preview.locator('.param-preview-stats')).toContainText('180');
  await expect(preview.locator('.param-preview-stat').first()).toContainText('当前读数');

  const playButton = preview.getByRole('button', { name: /播放/ });
  await expect(playButton).toBeVisible();
  await playButton.click();
  const pauseButton = preview.getByRole('button', { name: /暂停/ });
  await expect(pauseButton).toBeVisible();
  await pauseButton.click();
  await expect(preview.getByRole('button', { name: /播放/ })).toBeVisible();

  const toolbarSelects = preview.locator('.param-preview-toolbar select');
  await expect(toolbarSelects).toHaveCount(2);
  await toolbarSelects.nth(0).selectOption('60000');
  await expect(preview.locator('.param-preview-stat', { hasText: '模拟时长' }).last()).toContainText('01:00');
  await toolbarSelects.nth(1).selectOption('4');
  await expect(toolbarSelects.nth(1)).toHaveValue('4');
  await preview.getByRole('button', { name: /重新模拟/ }).click();
  await expect(preview.locator('svg.param-curve-chart')).toBeVisible();
  await preview.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await constRow.getByRole('button', { name: '预览', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '预览参数模板 · 恒温保温' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  /* 搜索框：命中名称/说明，无匹配为空态 */
  const search = panel.getByLabel('搜索名称 / 说明');
  await search.fill('恒温保温');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('.table-count')).toHaveText(`1 / ${total} 条`);
  await search.fill('E2E按钮参数-排序');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(seedRow).toBeVisible();
  await search.fill('不存在xyz');
  await expect(panel.locator('.empty-state')).toContainText('没有匹配「不存在xyz」的行');
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(total);

  const entries = (await (await request.get('/api/v2/param-templates')).json() as {
    templates: Array<{ id: string; name: string; description: string; source: string; body: { source: { mode?: string } } }>;
  }).templates;
  const kindLabel = (mode: string | undefined): string => ({
    const: '常量', curve: '曲线', expr: '表达式', cycle: '按片',
  } as Record<string, string>)[mode ?? ''] ?? '未配置';
  const specs: ReadonlyArray<{
    header: string;
    column: number;
    domToValue: (text: string) => string;
  }> = [
    { header: '名称', column: 0, domToValue: (text) => text },
    { header: '形式', column: 1, domToValue: (text) => text },
    { header: '说明', column: 2, domToValue: (text) => text },
    { header: '来源', column: 3, domToValue: (text) => (text === '内置' ? 'builtin' : 'custom') },
  ];
  const checkSorted = (values: string[], direction: 'asc' | 'desc'): void => {
    const sign = direction === 'asc' ? 1 : -1;
    for (let index = 0; index + 1 < values.length; index += 1) {
      expect(compareText(values[index], values[index + 1]) * sign).toBeLessThanOrEqual(0);
    }
  };
  for (const spec of specs) {
    const sortButton = panel.getByTitle(`按「${spec.header}」排序`);
    const headerCell = panel.locator('th', { hasText: spec.header }).first();
    const initialValues = (await columnTexts(panel, spec.column)).map(spec.domToValue);

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'ascending');
    const ascValues = (await columnTexts(panel, spec.column)).map(spec.domToValue);
    checkSorted(ascValues, 'asc');
    expect([...ascValues].sort()).toEqual([...initialValues].sort());

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'descending');
    const descValues = (await columnTexts(panel, spec.column)).map(spec.domToValue);
    checkSorted(descValues, 'desc');
    expect([...descValues].sort()).toEqual([...initialValues].sort());

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'none');
    expect((await columnTexts(panel, spec.column)).map(spec.domToValue)).toEqual(initialValues);
  }

  /* 搜索 + 排序组合：过滤后仍按名称升序，清空搜索保持排序 */
  await panel.getByTitle('按「名称」排序').click();
  await expect(panel.locator('th', { hasText: '名称' }).first()).toHaveAttribute('aria-sort', 'ascending');
  await search.fill('E2E按钮参数-排序');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(seedRow).toBeVisible();
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(total);
  checkSorted(await columnTexts(panel, 0), 'asc');
  expect(entries.length).toBe(total);
});

/* ==== 主机模板 ==== */

test('主机模板：新建弹框校验、方案草稿加入/编辑/删除、取消与 Esc 与保存', async ({ page, request }) => {
  await gotoPanel(page, '/host-templates', '#panel-host-templates');
  const panel = page.locator('#panel-host-templates');
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  const stdRow = panel.locator('tbody tr', { hasText: '标准联调' });
  await expect(stdRow).toBeVisible();
  await expect(stdRow).toContainText('内置');
  await expect(stdRow.getByRole('button', { name: '套用新建', exact: true })).toBeVisible();
  await expect(stdRow.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);

  const listTemplates = async (): Promise<Array<{ id: string; name: string; note: string }>> => (
    (await (await request.get('/api/v2/host-templates')).json() as { templates: Array<{ id: string; name: string; note: string }> }).templates
  );

  /* 取消与 Esc：关闭后不落库，列表不变 */
  await panel.getByRole('button', { name: /新建模板/ }).click();
  let dialog = page.getByRole('dialog', { name: '新建主机模板' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('模板名').fill('E2E按钮主机-放弃');
  await dialog.getByRole('button', { name: /新增 Trace 方案/ }).click();
  let draft = dialog.locator('section.template-card');
  await expect(draft.locator('h3')).toHaveText('新增 Trace 方案');
  await expect(dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true })).toBeDisabled();
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  await expect(draft).toHaveCount(0);
  await expect(dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true })).toBeEnabled();
  await dialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await listTemplates()).some((item) => item.name === 'E2E按钮主机-放弃')).toBe(false);

  await panel.getByRole('button', { name: /新建模板/ }).click();
  dialog = page.getByRole('dialog', { name: '新建主机模板' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('模板名').fill('E2E按钮主机-放弃2');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await listTemplates()).some((item) => item.name === 'E2E按钮主机-放弃2')).toBe(false);

  /* 正式新建：空方案禁用保存并提示 */
  await panel.getByRole('button', { name: /新建模板/ }).click();
  dialog = page.getByRole('dialog', { name: '新建主机模板' });
  await expect(dialog).toBeVisible();
  const saveButton = dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true });
  await expect(saveButton).toBeDisabled();
  await expect(dialog.locator('p.problems')).toContainText('至少添加一份 Trace 方案或采集方案才能保存模板。');
  await dialog.getByLabel('模板名').fill('E2E按钮主机-新建');
  await dialog.getByLabel('说明').fill('E2E按钮主机说明');
  await expect(saveButton).toBeDisabled();

  const traceSection = dialog.locator('section.panel-section').filter({ hasText: 'Trace 方案（S2F23 → S6F1）' });
  const collectSection = dialog.locator('section.panel-section').filter({ hasText: '采集方案（S1F3 轮询）' });

  /* 新增 Trace 草稿：先触发三项校验，再修正加入；草稿打开时禁止保存 */
  await dialog.getByRole('button', { name: /新增 Trace 方案/ }).click();
  draft = dialog.locator('section.template-card');
  await expect(draft.locator('h3')).toHaveText('新增 Trace 方案');
  await expect(saveButton).toBeDisabled();
  await draft.getByLabel('TRID').fill('0');
  await draft.getByLabel('采样周期 ms').fill('500');
  await draft.getByLabel('采集变量（逗号/空格分隔）').fill('');
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  const problems = dialog.locator('ul.problems');
  await expect(problems).toContainText('TRID 需为正整数');
  await expect(problems).toContainText('采样周期需 ≥ 1000ms（DSPER 按整秒下发）');
  await expect(problems).toContainText('至少填一个 SVID');
  await expect(draft).toBeVisible();
  await fillCommit(draft.getByLabel('方案名称（留空自动生成）'), 'E2E-Trace');
  await draft.getByLabel('TRID').fill('3');
  await draft.getByLabel('采样周期 ms').fill('2000');
  await draft.getByLabel('总样本数').fill('50');
  await draft.getByLabel('每条样本数').fill('2');
  await draft.getByLabel('采集变量（逗号/空格分隔）').fill('1001 1003');
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  await expect(draft).toHaveCount(0);
  const traceRow = traceSection.locator('tbody tr', { hasText: 'E2E-Trace' });
  await expect(traceRow).toBeVisible();
  await expect(traceRow).toContainText('3');
  await expect(traceRow).toContainText('2000ms');
  await expect(traceRow).toContainText('50');
  await expect(traceRow).toContainText('1001 1003');
  await expect(saveButton).toBeEnabled();

  /* 新增采集草稿：校验失败；取消草稿不写入 */
  await dialog.getByRole('button', { name: /新增采集方案/ }).click();
  draft = dialog.locator('section.template-card');
  await expect(draft.locator('h3')).toHaveText('新增 采集方案');
  await draft.getByLabel('启动 CEID').fill('0');
  await draft.getByLabel('周期 ms').fill('50');
  await draft.getByLabel('采集变量（逗号/空格分隔）').fill('');
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  await expect(problems).toContainText('启动 CEID 需为正整数');
  await expect(problems).toContainText('采集周期需 ≥ 100ms');
  await expect(problems).toContainText('至少填一个 SVID');
  await draft.locator('.editor-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(draft).toHaveCount(0);
  await expect(collectSection.locator('.hint')).toContainText('还没有采集方案');
  await expect(saveButton).toBeEnabled();

  /* 重新新增合法采集方案 */
  await dialog.getByRole('button', { name: /新增采集方案/ }).click();
  draft = dialog.locator('section.template-card');
  await fillCommit(draft.getByLabel('方案名称（留空自动生成）'), 'E2E-Collect');
  await draft.getByLabel('启动 CEID').fill('2001');
  await draft.getByLabel('停止 CEID').fill('2002');
  await draft.getByLabel('周期 ms').fill('500');
  await draft.getByLabel('采集变量（逗号/空格分隔）').fill('1001,1003');
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  await expect(draft).toHaveCount(0);
  const collectRow = collectSection.locator('tbody tr', { hasText: 'E2E-Collect' });
  await expect(collectRow).toBeVisible();
  await expect(collectRow).toContainText('2001 / 2002');
  await expect(collectRow).toContainText('500ms');

  /* 模板内方案行编辑与删除 */
  await traceRow.getByRole('button', { name: '编辑', exact: true }).click();
  draft = dialog.locator('section.template-card');
  await expect(draft.locator('h3')).toHaveText('编辑 Trace 方案');
  await expect(draft.getByLabel('方案名称（留空自动生成）')).toHaveValue('E2E-Trace');
  await fillCommit(draft.getByLabel('方案名称（留空自动生成）'), 'E2E-Trace-改');
  await draft.getByLabel('总样本数').fill('80');
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  await expect(draft).toHaveCount(0);
  const traceEdited = traceSection.locator('tbody tr', { hasText: 'E2E-Trace-改' });
  await expect(traceEdited).toBeVisible();
  await expect(traceEdited).toContainText('80');
  await expect(traceSection.locator('tbody tr')).toHaveCount(1);

  await collectRow.getByRole('button', { name: '编辑', exact: true }).click();
  draft = dialog.locator('section.template-card');
  await expect(draft.locator('h3')).toHaveText('编辑 采集方案');
  await draft.getByLabel('周期 ms').fill('700');
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  await expect(draft).toHaveCount(0);
  await expect(collectSection.locator('tbody tr', { hasText: 'E2E-Collect' })).toContainText('700ms');

  await collectSection.locator('tbody tr', { hasText: 'E2E-Collect' }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(collectSection.locator('tbody tr')).toHaveCount(0);
  await expect(collectSection.locator('.hint')).toContainText('还没有采集方案');
  await expect(saveButton).toBeEnabled();

  /* 重新补一份采集方案后保存模板 */
  await dialog.getByRole('button', { name: /新增采集方案/ }).click();
  draft = dialog.locator('section.template-card');
  await fillCommit(draft.getByLabel('方案名称（留空自动生成）'), 'E2E-Collect2');
  await draft.getByLabel('周期 ms').fill('800');
  await draft.getByLabel('采集变量（逗号/空格分隔）').fill('1001 1003');
  await draft.getByRole('button', { name: '加入模板', exact: true }).click();
  await expect(draft).toHaveCount(0);
  await expect(collectSection.locator('tbody tr', { hasText: 'E2E-Collect2' })).toContainText('800ms');

  await saveButton.click();
  await expect(page.locator('.toast-success', { hasText: '已保存主机模板' })).toContainText('Trace 1 份 · 采集 1 份');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const newRow = panel.locator('tbody tr', { hasText: 'E2E按钮主机-新建' });
  await expect(newRow).toBeVisible();
  await expect(newRow).toContainText('E2E-Trace-改');
  await expect(newRow).toContainText('E2E-Collect2');
  await expect(newRow).toContainText('E2E按钮主机说明');
  await expect(newRow.getByRole('button', { name: '套用新建', exact: true })).toBeVisible();
  await expect(newRow.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  await expect(newRow.getByRole('button', { name: '删除', exact: true })).toBeVisible();
  await expect(panel.locator('tbody tr')).toHaveCount(3);

  const saved = (await listTemplates()).find((item) => item.name === 'E2E按钮主机-新建');
  expect(saved, '保存后后端应出现新主机模板').toBeTruthy();
  const bundle = JSON.parse(saved?.note ?? '{}') as {
    v: number;
    description: string;
    tracePlans: Array<{ name: string; trid: number; dsper: number; totsmp: number; repgsz: number; svids: string }>;
    collectPlans: Array<{ name: string; startCeid: string; stopCeid: string; intervalMs: string; svids: string }>;
  };
  expect(bundle.v).toBe(1);
  expect(bundle.description).toBe('E2E按钮主机说明');
  expect(bundle.tracePlans).toHaveLength(1);
  expect(bundle.tracePlans[0]).toMatchObject({
    name: 'E2E-Trace-改', trid: 3, dsper: 2000, totsmp: 80, repgsz: 2, svids: '1001 1003',
  });
  expect(bundle.collectPlans).toHaveLength(1);
  expect(bundle.collectPlans[0]).toMatchObject({
    name: 'E2E-Collect2', startCeid: '2001', stopCeid: '2002', intervalMs: '800', svids: '1001 1003',
  });
});

test('主机模板：内置编辑另存、取消不污染内置、自定义编辑与删除确认', async ({ page, request }) => {
  await gotoPanel(page, '/host-templates', '#panel-host-templates');
  const panel = page.locator('#panel-host-templates');
  const stdRow = panel.locator('tbody tr', { hasText: '标准联调' });
  await expect(stdRow).toBeVisible();

  /* 内置模板编辑：名称带副本、按钮为另存为模板；取消不污染内置 */
  await stdRow.getByRole('button', { name: '编辑', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '编辑模板 · 标准联调' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('模板名')).toHaveValue('标准联调 副本');
  const saveAsButton = dialog.locator('.modal-foot').getByRole('button', { name: '另存为模板', exact: true });
  await expect(saveAsButton).toBeEnabled();
  const stdTraceSection = dialog.locator('section.panel-section').filter({ hasText: 'Trace 方案（S2F23 → S6F1）' });
  await expect(stdTraceSection.locator('tbody tr', { hasText: '标准 Trace 1s' })).toBeVisible();
  await stdTraceSection.locator('tbody tr').getByRole('button', { name: '删除', exact: true }).click();
  await expect(stdTraceSection.locator('tbody tr')).toHaveCount(0);
  await dialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await stdRow.getByRole('button', { name: '编辑', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '编辑模板 · 标准联调' });
  await expect(stdTraceSection.locator('tbody tr', { hasText: '标准 Trace 1s' })).toBeVisible();

  /* 另存为自定义模板 */
  await dialog.getByLabel('模板名').fill('E2E按钮主机-内置副本');
  await dialog.locator('.modal-foot').getByRole('button', { name: '另存为模板', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: '已保存主机模板' })).toContainText('Trace 1 份 · 采集 1 份');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const copiedRow = panel.locator('tbody tr', { hasText: 'E2E按钮主机-内置副本' });
  await expect(copiedRow).toBeVisible();
  await expect(copiedRow.getByRole('button', { name: '删除', exact: true })).toBeVisible();
  await expect(stdRow).toContainText('内置');
  await expect(panel.locator('tbody tr')).toHaveCount(3);

  const rowsAfterCopy = (await (await request.get('/api/v2/host-templates')).json() as {
    templates: Array<{ id: string; name: string; note: string }>;
  }).templates;
  const copied = rowsAfterCopy.find((item) => item.name === 'E2E按钮主机-内置副本');
  expect(copied, '另存后后端应出现自定义模板').toBeTruthy();
  const copiedId = copied?.id ?? '';
  const copiedPlans = JSON.parse(copied?.note ?? '{}') as { tracePlans: Array<{ name: string }>; collectPlans: Array<{ name: string }> };
  expect(copiedPlans.tracePlans[0]?.name).toBe('标准 Trace 1s');
  expect(copiedPlans.collectPlans[0]?.name).toBe('标准 S1F3 采集');

  /* 自定义行编辑：改名保存后同一 id 更新，不新增重复行 */
  await copiedRow.getByRole('button', { name: '编辑', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '编辑模板 · E2E按钮主机-内置副本' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('模板名')).toHaveValue('E2E按钮主机-内置副本');
  await expect(dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true })).toBeEnabled();
  await dialog.getByLabel('模板名').fill('E2E按钮主机-已编辑');
  await dialog.locator('.modal-foot').getByRole('button', { name: '保存模板', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: '已保存主机模板' }).last()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const editedRow = panel.locator('tbody tr', { hasText: 'E2E按钮主机-已编辑' });
  await expect(editedRow).toBeVisible();
  await expect(panel.locator('tbody tr', { hasText: 'E2E按钮主机-内置副本' })).toHaveCount(0);
  await expect(panel.locator('tbody tr')).toHaveCount(3);
  const rowsAfterEdit = (await (await request.get('/api/v2/host-templates')).json() as {
    templates: Array<{ id: string; name: string }>;
  }).templates;
  expect(rowsAfterEdit.filter((item) => item.name === 'E2E按钮主机-已编辑')).toHaveLength(1);
  expect(rowsAfterEdit.find((item) => item.name === 'E2E按钮主机-已编辑')?.id).toBe(copiedId);

  /* 删除确认：取消保留，确认后删除 */
  await editedRow.getByRole('button', { name: '删除', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '删除模板' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('确定删除模板');
  await expect(confirm).toContainText('已套用过的主机方案不受影响');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(editedRow).toBeVisible();

  await editedRow.getByRole('button', { name: '删除', exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.locator('.modal-foot').getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: '已删除模板' })).toBeVisible();
  await expect(editedRow).toHaveCount(0);
  await expect.poll(async () => {
    const rows = (await (await request.get('/api/v2/host-templates')).json() as { templates: Array<{ id: string }> }).templates;
    return rows.some((item) => item.id === copiedId);
  }).toBe(false);
  await expect(stdRow).toBeVisible();
  await expect(panel.locator('tbody tr')).toHaveCount(2);
});

test('主机模板：搜索排序、套用新建主机（校验/立即连接/取消/创建与方案复制）', async ({ page, request }) => {
  const bundle = {
    v: 1,
    description: 'E2E-自定义说明',
    tracePlans: [
      { id: 'e2e-t1', name: 'E2E-排序 Trace 1', trid: 1, dsper: 1000, totsmp: 10, repgsz: 1, svids: '1001', createdAt: 1 },
      { id: 'e2e-t2', name: 'E2E-排序 Trace 2', trid: 2, dsper: 2000, totsmp: 20, repgsz: 1, svids: '1003', createdAt: 2 },
    ],
    collectPlans: [],
  };
  const seeded = await request.post('/api/v2/host-templates', {
    data: { name: 'E2E按钮主机-排序', host: '-', port: 5000, deviceId: 0, note: JSON.stringify(bundle) },
  });
  expect(seeded.ok()).toBeTruthy();

  await gotoPanel(page, '/host-templates', '#panel-host-templates');
  const panel = page.locator('#panel-host-templates');
  const customRow = panel.locator('tbody tr', { hasText: 'E2E按钮主机-排序' });
  await expect(customRow).toBeVisible();
  await expect(customRow).toContainText('2 份 · E2E-排序 Trace 1、E2E-排序 Trace 2');
  await expect(customRow).toContainText('—');
  await expect(customRow).toContainText('E2E-自定义说明');
  await expect(panel.locator('tbody tr')).toHaveCount(3);

  /* 搜索：名称 / 说明命中，无匹配为空态 */
  const search = panel.getByLabel('搜索模板名 / 方案 / 说明');
  await search.fill('E2E按钮主机-排序');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('.table-count')).toHaveText('1 / 3 条');
  await search.fill('E2E-自定义说明');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  /* 方案名也参与搜索：只写 Trace 方案名也能命中这份模板 */
  await search.fill('E2E-排序 Trace 1');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr')).toContainText('E2E按钮主机-排序');
  await search.fill('标准联调');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr')).toContainText('内置');
  await search.fill('不存在xyz');
  await expect(panel.locator('.empty-state')).toContainText('没有匹配「不存在xyz」的行');
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(3);

  /* 排序表头：模板名 / Trace 方案数 / 采集方案数 / 说明 */
  const specs: ReadonlyArray<{
    header: string;
    column: number;
    domToValue: (text: string) => string;
  }> = [
    { header: '模板名', column: 0, domToValue: (text) => text },
    {
      header: 'Trace 方案',
      column: 1,
      domToValue: (text) => (text === '—' ? '0' : text.match(/^(\d+)/)?.[1] ?? '0'),
    },
    {
      header: '采集方案',
      column: 2,
      domToValue: (text) => (text === '—' ? '0' : text.match(/^(\d+)/)?.[1] ?? '0'),
    },
    { header: '说明', column: 3, domToValue: (text) => text },
  ];
  const checkSorted = (values: string[], direction: 'asc' | 'desc'): void => {
    const sign = direction === 'asc' ? 1 : -1;
    for (let index = 0; index + 1 < values.length; index += 1) {
      expect(compareText(values[index], values[index + 1]) * sign).toBeLessThanOrEqual(0);
    }
  };
  for (const spec of specs) {
    const sortButton = panel.getByTitle(`按「${spec.header}」排序`);
    const headerCell = panel.locator('th', { hasText: spec.header }).first();
    const initialValues = (await columnTexts(panel, spec.column)).map(spec.domToValue);

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'ascending');
    const ascValues = (await columnTexts(panel, spec.column)).map(spec.domToValue);
    checkSorted(ascValues, 'asc');
    expect([...ascValues].sort()).toEqual([...initialValues].sort());

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'descending');
    const descValues = (await columnTexts(panel, spec.column)).map(spec.domToValue);
    checkSorted(descValues, 'desc');
    expect([...descValues].sort()).toEqual([...initialValues].sort());

    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'none');
    expect((await columnTexts(panel, spec.column)).map(spec.domToValue)).toEqual(initialValues);
  }

  /* 搜索 + 排序：过滤后仍按名称升序 */
  await panel.getByTitle('按「模板名」排序').click();
  await expect(panel.locator('th', { hasText: '模板名' }).first()).toHaveAttribute('aria-sort', 'ascending');
  await search.fill('高频采样');
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(3);
  checkSorted(await columnTexts(panel, 0), 'asc');

  const listHosts = async (): Promise<Array<{
    id: string; name: string; target: string; port: number; deviceId: number; open: boolean; phase: string;
  }>> => (
    (await (await request.get('/api/v2/hosts')).json() as {
      hosts: Array<{ id: string; name: string; target: string; port: number; deviceId: number; open: boolean; phase: string }>;
    }).hosts
  );

  /* 套用新建：默认值、目标字段校验、立即连接开关、取消不建主机 */
  const stdRow = panel.locator('tbody tr', { hasText: '标准联调' });
  await stdRow.getByRole('button', { name: '套用新建', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '按模板「标准联调」新建主机' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('将复制 1 份 Trace 方案、1 份采集方案到这台主机');
  await expect(dialog.getByLabel('名称')).toHaveValue('标准联调');
  await expect(dialog.getByLabel('目标地址')).toHaveValue('127.0.0.1');
  await expect(dialog.getByLabel('端口')).toHaveValue('5000');
  await expect(dialog.getByLabel('Device ID')).toHaveValue('0');
  const connectCheckbox = dialog.getByLabel('立即连接');
  await expect(connectCheckbox).toBeChecked();
  const createButton = dialog.locator('.modal-foot').getByRole('button', { name: '创建主机', exact: true });
  await expect(createButton).toBeEnabled();

  await dialog.getByLabel('目标地址').fill('');
  await expect(createButton).toBeDisabled();
  await dialog.getByLabel('目标地址').fill('127.0.0.1');
  await dialog.getByLabel('端口').fill('0');
  await expect(createButton).toBeDisabled();
  await dialog.getByLabel('端口').fill('70000');
  await expect(createButton).toBeDisabled();
  await dialog.getByLabel('端口').fill('6123');
  await dialog.getByLabel('Device ID').fill('7');
  await dialog.getByLabel('名称').fill('E2E按钮主机-套用');
  await expect(createButton).toBeEnabled();
  await connectCheckbox.uncheck();
  await expect(connectCheckbox).not.toBeChecked();
  await connectCheckbox.check();
  await expect(connectCheckbox).toBeChecked();
  await connectCheckbox.uncheck();
  await expect(connectCheckbox).not.toBeChecked();

  await dialog.locator('.modal-foot').getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await listHosts()).some((host) => host.name === 'E2E按钮主机-套用')).toBe(false);

  /* 再次套用新建：不勾立即连接，创建后复制两份方案且主机保持未打开 */
  await stdRow.getByRole('button', { name: '套用新建', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '按模板「标准联调」新建主机' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('名称').fill('E2E按钮主机-套用');
  await dialog.getByLabel('端口').fill('6123');
  await dialog.getByLabel('Device ID').fill('7');
  await dialog.getByLabel('立即连接').uncheck();
  await expect(dialog.getByLabel('立即连接')).not.toBeChecked();
  await dialog.locator('.modal-foot').getByRole('button', { name: '创建主机', exact: true }).click();
  await expect(page.locator('.toast-success', { hasText: '已按模板「标准联调」新建主机' })).toContainText('复制了 2 份方案');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const created = (await listHosts()).find((host) => host.name === 'E2E按钮主机-套用');
  expect(created, '套用新建后主机清单应出现新主机').toBeTruthy();
  expect(created?.port).toBe(6123);
  expect(created?.deviceId).toBe(7);
  expect(created?.target).toBe('127.0.0.1:6123');
  expect(created?.open).toBe(false);
  expect(created?.phase).toBe('DISCONNECTED');

  const hostId = created?.id ?? '';
  const tracePlans = await (await request.get(`/api/v2/hosts/${encodeURIComponent(hostId)}/plans?kind=trace`)).json() as Array<{
    id: string; name: string; trid: number; dsper: number; totsmp: number; repgsz: number; svids: string;
  }>;
  expect(tracePlans).toHaveLength(1);
  expect(tracePlans[0].name).toBe('标准 Trace 1s');
  expect(tracePlans[0].trid).toBe(1);
  expect(tracePlans[0].dsper).toBe(1000);
  expect(tracePlans[0].id).not.toBe('builtin-standard-trace');
  const collectPlans = await (await request.get(`/api/v2/hosts/${encodeURIComponent(hostId)}/plans?kind=collect`)).json() as Array<{
    id: string; name: string; startCeid: string; stopCeid: string; intervalMs: string; svids: string;
  }>;
  expect(collectPlans).toHaveLength(1);
  expect(collectPlans[0].name).toBe('标准 S1F3 采集');
  expect(collectPlans[0].startCeid).toBe('2001');
  expect(collectPlans[0].stopCeid).toBe('2002');
  expect(collectPlans[0].id).not.toBe('builtin-standard-collect');
});

/* ==== 审计 ==== */

test('审计：动作/操作者精确过滤、清除过滤、空结果禁用载入更早、搜索与过滤加载入更早', async ({ page, request }) => {
  const auditConfig = `${uniqueId('audit-filter')}.json`;
  expect((await request.post('/api/v1/configs', { data: { name: auditConfig, template: 'bare' } })).ok()).toBeTruthy();
  expect((await request.delete(`/api/v1/configs/${encodeURIComponent(auditConfig)}`)).ok()).toBeTruthy();

  await gotoPanel(page, '/system/audit', '#panel-audit');
  const panel = page.locator('#panel-audit');
  const seededRows = panel.locator('tbody tr', { hasText: auditConfig });
  await expect(seededRows).toHaveCount(2);

  const actionInput = panel.getByLabel('按动作过滤');
  const actorInput = panel.getByLabel('按操作者过滤');
  const filterButton = panel.getByRole('button', { name: '过滤', exact: true });
  const clearButton = panel.getByRole('button', { name: '清除过滤', exact: true });
  const loadOlder = panel.getByRole('button', { name: '载入更早', exact: true });
  await expect(actionInput).toHaveValue('');
  await expect(actorInput).toHaveValue('');
  await expect(clearButton).toBeDisabled();
  await expect(loadOlder).toBeEnabled();
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：无');

  /* 动作精确匹配：config-create 只留下创建那一条 */
  await actionInput.fill('config-create');
  await filterButton.click();
  await expect(seededRows).toHaveCount(1);
  await expect(seededRows.first().locator('td').nth(3)).toHaveText('config-create');
  expect((await columnTexts(panel, 3)).every((text) => text === 'config-create')).toBe(true);
  await expect(clearButton).toBeEnabled();
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：config-create · *');

  /* 清除过滤：清空输入、恢复行数、按钮回到禁用 */
  await clearButton.click();
  await expect(actionInput).toHaveValue('');
  await expect(actorInput).toHaveValue('');
  await expect(clearButton).toBeDisabled();
  await expect(seededRows).toHaveCount(2);
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：无');

  /* 操作者精确匹配 + 回车应用 */
  await actorInput.fill('local');
  await actorInput.press('Enter');
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：* · local');
  await expect(seededRows).toHaveCount(2);
  expect((await columnTexts(panel, 1)).every((text) => text === 'local')).toBe(true);
  await expect(clearButton).toBeEnabled();
  await clearButton.click();
  await expect(clearButton).toBeDisabled();
  await expect(seededRows).toHaveCount(2);

  /* 精确匹配不到：空态文案、当前视图 0、载入更早禁用 */
  await actionInput.fill('config');
  await filterButton.click();
  await expect(panel.locator('.empty-state')).toContainText('当前过滤条件下没有审计记录');
  await expect(panel.locator('tbody tr')).toHaveCount(0);
  await expect(loadOlder).toBeDisabled();
  await expect(panel.locator('.panel-footnote')).toContainText('当前视图：0');
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：config · *');
  await clearButton.click();
  await expect(seededRows).toHaveCount(2);
  await expect(loadOlder).toBeEnabled();

  await actorInput.fill('no-such-actor');
  await filterButton.click();
  await expect(panel.locator('.empty-state')).toContainText('当前过滤条件下没有审计记录');
  await expect(loadOlder).toBeDisabled();
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：* · no-such-actor');
  await clearButton.click();
  await expect(seededRows).toHaveCount(2);

  /* 表格本地搜索：包含式匹配，与精确过滤互补 */
  const search = panel.getByLabel('搜索操作者 / 动作 / 目标');
  await search.fill(auditConfig);
  await expect(seededRows).toHaveCount(2);
  await expect(panel.locator('.table-count')).toHaveText(/^2 \/ \d+ 条$/);
  await search.fill('config-delete');
  await expect(seededRows).toHaveCount(1);
  await expect(seededRows.first().locator('td').nth(3)).toHaveText('config-delete');
  await search.fill('');
  await expect(seededRows).toHaveCount(2);

  /* 过滤 + 载入更早：请求同时带 action 与 before，回到结果仍遵守过滤 */
  await actionInput.fill('config-create');
  await filterButton.click();
  await expect(seededRows).toHaveCount(1);
  const olderRequest = page.waitForRequest((req) => {
    if (!req.url().includes('/api/v1/audit')) {
      return false;
    }
    const url = new URL(req.url());
    return url.searchParams.get('action') === 'config-create' && url.searchParams.has('before');
  });
  await loadOlder.click();
  const olderUrl = new URL((await olderRequest).url());
  expect(olderUrl.searchParams.get('action')).toBe('config-create');
  expect(olderUrl.searchParams.get('before')).toMatch(/^\d+$/);
  await expect.poll(async () => {
    const actions = await columnTexts(panel, 3);
    return actions.length > 0 && actions.every((text) => text === 'config-create');
  }).toBe(true);
  expect(await seededRows.count()).toBeGreaterThanOrEqual(1);
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：config-create · *');
  await clearButton.click();
  await expect(seededRows).toHaveCount(2);
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：无');
});

test('审计：导入 CSV 异常/正常、过滤态导入、导入视图过滤与退出', async ({ page, request }) => {
  const auditConfig = `${uniqueId('audit-import')}.json`;
  expect((await request.post('/api/v1/configs', { data: { name: auditConfig, template: 'bare' } })).ok()).toBeTruthy();
  expect((await request.delete(`/api/v1/configs/${encodeURIComponent(auditConfig)}`)).ok()).toBeTruthy();

  await gotoPanel(page, '/system/audit', '#panel-audit');
  const panel = page.locator('#panel-audit');
  await expect(panel.locator('tbody tr', { hasText: auditConfig })).toHaveCount(2);

  const actionInput = panel.getByLabel('按动作过滤');
  const actorInput = panel.getByLabel('按操作者过滤');
  const filterButton = panel.getByRole('button', { name: '过滤', exact: true });
  const clearButton = panel.getByRole('button', { name: '清除过滤', exact: true });
  const importButton = panel.getByRole('button', { name: '导入 CSV', exact: true });
  const importBanner = panel.locator('p.hint', { hasText: '当前是导入视图' });
  const exitImport = panel.getByRole('button', { name: '退出导入视图', exact: true });

  const importCsv = async (name: string, content: string): Promise<void> => {
    const chooserPromise = page.waitForEvent('filechooser');
    await importButton.click();
    const chooser = await chooserPromise;
    await chooser.setFiles(uploadPayload(name, 'text/csv', content));
  };

  /* 非法 CSV：表内错误提示 + 错误 toast，不进入导入视图 */
  await importCsv('bad.csv', '坏文件');
  await expect(panel.getByRole('alert')).toContainText('导入失败：CSV 没有数据行');
  await expect(page.locator('.toast-error', { hasText: '导入失败' })).toContainText('CSV 没有数据行');
  await expect(importBanner).toHaveCount(0);
  await expect(exitImport).toHaveCount(0);

  /* 先应用服务端过滤，再导入：导入视图在本地按同样精确规则匹配，无命中显示空态 */
  await actionInput.fill('config-create');
  await filterButton.click();
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：config-create · *');

  const csv = [
    '时间,操作者,角色,动作,目标,细节',
    '2026-01-03T03:00:00.000Z,alpha,admin,btn-import-b,target-2,zeta-detail',
    '2026-01-02T03:00:00.000Z,beta,operator,btn-import-a,target-3,alpha-detail',
    '2026-01-01T03:00:00.000Z,alpha,admin,btn-import-a,target-1,mid-detail',
    '',
  ].join('\n');
  await importCsv('audit-import.csv', csv);
  await expect(importBanner).toBeVisible();
  await expect(exitImport).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(panel.locator('.empty-state')).toContainText('当前过滤条件下没有审计记录');
  await expect(panel.locator('tbody tr')).toHaveCount(0);
  await expect(panel.locator('.panel-footnote')).toContainText('当前视图：0');
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：config-create · *');

  /* 清掉过滤后导入的 3 条全部出现，且时间倒序展示 */
  await clearButton.click();
  await expect(actionInput).toHaveValue('');
  await expect(actorInput).toHaveValue('');
  await expect(clearButton).toBeDisabled();
  await expect(panel.locator('tbody tr')).toHaveCount(3);
  await expect(panel.locator('.panel-footnote')).toContainText('当前视图：3');
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：无');
  expect(await columnTexts(panel, 3)).toEqual(['btn-import-b', 'btn-import-a', 'btn-import-a']);
  expect(await columnTexts(panel, 1)).toEqual(['alpha', 'beta', 'alpha']);

  /* 导入视图内过滤：动作 + 操作者组合本地精确匹配 */
  await actionInput.fill('btn-import-a');
  await filterButton.click();
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  await expect(panel.locator('.panel-footnote')).toContainText('当前视图：2');
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：btn-import-a · *');
  expect((await columnTexts(panel, 3)).every((text) => text === 'btn-import-a')).toBe(true);
  await actorInput.fill('beta');
  await filterButton.click();
  await expect(panel.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('tbody tr td').nth(1)).toHaveText('beta');
  await expect(panel.locator('tbody tr td').nth(3)).toHaveText('btn-import-a');
  await expect(panel.locator('.panel-footnote')).toContainText('当前视图：1');
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：btn-import-a · beta');
  await actorInput.fill('no-such-actor');
  await filterButton.click();
  await expect(panel.locator('tbody tr')).toHaveCount(0);
  await expect(panel.locator('.empty-state')).toContainText('当前过滤条件下没有审计记录');
  await expect(panel.locator('.panel-footnote')).toContainText('当前视图：0');
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：btn-import-a · no-such-actor');
  await clearButton.click();
  await expect(panel.locator('tbody tr')).toHaveCount(3);
  await expect(panel.locator('.panel-footnote')).toContainText('当前视图：3');

  /* 退出导入视图：提示与按钮消失，回到服务端列表 */
  await exitImport.click();
  await expect(importBanner).toHaveCount(0);
  await expect(exitImport).toHaveCount(0);
  await expect(panel.locator('tbody tr', { hasText: auditConfig })).toHaveCount(2);
  await expect(panel.locator('tbody tr', { hasText: 'btn-import-a' })).toHaveCount(0);
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：无');
});

test('审计：过滤后导出 CSV（下载文件名、表头、行数与提示）', async ({ page, request }) => {
  const auditConfig = `${uniqueId('audit-export')}.json`;
  expect((await request.post('/api/v1/configs', { data: { name: auditConfig, template: 'bare' } })).ok()).toBeTruthy();
  expect((await request.delete(`/api/v1/configs/${encodeURIComponent(auditConfig)}`)).ok()).toBeTruthy();

  await gotoPanel(page, '/system/audit', '#panel-audit');
  const panel = page.locator('#panel-audit');
  const actionInput = panel.getByLabel('按动作过滤');
  const clearButton = panel.getByRole('button', { name: '清除过滤', exact: true });

  /* 回车应用过滤，导出只包含当前过滤结果 */
  await actionInput.fill('config-create');
  await actionInput.press('Enter');
  await expect(panel.locator('tbody tr', { hasText: auditConfig })).toHaveCount(1);
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：config-create · *');
  const visibleRows = await panel.locator('tbody tr').count();
  expect(visibleRows).toBeGreaterThanOrEqual(1);

  const downloadPromise = page.waitForEvent('download');
  await panel.getByRole('button', { name: '导出 CSV', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('audit.csv');
  await expect(page.locator('.toast-success', { hasText: '已导出' })).toContainText('已开始下载「audit.csv」');
  const content = await readDownload(download);
  const lines = content.split(/\r?\n/).filter((line) => line.trim() !== '');
  expect(lines[0]).toContain('时间,操作者,角色,动作,目标,细节');
  expect(lines).toHaveLength(visibleRows + 1);
  expect(lines.slice(1).every((line) => line.includes('config-create'))).toBe(true);
  expect(content).toContain(auditConfig);

  await clearButton.click();
  await expect(actionInput).toHaveValue('');
  await expect(panel.locator('tbody tr', { hasText: auditConfig })).toHaveCount(2);
  await expect(panel.locator('.panel-footnote')).toContainText('过滤：无');
});

test('审计：导入视图下按六个表头排序、搜索加排序组合与退出导入视图', async ({ page }) => {
  await gotoPanel(page, '/system/audit', '#panel-audit');
  const panel = page.locator('#panel-audit');
  const search = panel.getByLabel('搜索操作者 / 动作 / 目标');

  interface AuditSample {
    at: string;
    actor: string;
    role: string;
    action: string;
    target: string;
    detail: string;
  }
  const samples: AuditSample[] = [
    { at: '2026-01-03T03:00:00.000Z', actor: 'alpha', role: 'viewer', action: 'btn-sort-b', target: 'target-2', detail: 'zeta-detail' },
    { at: '2026-01-02T03:00:00.000Z', actor: 'charlie', role: 'operator', action: 'btn-sort-a', target: 'target-3', detail: 'alpha-detail' },
    { at: '2026-01-01T03:00:00.000Z', actor: 'bravo', role: 'admin', action: 'btn-sort-c', target: 'target-1', detail: 'mid-detail' },
    { at: '2026-01-04T03:00:00.000Z', actor: 'alpha', role: 'operator', action: 'btn-sort-d', target: 'target-2', detail: 'beta-detail' },
  ];
  const csv = [
    '时间,操作者,角色,动作,目标,细节',
    ...samples.map((row) => [row.at, row.actor, row.role, row.action, row.target, row.detail].join(',')),
    '',
  ].join('\n');

  const chooserPromise = page.waitForEvent('filechooser');
  await panel.getByRole('button', { name: '导入 CSV', exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(uploadPayload('audit-sort.csv', 'text/csv', csv));
  await expect(panel.locator('p.hint', { hasText: '当前是导入视图' })).toBeVisible();
  await expect(panel.locator('tbody tr')).toHaveCount(4);

  const expectedActions = (field: keyof AuditSample | 'at', direction: 'asc' | 'desc'): string[] => {
    const sign = direction === 'asc' ? 1 : -1;
    return stableSort(samples, (left, right) => {
      const base = field === 'at'
        ? Number(new Date(left.at)) - Number(new Date(right.at))
        : compareText(left[field], right[field]);
      return base * sign;
    }).map((row) => row.action);
  };

  /* 默认按时间倒序 */
  expect(await columnTexts(panel, 3)).toEqual(expectedActions('at', 'desc'));
  await expect(panel.locator('th', { hasText: '时间' }).first()).toHaveAttribute('aria-sort', 'descending');

  const columns: ReadonlyArray<{ header: string; field: keyof AuditSample }> = [
    { header: '操作者', field: 'actor' },
    { header: '角色', field: 'role' },
    { header: '动作', field: 'action' },
    { header: '目标', field: 'target' },
    { header: '细节', field: 'detail' },
  ];
  for (const column of columns) {
    const sortButton = panel.getByTitle(`按「${column.header}」排序`);
    const headerCell = panel.locator('th', { hasText: column.header }).first();
    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'ascending');
    expect(await columnTexts(panel, 3)).toEqual(expectedActions(column.field, 'asc'));
    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'descending');
    expect(await columnTexts(panel, 3)).toEqual(expectedActions(column.field, 'desc'));
    await sortButton.click();
    await expect(headerCell).toHaveAttribute('aria-sort', 'none');
    /* 三击回到未排序：恢复导入 CSV 的原始行序 */
    expect(await columnTexts(panel, 3)).toEqual(samples.map((row) => row.action));
  }

  /* 时间表头从无排序开始：升序 -> 降序 -> 无排序 */
  const timeButton = panel.getByTitle('按「时间」排序');
  const timeHeader = panel.locator('th', { hasText: '时间' }).first();
  await timeButton.click();
  await expect(timeHeader).toHaveAttribute('aria-sort', 'ascending');
  expect(await columnTexts(panel, 3)).toEqual(expectedActions('at', 'asc'));
  await timeButton.click();
  await expect(timeHeader).toHaveAttribute('aria-sort', 'descending');
  expect(await columnTexts(panel, 3)).toEqual(expectedActions('at', 'desc'));
  await timeButton.click();
  await expect(timeHeader).toHaveAttribute('aria-sort', 'none');
  expect(await columnTexts(panel, 3)).toEqual(samples.map((row) => row.action));

  /* 搜索 + 排序组合：按目标过滤后仍按动作升序；清空搜索保持排序 */
  await panel.getByTitle('按「动作」排序').click();
  await expect(panel.locator('th', { hasText: '动作' }).first()).toHaveAttribute('aria-sort', 'ascending');
  await search.fill('target-2');
  await expect(panel.locator('tbody tr')).toHaveCount(2);
  expect(await columnTexts(panel, 3)).toEqual(['btn-sort-b', 'btn-sort-d']);
  await search.fill('');
  await expect(panel.locator('tbody tr')).toHaveCount(4);
  expect(await columnTexts(panel, 3)).toEqual(expectedActions('action', 'asc'));

  /* 退出导入视图回到服务端列表 */
  await panel.getByRole('button', { name: '退出导入视图', exact: true }).click();
  await expect(panel.locator('p.hint', { hasText: '当前是导入视图' })).toHaveCount(0);
  await expect(panel.locator('tbody tr', { hasText: 'btn-sort-' })).toHaveCount(0);
});

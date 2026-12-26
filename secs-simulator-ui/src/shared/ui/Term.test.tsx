import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GLOSSARY, Term, withTerms } from './Term';

/**
 * 术语悬浮解释：只包词本身，不误伤更长的词，也不改动没有术语的文字。
 */
describe('withTerms', () => {
  it('没有术语时原样返回字符串', () => {
    expect(withTerms('设备清单')).toBe('设备清单');
  });

  it('把术语包成带解释的 abbr，其余文字原样留着', () => {
    const html = renderToStaticMarkup(<p>{withTerms('SVID 与 CEID 都会出现')}</p>);

    expect(html).toContain(`title="${GLOSSARY.SVID}"`);
    expect(html).toContain(`title="${GLOSSARY.CEID}"`);
    expect(html).toContain('与');
    expect((html.match(/<abbr/g) ?? []).length).toBe(2);
  });

  it('更长的词只包一次（RPTID 里的 RPT 不单独成词）', () => {
    const html = renderToStaticMarkup(<p>{withTerms('RPTID')}</p>);

    expect((html.match(/<abbr/g) ?? []).length).toBe(1);
    expect(html).toContain(`title="${GLOSSARY.RPTID}"`);
  });

  it('Term 可以自己给显示文字', () => {
    const html = renderToStaticMarkup(<Term name="Trace">Trace 采集</Term>);

    expect(html).toContain('Trace 采集');
    expect(html).toContain(`title="${GLOSSARY.Trace}"`);
  });
});

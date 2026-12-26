import type { ReactNode } from 'react';

/**
 * 术语悬浮解释。
 *
 * <p>SECS/GEM 的这几个缩写（SVID / CEID / RPTID / RPT / ECV / Trace）对第一次用的人
 * 就是天书，界面不解释就只能去翻手册。做法很轻：出现这些词的地方包一层
 * {@code <abbr>}，鼠标停上去给一句人话——不占版面、不打断操作。</p>
 *
 * <p>{@link withTerms} 负责把一段文字里的术语自动包上，表格列头与面板说明
 * 直接用它，省得每个页面各写一遍。</p>
 */
export const GLOSSARY = {
  SVID: '状态变量：主机随时可以来读的设备数据，比如腔体温度。',
  CEID: '采集事件：设备发生了一件事（开始、结束、报警），用来触发上报。',
  RPTID: '报告：一次上报里打包的一组数据，事件触发时按报告内容发给主机。',
  RPT: '报告：与 RPTID 同义，一次上报里打包的一组数据。',
  ECV: '设备常量：设备的固定参数，主机可以改写它。',
  Trace: 'Trace：主机让设备按固定间隔自动上报一组数据。',
} as const;

/** 术语名。 */
export type TermName = keyof typeof GLOSSARY;

/** 匹配术语的正则；捕获组让 split 把术语本身留在结果数组里。 */
const TERM_PATTERN = /\b(SVID|CEID|RPTID|RPT|ECV|Trace)\b/;

/** 一个带悬浮解释的术语。 */
export function Term({ name, children }: { name: TermName; children?: ReactNode }): JSX.Element {
  return (
    <abbr className="term" title={GLOSSARY[name]}>
      {children ?? name}
    </abbr>
  );
}

/**
 * 把一段文字里的术语包上悬浮解释；没有术语时原样返回字符串。
 *
 * @param text 原始文字
 * @return 术语已包好的节点
 */
export function withTerms(text: string): ReactNode {
  const parts = text.split(TERM_PATTERN);
  if (parts.length === 1) {
    return text;
  }
  return parts.map((part, index) => (
    index % 2 === 1 ? <Term key={index} name={part as TermName} /> : part
  ));
}

import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';

/**
 * 「这一段/这一块内容还没配置」的统一空态：标题 + 一句结果 + 一个出口。
 *
 * <p>以前这类提示各写各的：有的是一坨灰色 {@code <p className="hint">}，
 * 有的是"按钮在上一行、说明在下一行"，还有的把三件事塞进一句 emptyText。
 * 用户在同一套配置页里要读四种排法才能认出"这里是空的"。</p>
 *
 * <p>这里是 {@link EmptyState} 的语义化包装——只把 props 改名成配置页的说法，
 * 不新增任何样式，保证与表格空态、图表空态长得一样。</p>
 */
export interface MissingSectionProps {
  /** 标题：缺的是什么（如「这份配置还没有 session 段」）。 */
  title: string;
  /** 一句结果：缺了它会怎样 / 补上后能做什么。 */
  detail?: string;
  /** 一个出口（按钮）；不给就只展示说明。 */
  action?: ReactNode;
}

export function MissingSection({ title, detail, action }: MissingSectionProps): JSX.Element {
  return <EmptyState text={title} hint={detail} action={action} />;
}

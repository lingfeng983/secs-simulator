import { useId, type ReactNode } from 'react';

/** 面板外壳：标题、悬浮说明、操作区、内容。 */
export interface PanelProps {
  title: string;
  /** 一句话说清这个面板能干什么；支持换行（\n 会按行展示）。悬浮标题时弹出，不常驻。 */
  description?: ReactNode;
  /** 标题右侧的操作区。 */
  actions?: ReactNode;
  /** 说明下方、标题上方的"指标条"。 */
  stats?: ReactNode;
  children: ReactNode;
  /** 面板 id，便于跳转与测试定位。 */
  id?: string;
  /** 标题前的序号（多段表单里告诉读者"这是第几步"）。 */
  index?: string;
  /** 标题右侧的状态标记（放在动作之前）。 */
  status?: ReactNode;
  /**
   * 不渲染标题行（标题只留在无障碍树里当 aria-label）。
   *
   * <p>详情页的子页用：页签已经说明"这是哪一页"，面板不再重复标题与说明，
   * 内容直接开始。此时 status / actions 不会丢——默认落到内容下方的一条
   * 操作行里，状态在左、按钮右对齐；{@code actionsAt='top'} 时改放到内容
   * 上方（保存/校验这类"先看按钮再干活"的编辑页用）。</p>
   */
  headless?: boolean;
  /**
   * 无标题面板的操作区放在哪：{@code foot}（默认，内容下方）或
   * {@code top}（内容上方，与标题面板的操作区同一个视觉位置）。
   */
  actionsAt?: 'foot' | 'top';
}

/**
 * 面板外壳。
 *
 * <p>标题 / 操作 / 内容三段固定，说明悬浮标题时弹出；间距与分隔线由 CSS 决定；
 * 面板自己不再排版，加一个面板不用重新调样式。</p>
 */
export function Panel({
  title,
  description,
  actions,
  stats,
  children,
  id,
  index,
  status,
  headless = false,
  actionsAt = 'foot',
}: PanelProps): JSX.Element {
  /* 操作区在顶部时先画一行工具条；放底部时才是"脚注式"操作行 */
  const actionsOnTop = headless && actionsAt === 'top' && (status !== undefined || actions !== undefined);
  const footed = headless && !actionsOnTop && (status !== undefined || actions !== undefined);
  /* 说明气泡的 id：气泡是"悬浮才出现"的视觉提示，读屏拿不到它，
     所以把同一段说明挂到标题区（focusable）的 aria-describedby 上。 */
  const tipId = useId();
  return (
    <section
      className={`panel${footed ? ' panel--footed' : ''}`}
      id={id}
      aria-label={headless ? title : undefined}
    >
      {!headless && (
        <div className="panel-head">
          <div
            className="panel-title-wrap"
            tabIndex={description !== undefined ? 0 : undefined}
            aria-describedby={description !== undefined ? tipId : undefined}
          >
            <div className="panel-title-row">
              <h2 className="panel-title">
                {index !== undefined && <span className="panel-index">{index}</span>}
                {title}
              </h2>
              {status}
            </div>
            {description !== undefined && (
              <div className="panel-tip" id={tipId} role="tooltip">{description}</div>
            )}
          </div>
          {actions !== undefined && (
            <div className="panel-actions" role="toolbar" aria-label={`${title} 操作`}>
              {actions}
            </div>
          )}
        </div>
      )}
      {stats !== undefined && <div className="panel-stats">{stats}</div>}
      {actionsOnTop && (
        <div className="panel-toolbar">
          {status !== undefined && <span className="panel-toolbar-status">{status}</span>}
          <span className="spacer" aria-hidden="true" />
          {actions !== undefined && (
            <div className="panel-actions" role="toolbar" aria-label={`${title} 操作`}>
              {actions}
            </div>
          )}
        </div>
      )}
      <div className="panel-body">{children}</div>
      {footed && (
        <div className="panel-foot">
          {status !== undefined && <span className="panel-foot-status">{status}</span>}
          <span className="spacer" aria-hidden="true" />
          {actions !== undefined && (
            <div className="panel-actions" role="toolbar" aria-label={`${title} 操作`}>
              {actions}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** 面板脚注条目：右下角一行的"名称 数值"。 */
export interface FootnoteItem {
  label: string;
  value: ReactNode;
  tone?: 'ok' | 'warn' | 'danger';
}

/**
 * 面板底部的轻量统计。
 *
 * <p>纯计数不再占一排指标卡，视线落在内容上，数字退到角落。</p>
 */
export function PanelFootnote({ items }: { items: readonly FootnoteItem[] }): JSX.Element | null {
  if (items.length === 0) {
    return null;
  }
  return (
    <p className="panel-footnote">
      {items.map((item) => (
        <span key={item.label} className={item.tone === undefined ? undefined : `tone-${item.tone}`}>
          {/* 全角冒号：以前是空格分隔，"过滤 无" 读起来像两个词而不是"过滤：无" */}
          {item.label}：{item.value}
        </span>
      ))}
    </p>
  );
}

import { useState, type ReactNode } from 'react';
import { HintTitle, useFieldIds } from './FieldLabel';
import { Icon } from './Icon';

/**
 * 可折叠区块：标题行点击开合，默认收起（设备段的子区多数时候不用看）。
 *
 * <p>配置表单太长的问题靠它解决：会话/设备/事件/模板四段各自折叠，
 * 打开哪段改哪段。整段说明挂在标题上悬浮展示（hint），不默认占版面。</p>
 */
export function Collapsible({
  title,
  hint,
  defaultOpen = false,
  badge,
  children,
}: {
  title: string;
  /** 区块级说明：悬浮在标题上时展示。 */
  hint?: string;
  defaultOpen?: boolean;
  /** 标题右侧的轻量标注（如数量）。 */
  badge?: string;
  children: ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  /* 标题文字与说明气泡的 id：按钮的名字只念标题，说明作为补充说明念出来 */
  const hintIds = useFieldIds();
  return (
    <div className={`collapsible${open ? ' open' : ''}`}>
      <button
        type="button"
        className="collapsible-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-labelledby={hint === undefined ? undefined : hintIds.labelId}
        aria-describedby={hint === undefined ? undefined : hintIds.helpId}
      >
        <span className="collapsible-mark" aria-hidden="true">
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
        </span>
        <span className="collapsible-title">
          {hint === undefined ? title : (
            <HintTitle text={hint} focusable={false} labelId={hintIds.labelId} helpId={hintIds.helpId}>{title}</HintTitle>
          )}
        </span>
        {badge !== undefined && <span className="collapsible-badge">{badge}</span>}
      </button>
      {/* 收起时只是把内容藏起来，不把它从 DOM 里拿掉：
          以前是 open && <div>…</div>，折叠一次整棵子树被卸载，
          里面没保存的输入就跟着没了（用户填了一半，收起再展开，全空）。
          现在用 hidden 收起：内容还在，状态也还在。 */}
      <div className="collapsible-body" hidden={!open}>{children}</div>
    </div>
  );
}

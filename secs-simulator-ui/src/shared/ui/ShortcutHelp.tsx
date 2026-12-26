import { Overlay } from './Overlay';
import { Icon } from './Icon';

/** 一条快捷键说明。 */
export interface ShortcutHint {
  keys: string;
  description: string;
}

/**
 * 当前页面的情境帮助：这一页能做什么、卡住时下一步点哪里。
 *
 * <p>长手册解决不了"我现在卡在这一页"的问题：翻手册要先把页面描述成手册里的章节。
 * 情境帮助只回答两件事——这一页管什么、卡住了下一步做什么——写在按 ? 打开的
 * 同一张卡片上，跟快捷键放在一起不占版面。</p>
 */
export interface ContextHelp {
  /** 页面名（与页签一致）。 */
  title: string;
  /** 这一页能做的事。 */
  goals: readonly string[];
  /** 常见卡点与下一步。 */
  next: readonly string[];
}

/**
 * 帮助卡片：当前页面的情境帮助 + 快捷键总览。
 *
 * <p>快捷键只有"写在页面上"才有人用；情境帮助同理。
 * 按 ? 打开这张卡片，比让人猜快得多。</p>
 */
export function ShortcutHelp({ open, onClose, hints, contextHelp }: {
  open: boolean;
  onClose: () => void;
  hints: readonly ShortcutHint[];
  contextHelp?: ContextHelp | null;
}): JSX.Element | null {
  if (!open) {
    return null;
  }
  return (
    <Overlay onClose={onClose}>
      <div className="modal shortcut-help" role="dialog" aria-modal="true" aria-label="帮助">
        <div className="modal-head">
          <h2>帮助</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="modal-body">
          {contextHelp !== undefined && contextHelp !== null && (
            <section className="context-help">
              <h3>{contextHelp.title}</h3>
              <p className="context-help-label">这一页能做什么</p>
              <ul>
                {contextHelp.goals.map((goal) => (
                  <li key={goal}>{goal}</li>
                ))}
              </ul>
              {contextHelp.next.length > 0 && (
                <>
                  <p className="context-help-label">卡住了先看这里</p>
                  <ul>
                    {contextHelp.next.map((tip) => (
                      <li key={tip}>{tip}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
          <table className="shortcut-table">
            <tbody>
              {hints.map((hint) => (
                <tr key={hint.keys}>
                  <td className="shortcut-keys">
                    {/* 组合键是"一个键位串"：拆成多个 kbd 会让 1..9 / 0 断成三截 */}
                    <kbd>{hint.keys}</kbd>
                  </td>
                  <td>{hint.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Overlay>
  );
}

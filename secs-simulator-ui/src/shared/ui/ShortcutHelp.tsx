import { Overlay } from './Overlay';
import { Icon } from './Icon';

/** 一条快捷键说明。 */
export interface ShortcutHint {
  keys: string;
  description: string;
}

/**
 * 快捷键总览。
 *
 * <p>快捷键只有"写在页面上"才有人用。
 * 按 ? 打开这张表，比让人猜快得多。</p>
 */
export function ShortcutHelp({ open, onClose, hints }: { open: boolean; onClose: () => void; hints: readonly ShortcutHint[] }): JSX.Element | null {
  if (!open) {
    return null;
  }
  return (
    <Overlay onClose={onClose}>
      <div className="modal shortcut-help" role="dialog" aria-modal="true" aria-label="快捷键">
        <div className="modal-head">
          <h2>快捷键</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="modal-body">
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

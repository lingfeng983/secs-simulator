import { useEffect, useState } from 'react';

/**
 * 失焦/回车才提交的输入框。
 *
 * <p>共同约定：**非法输入不静默回滚**。以前文本框清空、数字框敲进 `abc`，
 * 失焦后值会悄悄跳回原样——用户以为自己改了，实际什么都没发生，也不知道为什么。
 * 现在保留用户敲进去的内容，标红并用 `aria-invalid` + 一行说明讲清楚哪里不对；
 * 一改动就清掉错误态。</p>
 */

interface TextFieldProps {
  value: string;
  allowBlank?: boolean;
  wide?: boolean;
  /** 占位提示；透传给 input。 */
  placeholder?: string;
  /** 悬停提示（透传给 input）。 */
  title?: string;
  onCommit: (next: string) => void;
}

/** 失焦/回车才提交的文本框：避免每敲一个字就重写整份配置。 */
export function TextField({ value, allowBlank = false, wide = false, placeholder, title, onCommit }: TextFieldProps): JSX.Element {
  const [draft, setDraft] = useState(value);
  /* 非空校验失败：保留用户输入并标红，不静默回滚 */
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setDraft(value);
    setInvalid(false);
  }, [value]);

  const commit = () => {
    if (!allowBlank && draft.trim() === '') {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (draft !== value) {
      onCommit(draft);
    }
  };

  return (
    <input
      className={wide ? 'template-input-wide' : undefined}
      placeholder={placeholder}
      title={invalid ? '这一项不能为空' : title}
      value={draft}
      aria-invalid={invalid ? true : undefined}
      onChange={(event) => {
        setDraft(event.target.value);
        if (invalid) {
          setInvalid(false);
        }
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          /* React 的 keyDown 先于 window 上的快捷键监听触发：
             先把输入框里还没失焦提交的草稿写进仓库，随后的 Ctrl+S 保存才拿得到新值 */
          commit();
        }
      }}
    />
  );
}

interface NumberFieldProps {
  value: number | undefined;
  integer?: boolean;
  step?: number;
  list?: string;
  /** 悬停提示（透传给 input）。 */
  title?: string;
  /** 给了就允许清空：清空后调用它（可选项删键），不给则清空恢复原值。 */
  onClear?: () => void;
  onCommit: (next: number) => void;
}

/** 失焦/回车才提交的数字框；非法输入标红保留，避免把 NaN 写进 JSON。 */
export function NumberField({ value, integer = false, step, list, title, onClear, onCommit }: NumberFieldProps): JSX.Element {
  const external = value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(external);
  /* 非法输入（空着、不是数字、该整数却是小数）：保留原文并标红 */
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setDraft(external);
    setInvalid(false);
  }, [external]);

  const commit = () => {
    if (draft.trim() === '' && onClear !== undefined) {
      setInvalid(false);
      if (value !== undefined) {
        onClear();
      }
      return;
    }
    const parsed = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(parsed) || (integer && !Number.isInteger(parsed))) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed !== value) {
      onCommit(parsed);
    }
  };

  return (
    <input
      type="number"
      list={list}
      title={invalid ? (integer ? '这里要填一个整数' : '这里要填一个数字') : title}
      step={step ?? (integer ? 1 : 'any')}
      value={draft}
      aria-invalid={invalid ? true : undefined}
      onChange={(event) => {
        setDraft(event.target.value);
        if (invalid) {
          setInvalid(false);
        }
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          /* React 的 keyDown 先于 window 上的快捷键监听触发：
             先把输入框里还没失焦提交的草稿写进仓库，随后的 Ctrl+S 保存才拿得到新值 */
          commit();
        }
      }}
    />
  );
}

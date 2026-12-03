import { Children, cloneElement, isValidElement, useId, type CSSProperties, type ReactNode } from 'react';

/**
 * 标题文字与说明气泡的 id：一对，缺一不可。
 *
 * <p>标题文字要有自己的 id：外层 {@code <label>} 用 aria-labelledby 指向它，
 * 控件的名字就只有"标题"这几个字；说明气泡的文字不会混进名字里
 * （以前它就跟在标题后面，控件被念成"设备名称名称同时用作配置文件名…"）。</p>
 */
export interface FieldIds {
  /** 标题文字的 id：<label> 用 aria-labelledby 指向它。 */
  labelId: string;
  /** 说明气泡的 id：控件用 aria-describedby 指向它。 */
  helpId: string;
}

/** 生成一组成对的 id（React 18 的 useId 保证同一棵树里唯一）。 */
export function useFieldIds(): FieldIds {
  const labelId = useId();
  const helpId = useId();
  return { labelId, helpId };
}

/**
 * 把标题与说明挂到控件上（aria-labelledby / aria-describedby）。
 *
 * <p>控件直接就是子元素时克隆它；控件包在 span 里（勾选行那种
 * {@code <span><input/>文字</span>}）就往里找一层，挂到真正的 input 上。
 * 控件自己已经有 aria-describedby 时把两个 id 拼起来，不覆盖别人的。</p>
 *
 * <p>名字为什么不能直接用 label 包着的文字：{@code <label>} 里除了标题
 * 还有说明气泡，直接拿整段文字当名字，控件会被念成
 * "设备名称名称同时用作配置文件名与会话 id…"——说明混进了名字里。
 * 所以名字指向标题文字那一个 id，说明另挂 aria-describedby。</p>
 *
 * <p>控件自带 {@code aria-label} 的不动它：那比字段标题更具体
 * （批量弹框里字段标题写「数量」，控件写「批量数量」），
 * 再叠一个 aria-labelledby 反而会把名字改回「数量」。</p>
 */
function withFieldLabels(node: ReactNode, labelId: string, helpId: string): ReactNode {
  if (!isValidElement<{
    children?: ReactNode;
    'aria-describedby'?: string;
    'aria-label'?: string;
    'aria-labelledby'?: string;
  }>(node)) {
    return node;
  }
  const props = node.props;
  if (node.type === 'input' || node.type === 'select' || node.type === 'textarea') {
    const existingDescribed = props['aria-describedby'];
    const existingLabel = props['aria-label'];
    const existingLabelledBy = props['aria-labelledby'];
    const hasOwnName = (existingLabel !== undefined && existingLabel !== '')
      || (existingLabelledBy !== undefined && existingLabelledBy !== '');
    return cloneElement(node, {
      'aria-describedby': existingDescribed === undefined || existingDescribed === ''
        ? helpId
        : `${existingDescribed} ${helpId}`,
      'aria-labelledby': hasOwnName ? existingLabelledBy : labelId,
    });
  }
  const children = props.children;
  if (children === undefined) {
    return node;
  }
  const next = Children.map(children, (child) => withFieldLabels(child, labelId, helpId));
  return cloneElement(node, { children: next });
}

/**
 * 表单字段标题：一行一个配置项时用它做左列标题。
 *
 * <p>描述性的说明默认不展示，悬浮在标题上时以气泡展示
 * （原生 title 作兜底，CSS 气泡即时可见、可换行）。</p>
 *
 * <p>{@code required} 在标题后加一个红色星号：必填项要写在字段上，
 * 而不是等用户点「确定」时弹一条"不能为空"的横幅。</p>
 */
export function FieldLabel({
  text,
  help,
  required = false,
  labelId,
  helpId,
}: {
  text: string;
  help?: string;
  required?: boolean;
  /** 标题文字的 id：不给就自己生成一个。 */
  labelId?: string;
  /** 说明气泡的 id：不给就自己生成一个。 */
  helpId?: string;
}): JSX.Element {
  const auto = useFieldIds();
  const titleId = labelId ?? auto.labelId;
  const tipId = helpId ?? auto.helpId;
  const body = (
    <>
      {text}
      {required && <span className="field-required" aria-hidden="true">*</span>}
    </>
  );
  if (help === undefined || help === '') {
    return <span className="modal-field-label" id={titleId}>{body}</span>;
  }
  return (
    <span className="modal-field-label has-help" title={help} tabIndex={0}>
      <span id={titleId}>{body}</span>
      {/* 说明气泡不再 aria-hidden：它由控件的 aria-describedby 引用，
          读屏会把它当成控件的说明念出来。标了 aria-hidden 的时候，
          整段说明谁都读不到（只有鼠标悬浮才看得到）。 */}
      <span className="field-tip" role="tooltip" id={tipId}>{help}</span>
    </span>
  );
}

/**
 * 「标题 + 控件」一行：无障碍关联一次做对。
 *
 * <p>控件的名字用 aria-labelledby 指向标题文字（名字干净），
 * 说明用 aria-describedby 指向说明气泡（说明读得到）。
 * {@code <label>} 本身不再挂 aria-labelledby：它只是把两者包在一起，
 * 挂上去反而会让按标签文字定位的自动化脚本同时命中标签和控件。</p>
 */
export function FieldRow({
  label,
  help,
  required = false,
  className = 'field modal-field',
  style,
  children,
}: {
  label: string;
  help?: string;
  required?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}): JSX.Element {
  const { labelId, helpId } = useFieldIds();
  return (
    <label className={className} style={style}>
      <FieldLabel text={label} help={help} required={required} labelId={labelId} helpId={helpId} />
      {withFieldLabels(children, labelId, helpId)}
    </label>
  );
}

/**
 * 段落级标题的悬浮说明：包住 Modal 标题、小节 h3 这类整段说明的归属标题。
 *
 * <p>与 FieldLabel 同一套气泡（.field-tip），但说明在标题下方弹出——
 * 这些标题通常顶着弹框头或面板头，向上弹会被裁掉。标题本身已可聚焦
 * （如 Collapsible 的按钮头）时传 focusable={false}，避免套嵌套焦点。</p>
 */
export function HintTitle({
  text,
  children,
  focusable = true,
  labelId,
  helpId,
}: {
  text: string;
  children: ReactNode;
  focusable?: boolean;
  /** 标题文字的 id：外层标题（h2/h3/按钮）用 aria-labelledby 指向它。 */
  labelId?: string;
  /** 说明气泡的 id：外层标题用 aria-describedby 指向它。 */
  helpId?: string;
}): JSX.Element {
  const auto = useFieldIds();
  const titleId = labelId ?? auto.labelId;
  const tipId = helpId ?? auto.helpId;
  return (
    /* 这一层自己是可聚焦的（标题可聚焦时用户能读到说明）：
       所以名字取标题文字、说明取气泡文字——否则读屏会把整段说明
       当成名字念出来（"分段（2 段） 段内时间从 0 重新开始…"）。 */
    <span
      className="hint-title has-help"
      title={text}
      tabIndex={focusable ? 0 : undefined}
      aria-labelledby={titleId}
      aria-describedby={tipId}
    >
      <span id={titleId}>{children}</span>
      <span className="field-tip" role="tooltip" id={tipId}>{text}</span>
    </span>
  );
}

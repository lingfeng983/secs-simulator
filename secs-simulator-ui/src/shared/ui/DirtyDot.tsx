/**
 * 「还有未保存改动」的小圆点。
 *
 * <p>以前侧栏和页签各写一遍 span：一个带 aria-label、另一个漏了 role，
 * 读屏不一定把空 span 当成有意义的元素。这里统一成 {@code role="img"}：
 * 圆点是纯视觉标记，读屏读到的是一句明确的话，而不是一个空的装饰元素。</p>
 */
export function DirtyDot({ className, title }: { className: string; title?: string }): JSX.Element {
  return (
    <span
      className={className}
      role="img"
      aria-label="有未保存的配置改动"
      title={title ?? '还有未保存的配置改动'}
    />
  );
}

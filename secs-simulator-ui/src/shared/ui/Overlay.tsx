import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** 打开中的浮层（先开在前）；Esc/Tab 只由最上层处理，嵌套弹窗按 Esc 不会把外层一起关掉。 */
const openOverlays: object[] = [];

/**
 * 元素是不是"看得见、也就能被 Tab 到"。
 *
 * <p>不能用 {@code offsetParent}：position:fixed 的元素 offsetParent 恒为 null，
 * 弹框底部那条固定的操作条就永远进不了 Tab 循环（用户只能 Tab 到它上面、
 * 按键却落不到它）。</p>
 *
 * <p>用 {@code getClientRects()}：display:none 的元素没有布局盒，天然被排除；
 * 固定定位的元素有盒，照样能进循环。</p>
 *
 * <p>jsdom 不做布局（所有元素的 getClientRects 都是空的、offsetParent 也是 null），
 * 这时只剩"有没有被显式藏起来"可判：没藏就算可见，否则测试环境里浮层里
 * 一个按钮都找不到，焦点圈定与 Tab 循环都成了空转。</p>
 */
function isVisible(element: HTMLElement): boolean {
  if (element.hidden) {
    return false;
  }
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') {
    return false;
  }
  if (document.documentElement.getClientRects().length === 0) {
    /* 无排版信息的环境（jsdom）：按"没藏起来"处理 */
    return true;
  }
  return element.getClientRects().length > 0;
}

/**
 * 浮层底座：遮罩 + 焦点圈定。
 *
 * <p>所有浮层（对话框、命令面板、快捷键表）都套这一层：
 * 打开时把焦点移进来、Tab 只在浮层里循环、关闭时还给原来的元素。
 * 每次手写都会漏掉一条，收在这里就统一了。</p>
 *
 * <p>整层 portal 到 body：调用方经常在带层叠上下文的容器里（例如右侧消息
 * 监控抽屉 z-index 45），浮层挂在那种容器里会连同按钮一起被压住——
 * 无论浮层自己写多大的 z-index 都救不回来。挂到 body 后才和抽屉平级，
 * 由全局的层级阶梯（抽屉 45 &lt; 遮罩 80 &lt; 弹窗 90 &lt; toast 100）决定先后。</p>
 */
export function Overlay({
  onClose,
  children,
  labelledBy,
}: {
  onClose: () => void;
  children: ReactNode;
  labelledBy?: string;
}): JSX.Element {
  const panelRef = useRef<HTMLDivElement | null>(null);
  /* onClose 走 ref：监听器只注册一次（依赖数组是空的），闭包里那份 onClose
     会停在第一次渲染——调用方的状态变了以后，Esc 与点遮罩关掉的还是旧逻辑。 */
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;

    /* 打开就把焦点送进来：键盘用户不该还在页面里摸 */
    const focusables = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter(isVisible);
    const first = focusables()[0];
    if (first !== undefined) {
      first.focus();
    } else {
      panel?.focus();
    }

    const token = {};
    openOverlays.push(token);

    const onKeyDown = (event: KeyboardEvent) => {
      if (openOverlays[openOverlays.length - 1] !== token) {
        return;
      }
      if (event.key === 'Escape') {
        /* 浮层统一在这里响应 Esc：快捷键表、命令面板之外的浮层以前都没接 */
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const current = document.activeElement;
      const index = items.indexOf(current as HTMLElement);
      const next = event.shiftKey ? index - 1 : index + 1;
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      openOverlays.splice(openOverlays.indexOf(token), 1);
      document.removeEventListener('keydown', onKeyDown);
      /* 焦点还给打开它的那个元素：它可能已经被这两秒一次的轮询换掉了。
         元素从文档里消失时 focus() 会静默失败，焦点掉回 <body>，
         键盘用户接着按 Tab 就从页面顶上重新走一遍。 */
      if (previous !== null && previous.isConnected) {
        previous.focus();
        return;
      }
      /* 兜底：原来的元素没了，就把焦点放到 body 上（显式设 tabindex 让它可聚焦），
         至少不会停在一个已被删掉的节点上。 */
      const body = document.body;
      if (body !== null) {
        if (!body.hasAttribute('tabindex')) {
          body.setAttribute('tabindex', '-1');
        }
        body.focus();
      }
    };
  }, []);

  return createPortal(
    <div className="overlay" onMouseDown={() => onCloseRef.current()}>
      <div
        ref={panelRef}
        className="overlay-panel"
        onMouseDown={(event) => event.stopPropagation()}
        tabIndex={-1}
        aria-labelledby={labelledBy}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

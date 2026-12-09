import type { CSSProperties } from 'react';

/**
 * 内联 SVG 图标库。
 *
 * <p>全部手绘 24×24 线性图标（Lucide 风格：圆角线帽、1.8px 描边），
 * 不引入任何外部依赖，离线打包也能用。
 * 颜色继承 currentColor，尺寸统一走 size 属性。</p>
 */

export type IconName =
  | 'overview'
  | 'sessions'
  | 'messages'
  | 'hostsim'
  | 'audit'
  | 'config'
  | 'template'
  | 'param'
  | 'search'
  | 'sun'
  | 'moon'
  | 'refresh'
  | 'collapse'
  | 'expand'
  | 'help'
  | 'link'
  | 'density'
  | 'download'
  | 'upload'
  | 'settings'
  /* 2026-12-08 补齐：以前这些位置回退到 Unicode 字形（▣ ◉ × ▾ ▸），
     线宽与 1.8px 的 SVG 体系不可比，16px 下粗细也不一致。 */
  | 'close'
  | 'chevron-down'
  | 'chevron-right'
  | 'zone-config'
  | 'zone-runtime'
  | 'check'
  | 'alert';

const ICONS: Record<IconName, JSX.Element> = {
  /* 总览：仪表盘四格 */
  overview: (
    <>
      <rect x="3" y="3" width="7.2" height="9" rx="1.6" />
      <rect x="13.8" y="3" width="7.2" height="5" rx="1.6" />
      <rect x="13.8" y="12" width="7.2" height="9" rx="1.6" />
      <rect x="3" y="16" width="7.2" height="5" rx="1.6" />
    </>
  ),
  /* 会话：插头（HSMS 连接） */
  sessions: (
    <>
      <path d="M9 7V3.5M15 7V3.5" />
      <path d="M7 7h10v3.5a5 5 0 0 1-10 0Z" />
      <path d="M12 15.5V20" />
    </>
  ),
  /* 报文：双向箭头 */
  messages: (
    <>
      <path d="M17 4l3 3-3 3" />
      <path d="M20 7H8" />
      <path d="M7 20l-3-3 3-3" />
      <path d="M4 17h16" />
    </>
  ),
  /* 主机模拟：监视器 */
  hostsim: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M9 20h6" />
      <path d="M12 16v4" />
    </>
  ),
  /* 审计：带勾清单 */
  audit: (
    <>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4.2A2 2 0 0 1 11 2.5h2a2 2 0 0 1 2 1.7" />
      <path d="M9 12.5l2 2 4-4.5" />
    </>
  ),
  /* 配置：滑杆 */
  config: (
    <>
      <path d="M4 8h9M19 8h1" />
      <circle cx="16" cy="8" r="2.3" />
      <path d="M4 16h3M11 16h9" />
      <circle cx="8" cy="16" r="2.3" />
    </>
  ),
  /* 设备模板：层叠文档 */
  template: (
    <>
      <rect x="4.5" y="3" width="12" height="15" rx="1.8" />
      <path d="M7.5 7h6M7.5 10.5h6M7.5 14h3.5" />
      <path d="M17 7.5h2.5V21H9.5v-1.5" />
    </>
  ),
  /* 参数模板：折线波形 */
  param: (
    <>
      <path d="M3 17.5h3.2l2.4-9 3.3 13 2.6-9.5 2.2 5.5H21" />
      <circle cx="5.6" cy="8.5" r="1.2" />
      <circle cx="15.5" cy="12" r="1.2" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.6-3.6" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5V5M12 19v2.5M4.8 4.8l1.8 1.8M17.4 17.4l1.8 1.8M2.5 12H5M19 12h2.5M4.8 19.2l1.8-1.8M17.4 6.6l1.8-1.8" />
    </>
  ),
  moon: <path d="M20 13.6A8 8 0 1 1 10.4 4a6.6 6.6 0 0 0 9.6 9.6Z" />,
  refresh: (
    <>
      <path d="M20.5 12a8.5 8.5 0 1 1-2.5-6" />
      <path d="M20.5 3.5V8H16" />
    </>
  ),
  collapse: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9.5 4v16" />
      <path d="m14.5 10-2 2 2 2" />
    </>
  ),
  expand: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9.5 4v16" />
      <path d="m12.5 10 2 2-2 2" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.6 9.4a2.4 2.4 0 1 1 3.4 2.2c-.8.4-1.1 1-1.1 1.8" />
      <path d="M12 16.8v.2" />
    </>
  ),
  link: (
    <>
      <path d="M10 14.2a4.8 4.8 0 0 0 6.8 0l2.6-2.6a4.8 4.8 0 0 0-6.8-6.8l-1.3 1.3" />
      <path d="M14 9.8a4.8 4.8 0 0 0-6.8 0l-2.6 2.6a4.8 4.8 0 0 0 6.8 6.8l1.3-1.3" />
    </>
  ),
  density: <path d="M4 6.5h16M4 12h16M4 17.5h16" />,
  /* 导出：箭头出托盘 */
  download: (
    <>
      <path d="M12 4v10" />
      <path d="m8 10.5 4 4 4-4" />
      <path d="M4.5 17.2v1.3a1.9 1.9 0 0 0 1.9 1.9h11.2a1.9 1.9 0 0 0 1.9-1.9v-1.3" />
    </>
  ),
  /* 导入：箭头进托盘 */
  upload: (
    <>
      <path d="M12 15V5" />
      <path d="m8 8.5 4-4 4 4" />
      <path d="M4.5 17.2v1.3a1.9 1.9 0 0 0 1.9 1.9h11.2a1.9 1.9 0 0 0 1.9-1.9v-1.3" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.35a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.54 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.54a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15.1 4.65a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.46 9a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15Z" />
    </>
  ),
  /* 关闭：叉 */
  close: (
    <>
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </>
  ),
  /* 折叠箭头：展开态朝下 */
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  /* 折叠箭头：收起态朝右 */
  'chevron-right': <path d="m9 6 6 6-6 6" />,
  /* 配置区：方块（原来是 ▣） */
  'zone-config': (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2.4" />
      <rect x="8.5" y="8.5" width="7" height="7" rx="1.2" />
    </>
  ),
  /* 运行区：靶心（原来是 ◉） */
  'zone-runtime': (
    <>
      <circle cx="12" cy="12" r="8.2" />
      <circle cx="12" cy="12" r="3.4" />
    </>
  ),
  /* 成功 / 已完成：勾 */
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  /* 警告：三角加叹号 */
  alert: (
    <>
      <path d="M10.3 4.3 2.9 17.2A1.9 1.9 0 0 0 4.6 20h14.8a1.9 1.9 0 0 0 1.7-2.8L13.7 4.3a1.9 1.9 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <path d="M12 16.6v.2" />
    </>
  ),
};

export interface IconProps {
  name: IconName;
  /** 像素尺寸，默认 16；导航里常用 18。 */
  size?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * 统一的图标出口。
 *
 * <p>用法：`<Icon name="sessions" />`。
 * 图标一律 aria-hidden——语义由旁边的文字承担，
 * 纯图标按钮自己带 aria-label。</p>
 */
export function Icon({ name, size = 16, className, style }: IconProps): JSX.Element {
  return (
    <svg
      className={className === undefined ? 'icon' : `icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={style}
    >
      {ICONS[name]}
    </svg>
  );
}

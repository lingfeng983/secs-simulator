import { lazy } from 'react';

/* ---------- 路由级分包 ----------
   每个页面按需加载：首屏只带外壳（顶栏 / 导航 / 页签 / 轮询），
   主机侧面板、模板编辑器、曲线图表这些重量级组件等到真的打开那一页才下载。
   以前是单包 562 kB，改完之后首屏只剩外壳那一份。 */
export const WorkbenchPage = lazy(() => import('../features/pages/WorkbenchPage')
  .then((module) => ({ default: module.WorkbenchPage })));
export const DevicePageView = lazy(() => import('../features/pages/DevicePage')
  .then((module) => ({ default: module.DevicePage })));
export const HostListPage = lazy(() => import('../features/pages/HostListPage')
  .then((module) => ({ default: module.HostListPage })));
export const HostDetailPage = lazy(() => import('../features/pages/HostDetailPage')
  .then((module) => ({ default: module.HostDetailPage })));
export const HostTemplatePage = lazy(() => import('../features/pages/HostTemplatePage')
  .then((module) => ({ default: module.HostTemplatePage })));
export const SystemPage = lazy(() => import('../features/pages/SystemPage')
  .then((module) => ({ default: module.SystemPage })));
export const TemplatePage = lazy(() => import('../features/pages/TemplatePage')
  .then((module) => ({ default: module.TemplatePage })));
export const SvidTemplatePage = lazy(() => import('../features/pages/SvidTemplatePage')
  .then((module) => ({ default: module.SvidTemplatePage })));

/** 分包加载中的占位：外壳与页签都还在，只把内容区留白，不闪整页。 */
export function PageLoading(): JSX.Element {
  return <p className="hint" style={{ padding: '24px' }}>正在载入页面…</p>;
}

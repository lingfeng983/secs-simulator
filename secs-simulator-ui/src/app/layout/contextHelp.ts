import type { ContextHelp } from '../../shared/ui/ShortcutHelp';
import type {
  DeviceConfigPage,
  DeviceRuntimePage,
  HostConfigPage,
  HostRuntimePage,
  Route,
} from '../router';

/**
 * 情境帮助：每个页面「能做什么」与「卡住了下一步点哪里」。
 *
 * <p>长手册解决不了"我现在卡在这一页"：翻手册得先把眼前这一页翻译成手册里的章节。
 * 这里每页只写两小段，按 ? 就能看到，不占版面。内容写"用户能做的事 / 能看到的结果"，
 * 不写实现细节——与界面文案门禁同一口径。</p>
 */

const WORKBENCH: ContextHelp = {
  title: '工作台 · 设备与会话',
  goals: [
    '看全部设备的状态、端口与最近活动，筛选与批量操作都在这一页',
    '新建设备，或点「创建演示设备」建一台样例设备',
  ],
  next: [
    '主机连不上：点行尾「诊断」，逐项看卡在启动、端口、连接还是上线',
    '设备还没启动：状态是「停止」时点行尾「启动」，它才开始监听端口',
    '设备被标「他人编辑中」：对方正在改这台设备的配置，先商量再保存',
  ],
};

const HOSTS: ContextHelp = {
  title: '主机清单',
  goals: [
    '新建主机实例（可从模板套用），连接 / 断开 / 删除，勾选多台批量操作',
    '看链路状态与最近一次错误',
  ],
  next: [
    '一台设备只允许一个本机主机：已有连接时那台设备在新建下拉里是灰的',
    '主机连的是远程地址时，报文只有右侧消息抽屉里看得到',
  ],
};

const TEMPLATES: ContextHelp = {
  title: '设备模板',
  goals: ['维护新建设备用的模板：新增（从已有模板复制）、编辑、校验、保存、删除'],
  next: ['内置模板只读：复制一份再改'],
};

const SVID_TEMPLATES: ContextHelp = {
  title: '参数模板库',
  goals: ['维护所有设备共享的值定义库：新建、编辑、复制为自定义、删除'],
  next: ['用「复制」把值定义填进某个变量；库里改了不影响已经填过的设备'],
};

const HOST_TEMPLATES: ContextHelp = {
  title: '主机模板',
  goals: ['维护新建主机时可选的模板'],
  next: ['模板只是起点，建好主机后仍可改目标地址与端口'],
};

const AUDIT: ContextHelp = {
  title: '操作记录',
  goals: ['看谁在什么时候改了什么：按动作、按人过滤，也可以只看某个目标'],
  next: ['顶栏「未署名」处填上你的名字，记录里才分得出是谁改的'],
};

const DEVICE_CONFIG: Record<DeviceConfigPage, ContextHelp> = {
  overview: {
    title: '配置区 · 概览',
    goals: ['确认这台设备的身份、所用模板与各段摘要'],
    next: ['摘要里的端口与设备编号要和主机侧填的一致，对不上主机就连不上'],
  },
  connection: {
    title: '配置区 · 连接配置',
    goals: ['改端口、绑定地址、设备编号与超时'],
    next: ['改完保存后设备要按新参数重建：与主机的连接会断，主机侧也要同步改'],
  },
  structure: {
    title: '配置区 · 结构配置',
    goals: ['定义单元与号段规划'],
    next: ['结构改动不能只应用：保存后页面会给「重载这台设备」，点了才换新结构'],
  },
  constants: {
    title: '配置区 · 设备常量',
    goals: ['定义设备常量（ECV）：主机可以改写它'],
    next: ['主机写进来的值会立即写回配置，重载后仍然保留'],
  },
  context: {
    title: '配置区 · 晶圆属性',
    goals: ['定义随片变化的晶圆属性：批次、配方、片号'],
    next: ['报告里按 ctx.名字 引用；属性本身不随时间变化'],
  },
  svids: {
    title: '配置区 · 变量配置',
    goals: ['定义状态变量（SVID）与它的值来源：曲线、分段序列或表达式'],
    next: ['只想临时改某个值：去运行区「临时改动」，重载后按配置恢复'],
  },
  events: {
    title: '配置区 · 事件与报告',
    goals: ['定义事件（CEID）与报告（RPT）：报告里可以引用变量、常量与晶圆属性'],
    next: ['事件只是触发上报，不改值；值的变化只来自值来源本身'],
  },
  cycle: {
    title: '配置区 · 工艺周期',
    goals: ['定义一片的节拍与片内事件'],
    next: ['周期只是值的锚点与片内事件，不做真实的工艺控制'],
  },
  plans: {
    title: '配置区 · 事件计划',
    goals: ['定义周期之外的触发规则'],
    next: ['启用与停用计划在运行区「事件执行」页'],
  },
  document: {
    title: '配置区 · 全量配置',
    goals: ['直接编辑整份配置原文：语法高亮、一键格式化、校验、保存、导入导出'],
    next: ['与各子页共用同一份草稿：原文页改完切到子页就能看到，反过来也一样'],
  },
  revisions: {
    title: '配置区 · 版本历史',
    goals: ['看每次保存留下的版本与差异，回滚到某一版'],
    next: ['回滚会产生一个新版本，之前的版本全部保留'],
  },
};

const DEVICE_RUNTIME: Record<DeviceRuntimePage, ContextHelp> = {
  plans: {
    title: '运行区 · 事件执行',
    goals: ['启用或停用计划、单步试跑、看每次触发的结果'],
    next: ['设备离线时按配置里写的离线策略处理：跳过或记为失败'],
  },
  cycle: {
    title: '运行区 · 工艺周期',
    goals: ['启动或停止周期，看当前片号、相位与片内事件'],
    next: ['停止后值冻结；再启动从第 0 片重来'],
  },
  messages: {
    title: '运行区 · 消息发送',
    goals: ['手动发一条报文，或做一轮压测发送'],
    next: ['主机没连上时发送会失败：先点清单里的「诊断」看卡在哪一步'],
  },
  alarms: {
    title: '运行区 · 报警风暴',
    goals: ['置位或清除报警，或连发一批报警做压测'],
    next: ['报警有没有到主机看右侧消息抽屉；本页不保留历史'],
  },
  edits: {
    title: '运行区 · 临时改动',
    goals: ['不改配置就改目录（事件 / 报告 / 变量）与设定某个变量的值'],
    next: ['只对本次运行有效：重载这台设备后按配置恢复'],
  },
};

const HOST_CONFIG: Record<HostConfigPage, ContextHelp> = {
  overview: {
    title: '主机配置区 · 概览',
    goals: ['改目标地址、端口、设备编号与自动重连'],
    next: ['改完点「使设置生效」；地址或端口写错时连接会一直失败'],
  },
  presets: {
    title: '主机配置区 · 报文模板',
    goals: ['从常用报文里挑一条填进发送框：心跳、建链、上线、查询、报告与事件等'],
    next: ['预设只是模板：填入后仍可改，再去运行区发送'],
  },
  trace: {
    title: '主机配置区 · Trace 设置',
    goals: ['管理采样方案：采样间隔、一次采几个变量'],
    next: ['下发与看趋势在运行区「Trace 采集」'],
  },
  collect: {
    title: '主机配置区 · 采集设置',
    goals: ['管理采集方案：采集哪些变量、多久采一次'],
    next: ['下发、启停与画图在运行区「数据采集」'],
  },
};

const HOST_RUNTIME: Record<HostRuntimePage, ContextHelp> = {
  messages: {
    title: '主机运行区 · 消息发送',
    goals: ['以主机身份发一条报文，或做一轮压测'],
    next: ['要求回复的报文会等回复；设备没在线时事件上报不会来'],
  },
  trace: {
    title: '主机运行区 · Trace 采集',
    goals: ['下发采样方案，看设备按间隔回传的参数趋势'],
    next: ['设备刚连上还没上线时只有确认、没有数据：先让设备上线'],
  },
  collect: {
    title: '主机运行区 · 数据采集',
    goals: ['下发采集配置、启停采集、实时画图、导出 CSV'],
    next: ['连的是远程主机时没有本地目录可选，变量列表手填'],
  },
};

/**
 * 取当前路由的情境帮助；每个页面都有对应内容。
 *
 * @param route 当前路由
 * @return 情境帮助
 */
export function contextHelpFor(route: Route): ContextHelp {
  switch (route.name) {
    case 'workbench':
      return WORKBENCH;
    case 'hosts':
      return HOSTS;
    case 'templates':
      return TEMPLATES;
    case 'svid-templates':
      return SVID_TEMPLATES;
    case 'host-templates':
      return HOST_TEMPLATES;
    case 'system':
      return AUDIT;
    case 'device':
      return route.zone === 'config'
        ? DEVICE_CONFIG[route.page as DeviceConfigPage] ?? DEVICE_CONFIG.overview
        : DEVICE_RUNTIME[route.page as DeviceRuntimePage] ?? DEVICE_RUNTIME.plans;
    case 'host':
      return route.zone === 'config'
        ? HOST_CONFIG[route.page as HostConfigPage] ?? HOST_CONFIG.overview
        : HOST_RUNTIME[route.page as HostRuntimePage] ?? HOST_RUNTIME.messages;
  }
}

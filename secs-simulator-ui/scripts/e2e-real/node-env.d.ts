/**
 * 真实后端 E2E 跑在 Node 里，`process.env` 是现成的。
 *
 * <p>这里只声明用得到的那一小块，不装 {@code @types/node}：
 * 装上以后 Node 的定时器类型会盖掉浏览器那套（{@code setTimeout} 返回
 * {@code NodeJS.Timeout} 而不是 {@code number}），{@code src/} 里所有
 * 存定时器 id 的地方都会跟着红。为了一个环境变量读取去动全项目的类型，
 * 不值当。</p>
 */
declare const process: {
  env: Record<string, string | undefined>;
};

import { createLogger, defineConfig, type Logger } from 'vite';
import react from '@vitejs/plugin-react';

/** 代理错误最多多久提示一次（毫秒）。 */
const PROXY_ERROR_WINDOW_MS = 10_000;

/** Vite 打代理错误的那两行标题（http 带请求路径，ws 只有堆栈）。 */
const PROXY_ERROR_PATTERN = /(?:http|ws) proxy (?:error|socket error)/;

/** 后端没起来的典型错误码：这些错误对开发者没有额外信息量，折叠掉。 */
const UNREACHABLE_PATTERN = /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ETIMEDOUT|EPIPE|ENOTFOUND/;

/** 去掉终端颜色：折叠提示要复用原始文本里的端口信息。 */
function stripAnsi(text: string): string {
  return text.replace(/\u001B\[[0-9;]*m/g, '');
}

/**
 * 代理错误降噪。
 *
 * <p>后端没启动时，界面每 2 秒轮询一次，每次都要经过 vite 代理；vite 默认把
 * 每条代理错误连堆栈一起打出来（一次几十行），终端直接刷屏——真正的编译错误、
 * 热更新提示全被冲走。这里只做一件事：把 ECONNREFUSED / ECONNRESET 这类
 * "后端不可达"的代理错误按 {@link PROXY_ERROR_WINDOW_MS} 折叠成一行，
 * 并带上窗口内被折叠的条数；其余错误（构建失败、插件异常）原样交给 vite。</p>
 *
 * <p>折叠是"少打日志"而不是"吞错误"：窗口内仍会提示一次，后端起来后请求
 * 自然成功，不需要手动清状态。</p>
 */
function quietProxyErrors(): Logger {
  const base = createLogger();
  /** 上一次提示的时间与窗口内累计条数（全局一个窗口，多个端点共享）。 */
  let lastAt = 0;
  let folded = 0;

  return {
    get hasWarned() {
      return base.hasWarned;
    },
    set hasWarned(value: boolean) {
      base.hasWarned = value;
    },
    info: (msg, options) => base.info(msg, options),
    warn: (msg, options) => base.warn(msg, options),
    warnOnce: (msg, options) => base.warnOnce(msg, options),
    clearScreen: (type) => base.clearScreen(type),
    hasErrorLogged: (error) => base.hasErrorLogged(error),
    error: (msg, options) => {
      if (!PROXY_ERROR_PATTERN.test(msg) || !UNREACHABLE_PATTERN.test(msg)) {
        base.error(msg, options);
        return;
      }

      const now = Date.now();
      if (now - lastAt < PROXY_ERROR_WINDOW_MS) {
        folded += 1;
        return;
      }
      const plain = stripAnsi(msg);
      /* 取到"哪个地址连不上"，比"某条接口失败"更能定位问题 */
      const target = /(?:ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ETIMEDOUT|EPIPE|ENOTFOUND)\s+([^\s]+)/.exec(plain)?.[1] ?? '';
      const path = /(?:http|ws) proxy (?:error|socket error):?\s*([^\n]*)/.exec(plain)?.[1]?.trim() ?? '';
      base.warn(
        `后端不可达${target === '' ? '' : `（${target}）`}：代理错误已折叠，`
          + `${Math.round(PROXY_ERROR_WINDOW_MS / 1000)} 秒内只提示一次`
          + `${folded > 0 ? `；上一窗口另有 ${folded} 条同类错误（最近一条：${path}）` : ''}`,
        { timestamp: true },
      );
      lastAt = now;
      folded = 0;
    },
  };
}

/**
 * 开发时用 Vite dev server，把 /api 代理到本地后端；
 * 生产时 vite build 产出 dist，由后端以 --web-root 同源托管。
 */
export default defineConfig({
  plugins: [react()],
  customLogger: quietProxyErrors(),
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
  },
});

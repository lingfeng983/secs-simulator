/**
 * 把底层异常翻译成稳定的中文原因。
 *
 * <p>`fetch failed` / `ECONNREFUSED` / 一串堆栈直接摆在横幅上，用户看不懂，
 * 而且同样的故障换个浏览器措辞就变了。界面只说能做什么（检查服务、重试），
 * 原始报文写进控制台，需要时点「复制详情」交给支持人员。</p>
 *
 * @param raw 原始异常文本（只用于分类，不直接上屏）
 * @param fallback 判不出类型时的通用说法
 */
export function errorReason(raw: string, fallback: string): string {
  const text = raw.toLowerCase();
  if (/failed to fetch|fetch failed|networkerror|load failed|econnrefused|连接被拒绝|无法连接/.test(text)) {
    return '连不上后端';
  }
  if (/timeout|timed out|etimedout|超时/.test(text)) {
    return '后端响应超时';
  }
  if (/\b401\b|\b403\b|unauthorized|forbidden/.test(text)) {
    return '没有访问权限';
  }
  if (/\b404\b|not found/.test(text)) {
    return '后端没有这个接口或资源';
  }
  if (/\b5\d\d\b|internal server error/.test(text)) {
    return '后端处理请求时出错';
  }
  return fallback;
}

package com.shimizukenta.secssim.api.http;

/**
 * 一次远程更新检查的结果：HTTP 状态码 + JSON 正文。
 *
 * <p>状态码由运行时决定：检查成功是 200，GitHub 不可达或响应异常是 502，
 * HTTP 层只负责原样写出，不再根据正文猜成败。</p>
 *
 * @param status HTTP 状态码
 * @param json   JSON 正文
 */
public record UpdateCheckResult(int status, String json) {
}

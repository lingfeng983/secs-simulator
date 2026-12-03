package com.shimizukenta.secs;

import java.io.IOException;

/**
 * 等待通信建立超时。
 *
 * <p>
 * {@link SecsCommunicator#openAndWaitUntilCommunicating(long)} 的超时信号。
 * 单独成一个类型是为了让调用方能区分「等超时了」与「打开失败」：
 * 前者通常是对端不可达（该退避重试），后者是本机的问题（该报错）。
 * </p>
 */
public class SecsCommunicateTimeoutException extends IOException {

	private static final long serialVersionUID = 1L;

	public SecsCommunicateTimeoutException(String message) {
		super(message);
	}
}

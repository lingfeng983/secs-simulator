package com.shimizukenta.secssim.runtime.session;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import com.shimizukenta.secs.SecsException;
import com.shimizukenta.secs.SecsMessage;
import com.shimizukenta.secs.secs2.Secs2;

/**
 * 会话的发送出口：协作者只说"发什么"，真正把字节送出去、把失败记成会话错误都在这里。
 *
 * <p>发送失败说明链路已经断了：记下错误，让上层决定要不要断链。</p>
 *
 * <p><b>应答走队列</b>：写 socket 在对端零窗口时会阻塞到 T6（默认 5 秒）。
 * 应答是在协议分发线程里发的，同步写会把整条链路的分发堵住——后面的报文
 * 进不了主机，主机那边表现为一串 T3 超时。所以应答只入队，由专门的发送
 * 线程按序写出（S6F11 / S6F1 / 计划事件早就是这么做的，评审 P1-41）。</p>
 */
final class SessionSender {

    /** 待发应答队列上限：主机不读时不能无限堆积。 */
    private static final int REPLY_QUEUE_CAPACITY = 256;

    private final HsmsSessionRuntime host;

    /** 应答发送线程池（单线程：保证应答之间的先后顺序）。 */
    private volatile ExecutorService replySender;

    SessionSender(HsmsSessionRuntime host) {
        this.host = host;
        this.replySender = newReplySender();
    }

    private ExecutorService newReplySender() {
        String name = "secs-reply-" + this.host.spec.id();
        return new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS,
                new LinkedBlockingQueue<>(REPLY_QUEUE_CAPACITY),
                runnable -> {
                    Thread thread = new Thread(runnable, name);
                    thread.setDaemon(true);
                    return thread;
                });
    }

    /** 应答发送线程已停时重建（会话重连后要能继续回应答）。 */
    void ensureSender() {
        ExecutorService current = this.replySender;
        if (current != null && !current.isShutdown()) {
            return;
        }
        synchronized (this) {
            current = this.replySender;
            if (current == null || current.isShutdown()) {
                this.replySender = newReplySender();
            }
        }
    }

    /** 停掉应答发送线程（断链 / 销毁时）。 */
    void shutdown() {
        ExecutorService current = this.replySender;
        this.replySender = null;
        if (current != null) {
            current.shutdownNow();
        }
    }

    /** 回一句 secondary（S1F2 / S2F14 / S10F4 ...）。 */
    void reply(SecsMessage primary, int stream, int function, Secs2 body) {
        /* close 会把 communicator 置 null（SessionLifecycle）：在途报文撞上关闭窗口
           时安静丢弃，而不是抛 NPE 刷错误日志（评审 2026-11-24 P3）。 */
        var communicator = this.host.communicator;
        if (communicator == null) {
            return;
        }
        ExecutorService sender = this.replySender;
        if (sender == null || sender.isShutdown()) {
            this.ensureSender();
            sender = this.replySender;
        }
        try {
            /* 只入队：写 socket 由发送线程做，分发线程不等它（评审 P1-41）。 */
            sender.execute(() -> {
                try {
                    communicator.send(primary, stream, function, false, body);
                } catch (SecsException | InterruptedException e) {
                    this.record(e);
                }
            });
        } catch (RejectedExecutionException e) {
            /* 队列满：应答发不出去，记成会话错误（主机那边会看到 T3 超时）。 */
            this.record(e);
        }
    }

    /** 发一帧主动报文（S6F11 / S6F1 ...）。 */
    void send(int stream, int function, boolean wbit, Secs2 body) {
        var communicator = this.host.communicator;
        if (communicator == null) {
            return;
        }
        try {
            communicator.send(stream, function, wbit, body);
        } catch (SecsException | InterruptedException e) {
            this.record(e);
        }
    }

    private void record(Exception e) {
        if (e instanceof InterruptedException) {
            Thread.currentThread().interrupt();
        }
        this.host.recordError(e);
    }
}

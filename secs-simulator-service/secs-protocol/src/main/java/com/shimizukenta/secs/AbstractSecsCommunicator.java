package com.shimizukenta.secs;

import java.io.IOException;
import java.util.Collection;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.locks.Condition;
import java.util.concurrent.locks.ReentrantLock;

import com.shimizukenta.secs.gem.Gem;
import com.shimizukenta.secs.secs2.Secs2;

/**
 * This abstract class is implementation of SECS-communicate.
 * 
 * @author kenta-shimizu
 *
 */
public abstract class AbstractSecsCommunicator implements SecsCommunicator {
	
	private final ExecutorService execServ = Executors.newCachedThreadPool(r -> {
		Thread th = new Thread(r);
		th.setDaemon(true);
		return th;
	});
	
	protected ExecutorService executorService() {
		return execServ;
	}
	
	/**
	 * 把循环任务包成"不会死"的 Runnable。
	 *
	 * <p>原实现只捕 {@code InterruptedException}：任一监听器抛 RuntimeException
	 * 就会终结这条分发线程。线程一死，队列只进不出——报文不再分派、堆一路涨到
	 * OOM，而界面上看不到任何异常。这里记录后继续，并睡一下避免持续性故障
	 * 变成忙等自旋。
	 * </p>
	 *
	 * @param task 单次任务
	 * @return 循环任务
	 */
	protected Runnable createLoopTask(InterruptableRunnable task) {
		return new Runnable() {
			@Override
			public void run() {
				for ( ;; ) {
					try {
						task.run();
					}
					catch ( InterruptedException e ) {
						Thread.currentThread().interrupt();
						return;
					}
					catch ( RuntimeException e ) {
						notifyLog(e);
						try {
							Thread.sleep(50L);
						}
						catch ( InterruptedException ie ) {
							Thread.currentThread().interrupt();
							return;
						}
					}
				}
			}
		};
	}
	
	protected void executeLoopTask(InterruptableRunnable r) {
		execServ.execute(createLoopTask(r));
	}
	
	/**
	 * 在线程池里跑一组任务，返回最先成功的结果。
	 *
	 * <p>线程池可能已经被 {@link #close()} 关掉：被动端 accept 的完成回调与 close
	 * 天然并发，而回调跑在 NIO 的共享线程上。此时 {@code invokeAny} 抛
	 * {@link RejectedExecutionException}——它是未受检异常，直接冒泡就成了回调线程上的
	 * 未捕获异常（CI 会把它记成 failure 注解），同一线程上其它连接的收发也会被打断。
	 * 这里统一转成受检的 {@link ExecutionException}，调用方本来就按"连接已终止"处理。</p>
	 *
	 * @param tasks 待执行任务
	 * @param <T> 结果类型
	 * @return 最先成功的结果
	 * @throws InterruptedException 等待时被中断
	 * @throws ExecutionException 全部失败，或线程池已随 close() 关闭
	 */
	protected <T> T executeInvokeAny(Collection<? extends Callable<T>> tasks)
			throws InterruptedException, ExecutionException{
		try {
			return execServ.invokeAny(tasks);
		}
		catch ( RejectedExecutionException e ) {
			throw closingException(e);
		}
	}
	
	protected <T> T executeInvokeAny(Collection<? extends Callable<T>> tasks, ReadOnlyTimeProperty timeout)
			throws InterruptedException, ExecutionException, TimeoutException {
		try {
			return execServ.invokeAny(tasks, timeout.getMilliSeconds(), TimeUnit.MILLISECONDS);
		}
		catch ( RejectedExecutionException e ) {
			throw closingException(e);
		}
	}

	/** 线程池已关闭时的统一异常：带明确文案，便于日志里区分"关停"与"真失败"。 */
	private static ExecutionException closingException(RejectedExecutionException cause) {
		return new ExecutionException(new SecsException("communicator is closing", cause));
	}
	
	
	private final AbstractSecsCommunicatorConfig config;
	private final Gem gem;
	
	private boolean opened;
	private boolean closed;
	
	public AbstractSecsCommunicator(AbstractSecsCommunicatorConfig config) {
		
		this.config = config;
		this.gem = Gem.newInstance(this, config.gem());
		
		opened = false;
		closed = false;
	}
	
	@Override
	public boolean isOpen() {
		synchronized ( this ) {
			return this.opened && ! this.closed;
		}
	}
	
	@Override
	public boolean isClosed() {
		synchronized ( this ) {
			return this.closed;
		}
	}
	
	@Override
	public void open() throws IOException {
		
		synchronized ( this ) {
			
			if ( this.closed ) {
				throw new IOException("Already closed");
			}
			
			if ( this.opened ) {
				throw new IOException("Already opened");
			}
			
			this.opened = true;
		}
		
		executeDispatchTask();
	}
	
	@Override
	public void close() throws IOException {
		
		synchronized ( this ) {
			
			if ( this.closed ) {
				return ;
			}
			
			this.closed = true;
		}
		
		try {
			execServ.shutdownNow();
			if (! execServ.awaitTermination(5L, TimeUnit.SECONDS)) {
				throw new IOException("ExecutorService#shutdown failed");
			}
		}
		catch ( InterruptedException ignore ) {
		}
	}
	
	@Override
	public Gem gem() {
		return gem;
	}
	
	@Override
	public int deviceId() {
		return config.deviceId().intValue();
	}
	
	@Override
	public boolean isEquip() {
		return config.isEquip().booleanValue();
	}
	
	@Override
	public void openAndWaitUntilCommunicating() throws IOException, InterruptedException {
		
		synchronized ( this ) {
			if ( ! isOpen() ) {
				open();
			}
		}
		
		communicatable.waitUntilTrue();
	}
	
	@Override
	public void openAndWaitUntilCommunicating(long timeoutMs)
			throws IOException, InterruptedException {
		
		synchronized ( this ) {
			if ( ! isOpen() ) {
				open();
			}
		}
		
		if ( ! communicatable.waitUntilTrue(timeoutMs) ) {
			throw new SecsCommunicateTimeoutException(
					"等待通信建立超时（" + timeoutMs + " ms）");
		}
	}
	
	@Override
	public Optional<SecsMessage> send(int strm, int func, boolean wbit)
			throws SecsSendMessageException, SecsWaitReplyMessageException, SecsException
			, InterruptedException {
		
		return send(strm, func, wbit, Secs2.empty());
	}
	
	@Override
	public Optional<SecsMessage> send(SecsMessage primary, int strm, int func, boolean wbit)
			throws SecsSendMessageException, SecsWaitReplyMessageException, SecsException
			, InterruptedException {
		
		return send(primary, strm, func, wbit, Secs2.empty());
	}
	
	
	/* Secs-Message Receive Listener */
	private final Collection<SecsMessageReceiveListener> msgRecvListeners = new CopyOnWriteArrayList<>();
	
	@Override
	public boolean addSecsMessageReceiveListener(SecsMessageReceiveListener l) {
		return msgRecvListeners.add(Objects.requireNonNull(l));
	}
	
	@Override
	public boolean removeSecsMessageReceiveListener(SecsMessageReceiveListener l) {
		return msgRecvListeners.remove(Objects.requireNonNull(l));
	}
	
	/**
	 * 报文队列上限。
	 *
	 * <p>无界队列在下游变慢或分发线程异常时只会把堆吃光（单条 8 MB 上限挡不住
	 * 累积）。超限时丢最旧的一条：宁可少几条历史，也不能让设备 OOM。
	 * W 位请求被丢时用户会看到 T3 超时，这是过载下应有的降级。
	 * </p>
	 */
	private static final int MSG_QUEUE_CAPACITY = 8192;

	/** 日志队列上限：日志比报文更可丢。 */
	private static final int LOG_QUEUE_CAPACITY = 4096;
	
	/** 分发线程空转时的休眠间隔（毫秒）：兼顾时延与 CPU。 */
	private static final long DISPATCH_IDLE_MS = 5L;
	
	/** 分发线程的等待锁：任一队列入队时唤醒它，既不空转也不睡过消息。 */
	private final ReentrantLock dispatchLock = new ReentrantLock();
	
	/** 分发线程的唤醒条件。 */
	private final Condition dispatchSignal = this.dispatchLock.newCondition();
	
	/**
	 * 队列入队后唤醒分发线程。
	 *
	 * <p>合并成一条分发线程后，空闲等待一度写成
	 * {@code logQueue.poll(DISPATCH_IDLE_MS, MILLISECONDS)}：{@code poll} 会
	 * <b>取走</b>元素并把结果丢掉，那一条日志就此凭空消失——日志监听器永远收不到，
	 * 现场表现为"日志停在那里不动"。这里改成条件变量：入队时 signal，
	 * 分发线程醒来再取，既不丢消息也不空转。</p>
	 */
	private void signalDispatch() {
		this.dispatchLock.lock();
		try {
			this.dispatchSignal.signalAll();
		}
		finally {
			this.dispatchLock.unlock();
		}
	}
	
	/** 五条队列里还有没有待处理项。 */
	private boolean hasPendingDispatch() {
		return ! this.logQueue.isEmpty()
				|| ! this.msgRecvQueue.isEmpty()
				|| ! this.trySendMsgPassThroughQueue.isEmpty()
				|| ! this.sendedMsgPassThroughQueue.isEmpty()
				|| ! this.recvMsgPassThroughQueue.isEmpty();
	}
	
	/**
	 * 空闲时等一小拍。
	 *
	 * <p>拿到锁之前可能已经有入队（那次 signal 会丢），所以再查一次队列，
	 * 保证不会睡过一条消息。</p>
	 *
	 * @throws InterruptedException 等待被中断
	 */
	private void awaitDispatch() throws InterruptedException {
		this.dispatchLock.lock();
		try {
			if ( ! this.hasPendingDispatch() ) {
				this.dispatchSignal.await(DISPATCH_IDLE_MS, TimeUnit.MILLISECONDS);
			}
		}
		finally {
			this.dispatchLock.unlock();
		}
	}
	/** 入队；满了丢最旧再来一次。 */
	private static <T> boolean offerDroppingOldest(BlockingQueue<T> queue, T value) {
		if ( queue.offer(value) ) {
			return true;
		}
		queue.poll();
		return queue.offer(value);
	}

	private final BlockingQueue<SecsMessage> msgRecvQueue = new LinkedBlockingQueue<>(MSG_QUEUE_CAPACITY);
	
	/**
	 * 取一条待分派的报文（无阻塞）。
	 * 
	 * @return 取到返回 {@code true}；队列空返回 {@code false}
	 */
	private boolean dispatchMsgRecvOnce() {
		final SecsMessage msg = this.msgRecvQueue.poll();
		if ( msg == null ) {
			return false;
		}
		this.msgRecvListeners.forEach(l -> {
			/* 单个监听器的异常不能连累其它监听器与后续报文 */
			try {
				l.received(msg);
			}
			catch ( RuntimeException e ) {
				notifyLog(e);
			}
		});
		return true;
	}
	
	protected final boolean offerMsgRecvQueue(SecsMessage msg) {
		final boolean r = offerDroppingOldest(msgRecvQueue, msg);
		signalDispatch();
		return r;
	}
	
	protected void notifyReceiveMessage(SecsMessage msg) {
		offerMsgRecvQueue(msg);
	}
	
	
	/* Secs-Log Receive Listener */
	private final Collection<SecsLogListener> logListeners = new CopyOnWriteArrayList<>();
	
	@Override
	public boolean addSecsLogListener(SecsLogListener l) {
		return logListeners.add(Objects.requireNonNull(l));
	}
	
	@Override
	public boolean removeSecsLogListener(SecsLogListener l) {
		return logListeners.remove(Objects.requireNonNull(l));
	}
	
	private final BlockingQueue<SecsLog> logQueue = new LinkedBlockingQueue<>(LOG_QUEUE_CAPACITY);

	
	/**
	 * 取一条待派发的日志（无阻塞）。
	 * 
	 * @return 取到返回 {@code true}；队列空返回 {@code false}
	 */
	private boolean dispatchLogOnce() {
		final SecsLog log = this.logQueue.poll();
		if ( log == null ) {
			return false;
		}
		dispatchLog(log);
		return true;
	}
	
	/**
	 * 一条分发线程轮询全部五条队列。
	 * 
	 * <p>
	 * 以前每条队列各起一条常驻线程：一个通信器就是 5 条线程，会话一多
	 * （每个会话一个通信器）线程数线性上涨。合并成一条后，空队列只花一次
	 * 轮询；有消息的队列下一拍就被取走，延迟上限是一个 {@code DISPATCH_IDLE_MS}。
	 * </p>
	 */
	private void executeDispatchTask() {
		executeLoopTask(() -> {
			for ( ;; ) {
				boolean idle = true;
				if ( this.dispatchLogOnce() ) {
					idle = false;
				}
				if ( this.dispatchMsgRecvOnce() ) {
					idle = false;
				}
				if ( this.dispatchTrySendMsgPassThroughOnce() ) {
					idle = false;
				}
				if ( this.dispatchSendedMsgPassThroughOnce() ) {
					idle = false;
				}
				if ( this.dispatchRecvMsgPassThroughOnce() ) {
					idle = false;
				}
				if ( idle ) {
					/* 没有待处理项：等一小拍（入队会 signal 唤醒），别把 CPU 跑满 */
					this.awaitDispatch();
				}
			}
		});
	}
	
	/** 逐条投递日志；单个监听器抛异常不能被当成"没写日志"而写入日志队列（自我递归）。 */
	private void dispatchLog(SecsLog log) {
		logListeners.forEach(l -> {
			try {
				l.received(log);
			}
			catch ( RuntimeException ignore ) {
				/* 记录日志的监听器自己出错时没有更安全的去处，忽略以保住分发线程 */
			}
		});
	}
	
	protected final boolean offerLogQueue(AbstractSecsLog log) {
		final boolean r = offerDroppingOldest(logQueue, log);
		signalDispatch();
		return r;
	}
	
	protected void notifyLog(AbstractSecsLog log) {
		log.subjectHeader(this.config.logSubjectHeader().get());
		offerLogQueue(log);
	}
	
	protected void notifyLog(Throwable t) {
		
		notifyLog(new AbstractSecsThrowableLog(t) {
			
			private static final long serialVersionUID = -1271705310309086030L;
		});
	}
	
	
	/* Secs-Communicatable-State-Changed-Listener */
	private final BooleanProperty communicatable = BooleanProperty.newInstance(false);
	
	@Override
	public boolean addSecsCommunicatableStateChangeListener(SecsCommunicatableStateChangeListener l) {
		return this.communicatable.addChangeListener(l::changed);
	}
	
	@Override
	public boolean removeSecsCommunicatableStateChangeListener(SecsCommunicatableStateChangeListener l) {
		return this.communicatable.removeChangeListener(l::changed);
	}
	
	protected void notifyCommunicatableStateChange(boolean communicatable) {
		this.communicatable.set(communicatable);
	}
	
	
	/* Try-Send Secs-Message Pass-through Listener */
	private final Collection<SecsMessagePassThroughListener> trySendMsgPassThroughListeners = new CopyOnWriteArrayList<>();
	
	@Override
	public boolean addTrySendMessagePassThroughListener(SecsMessagePassThroughListener l) {
		return trySendMsgPassThroughListeners.add(Objects.requireNonNull(l));
	}
	
	@Override
	public boolean removeTrySendMessagePassThroughListener(SecsMessagePassThroughListener l) {
		return trySendMsgPassThroughListeners.remove(Objects.requireNonNull(l));
	}
	
	private final BlockingQueue<SecsMessage> trySendMsgPassThroughQueue = new LinkedBlockingQueue<>(MSG_QUEUE_CAPACITY);
	
	/**
	 * 取一条 try-send 透传报文（无阻塞）。
	 * 
	 * @return 取到返回 {@code true}；队列空返回 {@code false}
	 */
	private boolean dispatchTrySendMsgPassThroughOnce() {
		final SecsMessage msg = this.trySendMsgPassThroughQueue.poll();
		if ( msg == null ) {
			return false;
		}
		this.trySendMsgPassThroughListeners.forEach(l -> {
			try {
				l.passThrough(msg);
			}
			catch ( RuntimeException e ) {
				notifyLog(e);
			}
		});
		return true;
	}
	
	protected final boolean offerTrySendMsgPassThroughQueue(SecsMessage msg) {
		final boolean r = offerDroppingOldest(trySendMsgPassThroughQueue, msg);
		signalDispatch();
		return r;
	}
	
	protected void notifyTrySendMessagePassThrough(SecsMessage msg) {
		offerTrySendMsgPassThroughQueue(msg);
	}
	
	
	/* Sended Secs-Message Pass-through Listener */
	private final Collection<SecsMessagePassThroughListener> sendedMsgPassThroughListeners = new CopyOnWriteArrayList<>();
	
	@Override
	public boolean addSendedMessagePassThroughListener(SecsMessagePassThroughListener l) {
		return sendedMsgPassThroughListeners.add(Objects.requireNonNull(l));
	}
	
	@Override
	public boolean removeSendedMessagePassThroughListener(SecsMessagePassThroughListener l) {
		return sendedMsgPassThroughListeners.remove(Objects.requireNonNull(l));
	}
	
	private final BlockingQueue<SecsMessage> sendedMsgPassThroughQueue = new LinkedBlockingQueue<>(MSG_QUEUE_CAPACITY);
	
	/**
	 * 取一条已发送透传报文（无阻塞）。
	 * 
	 * @return 取到返回 {@code true}；队列空返回 {@code false}
	 */
	private boolean dispatchSendedMsgPassThroughOnce() {
		final SecsMessage msg = this.sendedMsgPassThroughQueue.poll();
		if ( msg == null ) {
			return false;
		}
		this.sendedMsgPassThroughListeners.forEach(l -> {
			try {
				l.passThrough(msg);
			}
			catch ( RuntimeException e ) {
				notifyLog(e);
			}
		});
		return true;
	}
	
	protected final boolean offerSendedMsgPassThroughQueue(SecsMessage msg) {
		final boolean r = offerDroppingOldest(sendedMsgPassThroughQueue, msg);
		signalDispatch();
		return r;
	}
	
	protected void notifySendedMessagePassThrough(SecsMessage msg) {
		offerSendedMsgPassThroughQueue(msg);
	}
	
	
	/* Receive Secs-Message Pass-through Listener */
	private final Collection<SecsMessagePassThroughListener> recvMsgPassThroughListeners = new CopyOnWriteArrayList<>();
	
	@Override
	public boolean addReceiveMessagePassThroughListener(SecsMessagePassThroughListener l) {
		return recvMsgPassThroughListeners.add(Objects.requireNonNull(l));
	}
	
	@Override
	public boolean removeReceiveMessagePassThroughListener(SecsMessagePassThroughListener l) {
		return recvMsgPassThroughListeners.remove(Objects.requireNonNull(l));
	}
	
	private final BlockingQueue<SecsMessage> recvMsgPassThroughQueue = new LinkedBlockingQueue<>(MSG_QUEUE_CAPACITY);
	
	/**
	 * 取一条接收透传报文（无阻塞）。
	 * 
	 * @return 取到返回 {@code true}；队列空返回 {@code false}
	 */
	private boolean dispatchRecvMsgPassThroughOnce() {
		final SecsMessage msg = this.recvMsgPassThroughQueue.poll();
		if ( msg == null ) {
			return false;
		}
		this.recvMsgPassThroughListeners.forEach(l -> {
			try {
				l.passThrough(msg);
			}
			catch ( RuntimeException e ) {
				notifyLog(e);
			}
		});
		return true;
	}
	
	protected final boolean offerRecvMsgPassThroughQueue(SecsMessage msg) {
		final boolean r = offerDroppingOldest(recvMsgPassThroughQueue, msg);
		signalDispatch();
		return r;
	}
	
	protected void notifyReceiveMessagePassThrough(SecsMessage msg) {
		offerRecvMsgPassThroughQueue(msg);
	}
	
}

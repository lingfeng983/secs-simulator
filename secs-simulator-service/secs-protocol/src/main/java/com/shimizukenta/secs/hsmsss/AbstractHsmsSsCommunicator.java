package com.shimizukenta.secs.hsmsss;

import java.io.IOException;
import java.nio.Buffer;
import java.nio.ByteBuffer;
import java.nio.channels.AsynchronousSocketChannel;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

import com.shimizukenta.secs.AbstractSecsCommunicator;
import com.shimizukenta.secs.AbstractSecsWaitReplyMessageExceptionLog;
import com.shimizukenta.secs.ByteArrayProperty;
import com.shimizukenta.secs.Property;
import com.shimizukenta.secs.PropertyChangeListener;
import com.shimizukenta.secs.ReadOnlyTimeProperty;
import com.shimizukenta.secs.SecsException;
import com.shimizukenta.secs.SecsMessage;
import com.shimizukenta.secs.SecsSendMessageException;
import com.shimizukenta.secs.SecsWaitReplyMessageException;
import com.shimizukenta.secs.secs2.Secs2;
import com.shimizukenta.secs.secs2.Secs2BuildException;
import com.shimizukenta.secs.secs2.Secs2BytesPack;
import com.shimizukenta.secs.secs2.Secs2BytesPackBuilder;
import com.shimizukenta.secs.secs2.Secs2BytesParser;
import com.shimizukenta.secs.secs2.Secs2Exception;
import com.shimizukenta.secs.secs2.Secs2ValueOutOfRangeException;

/**
 * This abstract class is implementation of HSMS-SS (SEMI-E37.1).
 * 
 * @author kenta-shimizu
 *
 */
public abstract class AbstractHsmsSsCommunicator extends AbstractSecsCommunicator
		implements HsmsSsCommunicator {
	
	private final HsmsSsCommunicatorConfig hsmsSsConfig;
	
	private final ByteArrayProperty sessionIdBytes = ByteArrayProperty.newInstance(new byte[] {0, 0});
	private final Property<HsmsSsCommunicateState> hsmsSsCommStateProperty = Property.newInstance(HsmsSsCommunicateState.NOT_CONNECTED);
	
	private AbstractInnerConnection selectedConnection;
	
	public AbstractHsmsSsCommunicator(HsmsSsCommunicatorConfig config) {
		super(config);
		
		this.hsmsSsConfig = config;
		
		/* fail fast if the config carries an out-of-range device-id (e.g. deserialized) */
		if ( (config.deviceId().intValue() < 0) || (config.deviceId().intValue() > 0xFFFF) ) {
			throw new IllegalArgumentException("deviceId is 0 to 65535");
		}
		
		this.hsmsSsConfig.sessionId().addChangeListener(n -> {
			int v = n.intValue();
			byte[] bs = new byte[] {
					(byte)(v >> 8),
					(byte)v
			};
			sessionIdBytes.set(bs);
		});
		
		this.selectedConnection = null;
	}
	
	protected final HsmsSsCommunicatorConfig hsmsSsConfig() {
		return this.hsmsSsConfig;
	}
	
	/**
	 * 出站写线程的名字前缀。
	 *
	 * <p>测试据此确认 socket 写确实发生在出站写线程上，而不是读线程上
	 * （P1-43：S9F7 应答曾经直接在读线程上写 socket）。</p>
	 */
	static final String OUTBOUND_WRITER_THREAD_PREFIX = "hsms-writer-";
	
	/** 出站写统计：写在各条线程上的次数。 */
	private final Map<String, AtomicInteger> outboundWriteThreads = new ConcurrentHashMap<>();
	
	/**
	 * 记录一次出站写发生在哪条线程上。
	 */
	private void recordOutboundWrite() {
		this.outboundWriteThreads
				.computeIfAbsent(Thread.currentThread().getName(), k -> new AtomicInteger())
				.incrementAndGet();
	}
	
	/**
	 * 不在出站写线程上的出站写次数：必须恒为 0。
	 *
	 * <p>测试据此确认 socket 写没有发生在读线程上（P1-43）。</p>
	 *
	 * @return 次数
	 */
	int outboundWriteCountOffWriterThread() {
		int total = 0;
		for (Map.Entry<String, AtomicInteger> entry : this.outboundWriteThreads.entrySet()) {
			if ( ! entry.getKey().startsWith(OUTBOUND_WRITER_THREAD_PREFIX) ) {
				total += entry.getValue().intValue();
			}
		}
		return total;
	}
	
	/**
	 * 出站写总次数。
	 *
	 * @return 次数
	 */
	int outboundWriteCount() {
		int total = 0;
		for (AtomicInteger counter : this.outboundWriteThreads.values()) {
			total += counter.intValue();
		}
		return total;
	}
	
	@Override
	public void open() throws IOException {
		super.open();
		
		this.hsmsSsCommStateProperty.addChangeListener(state -> {
			notifyLog(HsmsSsCommunicateStateChangeLog.get(state));
		});
		
		this.hsmsSsCommStateProperty.addChangeListener(state -> {
			notifyCommunicatableStateChange(state.communicatable());
		});
	}
	
	@Override
	public void close() throws IOException {
		
		synchronized ( this ) {
			if ( isClosed() ) {
				return;
			}
		}
		
		super.close();
	}
	
	private final Object syncSelectedConnection = new Object();
	
	protected boolean addSelectedConnection(AbstractInnerConnection c) {
		synchronized ( syncSelectedConnection ) {
			if ( this.selectedConnection == null ) {
				this.selectedConnection = c;
				return true;
			} else {
				return false;
			}
		}
	}
	
	/**
	 * 注销选中的连接。
	 *
	 * <p><b>必须比对引用</b>：被动端每条 TCP 连接结束时都会调用这里，
	 * 若不加判断，任意第二条连接（端口扫描、主机重连重叠、空闲探测）结束
	 * 都会把<b>另一条</b>已 SELECTED 的链路注销掉，表现为"假掉线"：
	 * 本端 {@code send()} 抛 NotConnected，主机侧却仍以为链路是 SELECTED。
	 * </p>
	 *
	 * @param c 正在结束的连接
	 * @return 确实注销了这条连接返回 {@code true}；它不是当前选中连接时返回 {@code false}
	 */
	protected boolean removeSelectedConnection(AbstractInnerConnection c) {
		return removeSelectedConnection(c, HsmsSsCommunicateState.NOT_CONNECTED);
	}
	
	/**
	 * 注销选中的连接，并在<b>同一临界区</b>内把状态迁移到目标值。
	 *
	 * <p>只把 {@code selectedConnection} 置空、通知留在锁外的话，存在这个交错：
	 * A 移除自己并返回 → 线程被抢占 → B 登记成功并发出 SELECTED → A 回来发
	 * NOT_CONNECTED，最终 {@code selectedConnection == B} 但状态是 NOT_CONNECTED、
	 * {@code communicatable()} 为 false，直到 B 断开都不会自愈。</p>
	 *
	 * @param c 正在结束的连接
	 * @param targetState 注销成功后要迁移到的状态
	 * @return 确实注销了这条连接返回 {@code true}
	 */
	protected boolean removeSelectedConnection(AbstractInnerConnection c, HsmsSsCommunicateState targetState) {
		synchronized ( this.syncSelectedConnection ) {
			if ( this.selectedConnection == null || this.selectedConnection != c ) {
				return false;
			}
			this.selectedConnection = null;
			notifyHsmsSsCommunicateStateChange(targetState);
			return true;
		}
	}
	
	protected AbstractInnerConnection getSelectedConnection() {
		synchronized ( this.syncSelectedConnection ) {
			return this.selectedConnection;
		}
	}
	
	/* HSMS Communicate State */
	protected HsmsSsCommunicateState hsmsSsCommunicateState() {
		return hsmsSsCommStateProperty.get();
	}
	
	protected void notifyHsmsSsCommunicateStateChange(HsmsSsCommunicateState state) {
		hsmsSsCommStateProperty.set(state);
	}
	
	
	
	@Override
	public boolean linktest() throws InterruptedException {
		try {
			return send(createLinktestRequest()).isPresent();
		}
		catch ( SecsException e ) {
			return false;
		}
	}
	
	
	private final AtomicInteger autoNumber = new AtomicInteger();
	
	private int autoNumber() {
		return autoNumber.incrementAndGet();
	}
	
	/**
	 * 在途事务占用的 SystemBytes（低 16 位）→ 占位。
	 *
	 * <p>SystemBytes 的低 16 位是 16 位计数器，回绕后必然重用。若同一个值同时属于
	 * 两条在途事务，应答就无法区分归属：key 相同、stream/function 也相同时，一条
	 * 事务会拿到另一条事务的应答。这里在生成时占位、事务结束时释放，保证同一时刻
	 * 一个值只属于一条在途事务。</p>
	 */
	private final ConcurrentMap<Integer, SystemBytesLease> systemBytesLeases = new ConcurrentHashMap<>();
	
	/**
	 * 占位最长保留时间（毫秒）。
	 *
	 * <p>报文生成后可能一直没有被发送（调用方只是 create 了一下就丢弃），这类占位
	 * 不会有人来释放。超过租期视为陈旧并回收，避免 65536 个值被占满后再也发不出
	 * 消息。</p>
	 */
	private static final long SYSTEM_BYTES_LEASE_MS = 120_000L;
	
	/**
	 * SystemBytes 占位。
	 */
	private static final class SystemBytesLease {
		
		/** 绑定到具体的报文：只有这条报文能释放这个占位。 */
		private volatile HsmsSsMessage owner;
		
		/** 占位创建时间：用于回收「生成后一直没发送」的陈旧占位。 */
		private final long createdAt = System.currentTimeMillis();
	}
	
	protected byte[] systemBytes() {
		
		byte[] bs = new byte[4];
		
		if ( hsmsSsConfig().isEquip().booleanValue() ) {
			
			byte[] xs = sessionIdBytes.get();
			bs[0] = xs[0];
			bs[1] = xs[1];
			
		} else {
			
			bs[0] = (byte)0;
			bs[1] = (byte)0;
		}
		
		final long now = System.currentTimeMillis();
		
		for ( int i = 0; i < 0x10000; i++ ) {
			
			final int n = this.autoNumber();
			final Integer key = Integer.valueOf(n & 0xFFFF);
			
			final SystemBytesLease lease = new SystemBytesLease();
			final SystemBytesLease prev = this.systemBytesLeases.putIfAbsent(key, lease);
			
			if ( prev == null || (now - prev.createdAt) > SYSTEM_BYTES_LEASE_MS ) {
				
				if ( prev != null ) {
					/* 陈旧占位（报文生成后一直没发送）：抢占回收 */
					this.systemBytesLeases.replace(key, prev, lease);
				}
				
				bs[2] = (byte)(n >> 8);
				bs[3] = (byte)n;
				
				return bs;
			}
			
			/* 该值仍在途：换一个计数继续试 */
		}
		
		/* 65536 个值全部在途：撞号无法避免，但不能让发送卡死 */
		final int n = this.autoNumber();
		
		bs[2] = (byte)(n >> 8);
		bs[3] = (byte)n;
		
		return bs;
	}
	
	/**
	 * 当前被占用的 SystemBytes 个数：测试据此确认在途事务不会撞号。
	 *
	 * @return 占用数
	 */
	int reservedSystemBytesCount() {
		return this.systemBytesLeases.size();
	}
	
	/**
	 * 把占位绑定到具体报文：只有这条报文能释放这个占位。
	 *
	 * @param msg 报文
	 */
	private void bindSystemBytes(HsmsSsMessage msg) {
		
		final SystemBytesLease lease = this.systemBytesLeases.get(systemBytesLeaseKey(msg));
		
		if ( lease != null ) {
			lease.owner = msg;
		}
	}
	
	/**
	 * 释放占位：事务结束（收到应答 / 超时 / 发送失败）时调用。
	 *
	 * <p>只有绑定到这条报文的占位才会被释放：应答报文回带的是对方的 SystemBytes，
	 * 直接按 key 释放会把另一条在途事务的占位提前放掉。</p>
	 *
	 * @param msg 报文
	 */
	private void releaseSystemBytes(HsmsSsMessage msg) {
		
		final Integer key = systemBytesLeaseKey(msg);
		final SystemBytesLease lease = this.systemBytesLeases.get(key);
		
		if ( lease != null && lease.owner == msg ) {
			this.systemBytesLeases.remove(key, lease);
		}
	}
	
	/**
	 * 占位用的 key：SystemBytes 的低 16 位（计数器部分）。
	 *
	 * @param msg 报文
	 * @return 占位 key
	 */
	private static Integer systemBytesLeaseKey(HsmsSsMessage msg) {
		return Integer.valueOf(msg.systemBytesKey().intValue() & 0xFFFF);
	}
	
	@Override
	public Optional<HsmsSsMessage> send(HsmsSsMessage msg)
			throws SecsSendMessageException, SecsWaitReplyMessageException, SecsException,
			InterruptedException {
		
		final AbstractInnerConnection c = this.getSelectedConnection();
		
		if ( c == null ) {
			
			/* 没有选中连接：这条报文不会被发出去，占位必须在这里释放 */
			releaseSystemBytes(msg);
			
			throw new HsmsSsNotConnectedException(msg);
			
		} else {
			
			try {
				return c.send(msg);
			}
			catch ( SecsWaitReplyMessageException e ) {
				
				notifyLog(new AbstractSecsWaitReplyMessageExceptionLog(e) {
					
					private static final long serialVersionUID = -1896655030432810962L;
				});
				
				throw e;
			}
			catch ( SecsException e ) {
				notifyLog(e);
				throw e;
			}
		}
	}
	
	@Override
	public Optional<SecsMessage> send(int strm, int func, boolean wbit, Secs2 secs2)
			throws SecsSendMessageException, SecsWaitReplyMessageException, SecsException
			, InterruptedException {
		
		HsmsSsMessageType mt = HsmsSsMessageType.DATA;
		byte[] xs = sessionIdBytes.get();
		byte[] sysbytes = systemBytes();
		
		byte[] head = new byte[] {
				xs[0],
				xs[1],
				(byte)strm,
				(byte)func,
				mt.pType(),
				mt.sType(),
				sysbytes[0],
				sysbytes[1],
				sysbytes[2],
				sysbytes[3]
		};
		
		if ( wbit ) {
			/* 位或的结果是 int，直接回写 byte 会触发窄化告警；显式收窄 */
			head[2] = (byte)(head[2] | 0x80);
		}
		
		final HsmsSsMessage msg = new HsmsSsMessage(head, secs2);
		
		bindSystemBytes(msg);
		
		return send(msg).map(m -> (SecsMessage)m);
	}

	@Override
	public Optional<SecsMessage> send(SecsMessage primary, int strm, int func, boolean wbit, Secs2 secs2)
			throws SecsSendMessageException, SecsWaitReplyMessageException, SecsException
			, InterruptedException {
		
		byte[] pri = primary.header10Bytes();
		
		HsmsSsMessageType mt = HsmsSsMessageType.DATA;
		byte[] xs = sessionIdBytes.get();
		
		byte[] head = new byte[] {
				xs[0],
				xs[1],
				(byte)strm,
				(byte)func,
				mt.pType(),
				mt.sType(),
				pri[6],
				pri[7],
				pri[8],
				pri[9]
		};
		
		if ( wbit ) {
			/* 位或的结果是 int，直接回写 byte 会触发窄化告警；显式收窄 */
			head[2] = (byte)(head[2] | 0x80);
		}
		
		return send(createHsmsSsMessage(head, secs2)).map(msg -> (SecsMessage)msg);
	}
	
	@Override
	public HsmsSsMessage createHsmsSsMessage(byte[] header) {
		return createHsmsSsMessage(header, Secs2.empty());
	}
	
	@Override
	public HsmsSsMessage createHsmsSsMessage(byte[] header, Secs2 body) {
		return new HsmsSsMessage(header, body);
	}
	
	@Override
	public HsmsSsMessage createSelectRequest() {
		return createHsmsSsControlPrimaryMessage(HsmsSsMessageType.SELECT_REQ);
	}
	
	@Override
	public HsmsSsMessage createSelectResponse(HsmsSsMessage primary, HsmsSsMessageSelectStatus status) {
		
		HsmsSsMessageType mt = HsmsSsMessageType.SELECT_RSP;
		byte[] pri = primary.header10Bytes();
		
		return createHsmsSsMessage(new byte[] {
				pri[0],
				pri[1],
				(byte)0,
				status.statusCode(),
				mt.pType(),
				mt.sType(),
				pri[6],
				pri[7],
				pri[8],
				pri[9]
		});
	}
	
	@Override
	public HsmsSsMessage createDeselectRequest() {
		return createHsmsSsControlPrimaryMessage(HsmsSsMessageType.DESELECT_REQ);
	}
	
	@Override
	public HsmsSsMessage createDeselectResponse(HsmsSsMessage primary) {
		return createDeselectResponse(primary, (byte)0);
	}
	
	/**
	 * 构造 Deselect.rsp，并指定第 4 字节的状态码。
	 *
	 * <p>E37 定义：0 = 通信已结束（Deselect 成功）；1 = 通信未建立（尚未 Select 或已 Deselect）。
	 * 未选中时收到 Deselect.req 必须回 1，而不是沉默或回 0。</p>
	 *
	 * @param primary 收到的 Deselect.req
	 * @param status 状态码（0 成功 / 1 未建立）
	 * @return 应答
	 */
	protected HsmsSsMessage createDeselectResponse(HsmsSsMessage primary, byte status) {
		
		HsmsSsMessageType mt = HsmsSsMessageType.DESELECT_RSP;
		byte[] pri = primary.header10Bytes();
		
		return createHsmsSsMessage(new byte[] {
				pri[0],
				pri[1],
				(byte)0,
				status,
				mt.pType(),
				mt.sType(),
				pri[6],
				pri[7],
				pri[8],
				pri[9]
		});
	}
	
	@Override
	public HsmsSsMessage createLinktestRequest() {
		return createHsmsSsControlPrimaryMessage(HsmsSsMessageType.LINKTEST_REQ);
	}
	
	@Override
	public HsmsSsMessage createLinktestResponse(HsmsSsMessage primary) {
		
		HsmsSsMessageType mt = HsmsSsMessageType.LINKTEST_RSP;
		byte[] pri = primary.header10Bytes();
		
		return createHsmsSsMessage(new byte[] {
				pri[0],
				pri[1],
				(byte)0,
				(byte)0,
				mt.pType(),
				mt.sType(),
				pri[6],
				pri[7],
				pri[8],
				pri[9]
		});
	}
	
	@Override
	public HsmsSsMessage createRejectRequest(HsmsSsMessage ref, HsmsSsMessageRejectReason reason) {
		
		HsmsSsMessageType mt = HsmsSsMessageType.REJECT_REQ;
		byte[] bs = ref.header10Bytes();
		byte b = reason == HsmsSsMessageRejectReason.NOT_SUPPORT_TYPE_P ? bs[4] : bs[5];
		
		return createHsmsSsMessage(new byte[] {
				bs[0],
				bs[1],
				b,
				reason.reasonCode(),
				mt.pType(),
				mt.sType(),
				bs[6],
				bs[7],
				bs[8],
				bs[9]
		});
	}
	
	@Override
	public HsmsSsMessage createSeparateRequest() {
		return createHsmsSsControlPrimaryMessage(HsmsSsMessageType.SEPARATE_REQ);
	}
	
	private HsmsSsMessage createHsmsSsControlPrimaryMessage(HsmsSsMessageType mt) {
		
		byte[] sysbytes = systemBytes();
		
		final HsmsSsMessage msg = createHsmsSsMessage(new byte[] {
				(byte)0xFF,
				(byte)0xFF,
				(byte)0,
				(byte)0,
				mt.pType(),
				mt.sType(),
				sysbytes[0],
				sysbytes[1],
				sysbytes[2],
				sysbytes[3]
		});
		
		bindSystemBytes(msg);
		
		return msg;
	}
	
	
	private static final long MAX_BUFFER_SIZE = 256L * 256L;
	private static final byte[] emptyBytes = new byte[] {0x0, 0x0, 0x0, 0x0};
	private static final long bodyBufferSize = 1024L;
	
	protected abstract class AbstractInnerConnection {
		
		private final AsynchronousSocketChannel channel;
		private boolean linktestResetted;
		
		/** 出站队列上限：满了说明对端不收，直接失败而不是无限堆积。 */
		private static final int OUTBOUND_QUEUE_CAPACITY = 256;
		
		/** 入队等待上限（毫秒）：超过就判定链路已不可用。 */
		private static final long OUTBOUND_QUEUE_WAIT_MS = 5_000L;
		
		private final BlockingQueue<OutboundFrame> outboundQueue = new ArrayBlockingQueue<>(OUTBOUND_QUEUE_CAPACITY);
		
		private final Thread outboundWriter;
		
		/** 出站写线程的失败原因：非 null 表示链路已不可用，后续写入直接失败。 */
		private volatile Throwable outboundFailure;
		
		protected AbstractInnerConnection(AsynchronousSocketChannel channel) {
			this.channel = channel;
			this.linktestResetted = false;
			
			/* 出站写线程：所有 socket 写都收敛到这条线程（P1-42/P1-43） */
			this.outboundWriter = new Thread(
					this::writeOutboundLoop,
					OUTBOUND_WRITER_THREAD_PREFIX + Integer.toHexString(System.identityHashCode(this)));
			this.outboundWriter.setDaemon(true);
			this.outboundWriter.start();
		}
		
		/** 单连接待分派队列的上限：满时丢最旧，绝不阻塞读线程（否则会把应答也一起卡住）。 */
	private static final int RECV_QUEUE_CAPACITY = 1024;
	
	private final BlockingQueue<HsmsSsMessage> recvMsgQueue = new LinkedBlockingQueue<>(RECV_QUEUE_CAPACITY);
		
		protected HsmsSsMessage takeReceiveMessage() throws InterruptedException {
			return this.recvMsgQueue.take();
		}
		
		protected HsmsSsMessage pollReceiveMessage(ReadOnlyTimeProperty timeout) throws InterruptedException {
			return timeout.poll(this.recvMsgQueue);
		}
		
		private final HsmsSsReplyMessageManager replyMgr = new HsmsSsReplyMessageManager();
		
		protected Optional<HsmsSsMessage> send(HsmsSsMessage msg)
				throws SecsSendMessageException, SecsWaitReplyMessageException,
				SecsException, InterruptedException {
			
			switch ( HsmsSsMessageType.get(msg) ) {
			case SELECT_REQ:
			case DESELECT_REQ:
			case LINKTEST_REQ: {
				/* E37 §7.4：Deselect.req 的发起方同样要等 Deselect.rsp（T6 控制事务），
				   超时按 §9.2 抛 T6 异常断开；原来 DESELECT_REQ 落 default 发完即返回。 */
				
				try {
					this.replyMgr.entry(msg);
					
					this.innerSend(msg);
					
					final HsmsSsMessage r = replyMgr.reply(
							msg,
							hsmsSsConfig().timeout().t6()
							).orElse(null);
					
					if ( r == null ) {
						throw new HsmsSsTimeoutT6Exception(msg);
					} else {
						return Optional.of(r);
					}
				}
				finally {
					this.replyMgr.exit(msg);
					releaseSystemBytes(msg);
				}
				
			/* break; */
			}
			case DATA: {
				
				if ( msg.wbit() ) {
					
					try {
						replyMgr.entry(msg);
						
						this.innerSend(msg);
						
						final HsmsSsMessage r = replyMgr.reply(
								msg,
								hsmsSsConfig().timeout().t3()
								).orElse(null);
						
						if ( r == null ) {
							throw new HsmsSsTimeoutT3Exception(msg);
						} else {
							return Optional.of(r);
						}
					}
				finally {
					replyMgr.exit(msg);
					releaseSystemBytes(msg);
				}
				
			} else {
				
				try {
					this.innerSend(msg);
				}
				finally {
					releaseSystemBytes(msg);
				}
				return Optional.empty();
			}
				
				/* break */
			}
			default: {
				
				try {
					this.innerSend(msg);
				}
				finally {
					releaseSystemBytes(msg);
				}
				return Optional.empty();
			}
			}
		}
		
		protected long prototypeMaxBufferSize() {
			return MAX_BUFFER_SIZE;
		}
		
		/**
		 * 组帧并把这一帧交给出站写线程。
		 *
		 * <p>P1-42/P1-43：socket 写全部收敛到出站写线程。原来写操作在调用线程上执行，
		 * 并用 synchronized(channel) 串行化：一条慢速写会把同一条 socket 上其它发送
		 * 全部堵住（队头阻塞），而读线程在回 S9F7 时会直接卡在 socket 写上，整条链路
		 * 停止收包。现在调用线程只组帧入队，真正的写由出站写线程完成，出站顺序由队列
		 * 的 FIFO 决定。</p>
		 *
		 * @param msg 待发送报文
		 * @throws SecsSendMessageException 编码或写出失败
		 * @throws SecsException 其它协议异常
		 * @throws InterruptedException 等待被中断
		 */
		private void innerSend(HsmsSsMessage msg)
				throws SecsSendMessageException, SecsException,InterruptedException {
			
			try {
				notifyLog(new HsmsSsTrySendMessageLog(msg));
				
				final Secs2BytesPack pack = Secs2BytesPackBuilder.build(1024, msg.secs2());
				
				long len = pack.size() + 10L;
				
				if ((len > 0x00000000FFFFFFFFL) || (len < 10L)) {
					throw new HsmsSsTooBigSendMessageException(msg);
				}
				
				notifyTrySendMessagePassThrough(msg);
				
				long bufferSize = len + 4L;
				
				final List<ByteBuffer> buffers = new ArrayList<>();
				
				if ( bufferSize > this.prototypeMaxBufferSize() ) {
					
					{
						ByteBuffer buffer = ByteBuffer.allocate(14);
						
						buffer.put((byte)(len >> 24));
						buffer.put((byte)(len >> 16));
						buffer.put((byte)(len >>  8));
						buffer.put((byte)(len      ));
						buffer.put(msg.header10Bytes());
						
						((Buffer)buffer).flip();
						buffers.add(buffer);
					}
					
					for (byte[] bs : pack.getBytes()) {
						ByteBuffer buffer = ByteBuffer.allocate(bs.length);
						buffer.put(bs);
						
						((Buffer)buffer).flip();
						buffers.add(buffer);
					}
					
				} else {
					
					ByteBuffer buffer = ByteBuffer.allocate((int)bufferSize);
					
					buffer.put((byte)(len >> 24));
					buffer.put((byte)(len >> 16));
					buffer.put((byte)(len >>  8));
					buffer.put((byte)(len      ));
					buffer.put(msg.header10Bytes());
					
					for (byte[] bs : pack.getBytes()) {
						buffer.put(bs);
					}
					
					((Buffer)buffer).flip();
					buffers.add(buffer);
				}
				
				this.writeOutbound(buffers, msg);
				
				notifyLog(new HsmsSsSendedMessageLog(msg));
			}
			catch ( ExecutionException e ) {
				
				Throwable t = e.getCause();
				
				if ( t instanceof RuntimeException ) {
					throw (RuntimeException)t;
				}
				
				throw new HsmsSsSendMessageException(msg, t);
			}
			catch ( Secs2BuildException | HsmsSsDetectTerminateException e ) {
				throw new HsmsSsSendMessageException(msg, e);
			}
			catch ( Secs2ValueOutOfRangeException e ) {
				/* 值域校验抛的是非受检异常（bytes() 的签名不声明受检异常），
				   而 send() 只承诺 SecsSendMessageException。这里统一包一层，
				   避免“编码失败”以 RuntimeException 穿透调用方。 */
				throw new HsmsSsSendMessageException(msg, e);
			}
		}
		
		/**
		 * 一帧待写出的数据。
		 */
		private static final class OutboundFrame {
			
			private final List<ByteBuffer> buffers;
			
			private final HsmsSsMessage message;
			
			private final CountDownLatch written = new CountDownLatch(1);
			
			private volatile Throwable error;
			
			OutboundFrame(List<ByteBuffer> buffers, HsmsSsMessage message) {
				this.buffers = buffers;
				this.message = message;
			}
			
			void complete(Throwable t) {
				this.error = t;
				this.written.countDown();
			}
			
			boolean await(long timeoutMs) throws InterruptedException {
				return this.written.await(timeoutMs, TimeUnit.MILLISECONDS);
			}
		}
		
		/**
		 * 出站写线程的主体。
		 *
		 * <p>所有 socket 写都收敛到这条线程：调用线程只负责组帧与入队。这样读线程
		 * 不会因为要回一条报文（S9F7）而卡在 socket 写上，多个业务线程之间也不再互相
		 * 抢 channel 锁。</p>
		 */
		private void writeOutboundLoop() {
			
			for ( ;; ) {
				
				final OutboundFrame frame;
				
				try {
					frame = this.outboundQueue.take();
				}
				catch ( InterruptedException e ) {
					Thread.currentThread().interrupt();
					return;
				}
				
				try {
					this.writeFrame(frame);
					notifySendedMessagePassThrough(frame.message);
					frame.complete(null);
				}
				catch ( Throwable t ) {
					this.outboundFailure = t;
					frame.complete(t);
					/* 写失败意味着链路已不可用：把队列里排队的帧一并失败掉，
					   否则调用方会一直等到超时才拿到失败。 */
					this.failOutboundFrames(t);
					return;
				}
			}
		}
		
		/** 出站写线程失败后，队列里排队的帧一并失败。 */
		private void failOutboundFrames(Throwable cause) {
			
			OutboundFrame frame;
			
			while ( (frame = this.outboundQueue.poll()) != null ) {
				frame.complete(cause);
			}
		}
		
		/**
		 * 把一帧交给出站写线程，并等待写完。
		 *
		 * <p>等待是为了保留 send() 的同步语义：写失败必须以 SecsSendMessageException
		 * 的形式回到调用方，而不是悄悄丢掉一条消息。</p>
		 *
		 * @param buffers 帧内容
		 * @param msg 对应报文（写成功后用于透传通知）
		 * @throws ExecutionException 写失败
		 * @throws HsmsSsDetectTerminateException 写超时或链路终止
		 * @throws InterruptedException 等待被中断
		 */
		private void writeOutbound(List<ByteBuffer> buffers, HsmsSsMessage msg)
				throws ExecutionException, HsmsSsDetectTerminateException, InterruptedException {
			
			final Throwable failure = this.outboundFailure;
			
			if ( failure != null ) {
				/* 出站写线程已经死了：链路不可用，不必再等一个写超时 */
				throw new HsmsSsDetectTerminateException("outbound writer is dead: " + failure);
			}
			
			final OutboundFrame frame = new OutboundFrame(buffers, msg);
			
			if ( ! this.outboundQueue.offer(frame, OUTBOUND_QUEUE_WAIT_MS, TimeUnit.MILLISECONDS) ) {
				throw new HsmsSsDetectTerminateException(
						"outbound queue is full: " + OUTBOUND_QUEUE_CAPACITY);
			}
			
			final long timeoutMs = this.writeTimeoutMs() + OUTBOUND_QUEUE_WAIT_MS;
			
			if ( ! frame.await(timeoutMs) ) {
				throw new HsmsSsDetectTerminateException("write timeout: " + this.writeTimeoutMs() + " ms");
			}
			
			final Throwable t = frame.error;
			
			if ( t != null ) {
				
				if ( t instanceof HsmsSsDetectTerminateException ) {
					throw (HsmsSsDetectTerminateException)t;
				}
				
				if ( t instanceof ExecutionException ) {
					throw (ExecutionException)t;
				}
				
				throw new ExecutionException(t);
			}
		}
		
		/** 单次写超时（毫秒）：对端停止读取时不能把写线程永久占住。 */
		private long writeTimeoutMs() {
			return Math.max(1000L,
					(long)(AbstractHsmsSsCommunicator.this.hsmsSsConfig().timeout().t6().floatValue() * 1000.0F));
		}
		
		/** 写出一帧：整帧要么写完、要么失败，不与其它帧交错。 */
		private void writeFrame(OutboundFrame frame)
				throws ExecutionException, HsmsSsDetectTerminateException, InterruptedException {
			
			AbstractHsmsSsCommunicator.this.recordOutboundWrite();
			
			for ( ByteBuffer buffer : frame.buffers ) {
				writeBuffer(buffer);
			}
		}
		
		private void writeBuffer(ByteBuffer buffer)
				throws ExecutionException, HsmsSsDetectTerminateException, InterruptedException {
			
			/* 写超时：对端停止读取（TCP 零窗口）时 channel.write 的 future 永远不完成，
			   发送线程会被永久占住。用 T6（控制事务超时，默认 5 秒）作为单次写上限，
			   超时按终止异常断链——这比"永远不返回"更接近现场期望。
			   这里不再需要 synchronized(channel)：写只发生在出站写线程上。 */
			final long writeTimeoutMs = this.writeTimeoutMs();
			
			while ( buffer.hasRemaining() ) {
				
				final Future<Integer> f = this.channel.write(buffer);
				
				try {
					int w = f.get(writeTimeoutMs, TimeUnit.MILLISECONDS).intValue();
					
					if ( w <= 0 ) {
						throw new HsmsSsDetectTerminateException();
					}
				}
				catch ( TimeoutException e ) {
					f.cancel(true);
					throw new HsmsSsDetectTerminateException("write timeout: " + writeTimeoutMs + " ms");
				}
				catch ( InterruptedException e ) {
					f.cancel(true);
					throw e;
				}
			}
		}
		
		/**
		 * 停掉出站写线程：连接结束时调用，否则线程会一直阻塞在队列上。
		 */
		protected void shutdownOutbound() {
			this.outboundWriter.interrupt();
		}
		
		/**
		 * 对「头合法但 body 解不开」的 primary 回 S9F7（Illegal Data，E5）。
	 *
	 * <p>只对<b>奇数 function、非 S9、且本连接是当前选中连接</b>时回应：
	 * secondary 不该被应答；S9 互答会死循环；非选中连接的 send 会跑到别的链路上。</p>
	 *
	 * @param header10 已完整读到的 10 字节头
	 */
	private void replyIllegalData(byte[] header10) {
		final HsmsSsMessage broken = createHsmsSsMessage(header10, Secs2.empty());
		final int stream = broken.getStream();
		final int function = broken.getFunction();
		if ( stream <= 0 || stream == 9 ) {
			return;
		}
		if ( (function % 2) == 0 ) {
			return;
		}
		if ( getSelectedConnection() != this ) {
			return;
		}
			/* P1-43：S9F7 的应答不能占用读线程。
			   读线程是唯一在收包的线程：在这里同步发应答，等于把读线程堵在 socket
			   写上——对端不收数据时，一帧应答就能让整条链路停止收包。这里把应答交给
			   独立线程，真正的 socket 写再由出站写线程完成。 */
			try {
				executorService().execute(() -> {
					try {
						gem().s9f7(broken);
					}
					catch ( InterruptedException e ) {
						Thread.currentThread().interrupt();
						notifyLog(e);
					}
					catch ( Exception e ) {
						notifyLog(e);
					}
				});
			}
			catch ( RejectedExecutionException e ) {
				/* 通信器正在关闭：已经没有线程可以发这条应答了 */
				notifyLog(e);
			}
		}
		
		
		protected void reading() throws InterruptedException {
			
			final ByteBuffer lenBf = ByteBuffer.allocate(8);
			final ByteBuffer headBf = ByteBuffer.allocate(10);
			final byte[] headbs = new byte[10];
			final List<byte[]> bodybss = new ArrayList<>();

			try {
				
				for ( ;; ) {
					
					((Buffer)lenBf).clear();
					((Buffer)headBf).clear();
					bodybss.clear();
					
				lenBf.put(emptyBytes);
				
				/* the first read of a new message waits for the peer's next
				 * frame: that is inter-message idle, not an inter-character
				 * gap, so T8 must not police it (SEMI E37). A pre-select
				 * silent peer is dropped by T7 instead; close() completes a
				 * pending read with AsynchronousCloseException, so this
				 * cannot hang forever. */
				readToBuffer(channel, lenBf, false);
				
				while ( lenBf.hasRemaining() ) {
					readToBuffer(channel, lenBf);
				}
				
				while ( headBf.hasRemaining() ) {
					readToBuffer(channel, headBf);
				}
				
				((Buffer)lenBf).flip();
				long len = lenBf.getLong() - 10L;
				
				if ( len < 0L ) {
					
					/* Short frame: the declared length is less than the 10-bytes header.
					 * The 10-bytes header has already been consumed, so the stream position
					 * is lost: continuing would reinterpret the next frame's bytes as a
					 * length and never re-synchronize. Terminate like the too-long case. */
					throw new HsmsSsDetectTerminateException(
							"short frame: length=" + (len + 10L));
				}
				
				if ( len > hsmsSsConfig().maxMessageBytes().longValue() ) {
					
					/* Refuse before reading the body: a forged huge length would
					 * exhaust the heap. Terminate the connection, because the
					 * stream position cannot be re-synchronized. */
					throw new HsmsSsDetectTerminateException(
							"too long message: " + len + " bytes");
				}
				
				this.resetLinktesting();
					
					while ( len > 0L ) {
						
						final ByteBuffer buffer = ByteBuffer.allocate(
								(int)((len > bodyBufferSize) ? bodyBufferSize : len)); 
						
						len -= bodyBufferSize;
						
						while ( buffer.hasRemaining() ) {
							readToBuffer(channel, buffer);
						}
						
						this.resetLinktesting();
						
						((Buffer)buffer).flip();
						byte[] bs = new byte[buffer.remaining()];
						buffer.get(bs);
						
						bodybss.add(bs);
					}
					
					((Buffer)headBf).flip();
					headBf.get(headbs);
					
					try {
						HsmsSsMessage msg = new HsmsSsMessage(
								headbs,
								Secs2BytesParser.getInstance().parse(bodybss));
						
						notifyReceiveMessagePassThrough(msg);
						notifyLog(new HsmsSsReceiveMessageLog(msg));
						
						HsmsSsMessage r = replyMgr.put(msg).orElse(null);
						if ( r != null ) {
							/* 有界 + 丢最旧：无界队列在对端刷报文而消费端变慢时会吃光堆；
							   用 put 阻塞读线程又会把 W 位的应答一起卡死（自锁）。 */
							if ( ! this.recvMsgQueue.offer(r) ) {
								this.recvMsgQueue.poll();
								this.recvMsgQueue.offer(r);
							}
						}
					}
					catch ( Secs2Exception e ) {
						notifyLog(e);

					/* E5：Stream/Function 可识别但数据无法解析 → S9F7（Illegal Data）。
					   只记日志的话这条报文既不进队列也没有否定应答，主机只能等 T3 超时，
					   无法区分"设备坏了"与"自己发的数据有问题"。 */
					replyIllegalData(headbs);
					}
				}
			}
			catch ( HsmsSsDetectTerminateException | HsmsSsTimeoutT8Exception e ) {
				notifyLog(e);
			}
			catch ( ExecutionException e ) {
				
				Throwable t = e.getCause();
				
				if ( t instanceof RuntimeException ) {
					throw (RuntimeException)t;
				}
				
				notifyLog(t);
			}
		}
		
		private int readToBuffer(AsynchronousSocketChannel channel, ByteBuffer buffer)
				throws HsmsSsDetectTerminateException, HsmsSsTimeoutT8Exception, ExecutionException, InterruptedException {
			
			return readToBuffer(channel, buffer, true);
		}
		
		private int readToBuffer(AsynchronousSocketChannel channel, ByteBuffer buffer, boolean detectT8Timeout)
				throws HsmsSsDetectTerminateException, HsmsSsTimeoutT8Exception, ExecutionException, InterruptedException {
			
			final Future<Integer> f = channel.read(buffer);
			
			try {
				
				int r;
				
				if ( detectT8Timeout ) {
					
					/* T8 (inter-character timeout) covers every read of a
					 * message once the message has started: a peer that
					 * stalls mid-frame cannot occupy the reading thread
					 * forever. */
					try {
						r = hsmsSsConfig().timeout().t8().future(f).intValue();
					}
					catch ( TimeoutException e ) {
						throw new HsmsSsTimeoutT8Exception(e);
					}
					
				} else {
					
					/* inter-message idle: wait indefinitely for the next
					 * frame (see the call site) */
					r = f.get().intValue();
				}
				
				if ( r < 0 ) {
					throw new HsmsSsDetectTerminateException();
				}
				
				return r;
			}
			catch ( InterruptedException e ) {
				f.cancel(true);
				throw e;
			}
		}
		
		private final Object syncLinktesting = new Object();
		
		protected void linktesting() throws InterruptedException {
			
			final ReadOnlyTimeProperty tpLinktest = hsmsSsConfig().linktest();
			
			final PropertyChangeListener<Number> lstnr = (Number n) -> {
				synchronized ( this.syncLinktesting ) {
					this.linktestResetted = true;
					this.syncLinktesting.notifyAll();
				}
			};
			
			try {
				
				tpLinktest.addChangeListener(lstnr);
				
				for ( ;; ) {
					
					synchronized ( this.syncLinktesting ) {
						
						if ( tpLinktest.geZero() ) {
							tpLinktest.wait(this.syncLinktesting);
						} else {
							this.syncLinktesting.wait();
						}
						
						if ( this.linktestResetted ) {
							this.linktestResetted = false;
							continue;
						}
					}
					
					if ( this.send(AbstractHsmsSsCommunicator.this.createLinktestRequest())
							.map(HsmsSsMessageType::get)
							.filter(t -> t == HsmsSsMessageType.LINKTEST_RSP)
							.isPresent()) {
						
						continue;
						
					} else {
						
						return;
					}
				}
			}
			catch ( SecsException e ) {
				notifyLog(e);
				return;
			}
			finally {
				tpLinktest.removeChangeListener(lstnr);
			}
		}
		
		private void resetLinktesting() {
			synchronized ( this.syncLinktesting ) {
				this.linktestResetted = true;
				/* 必须唤醒：链路测试的语义是「收到报文就重新计时」。只置标志的话，
				   正在 wait(period) 的线程要等满整个周期才会看到它——周期配得长
				   （如 60s）时 linktest 会在明明有流量的链路上照样发出去。 */
				this.syncLinktesting.notifyAll();
			}
		}
		
	}
	
}
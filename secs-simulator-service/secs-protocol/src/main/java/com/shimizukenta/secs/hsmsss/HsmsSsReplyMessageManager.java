package com.shimizukenta.secs.hsmsss;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

import com.shimizukenta.secs.ReadOnlyTimeProperty;

/**
 * 在途事务的应答登记表。
 *
 * <p>SystemBytes 的低 16 位是 16 位计数器，回绕后必然重用：同一个 key 上可能同时
 * 挂着多条在途事务。原来的实现一个 key 只存一条 Pack，后登记的事务会把先登记的
 * 顶掉——先登记的那条从此再也收不到应答（白等一个 T3），而后登记的那条会拿到
 * 先前那条的应答，两条事务的应答互相串台。</p>
 *
 * <p>现在一个 key 存一个 Pack 列表：每条事务保留自己的 Pack；应答按登记顺序投给
 * 第一条「类型匹配且还没收到应答」的 Pack，与对端的应答顺序一致。</p>
 */
public class HsmsSsReplyMessageManager {
	
	private final Map<Integer, List<Pack>> packMap = new HashMap<>();
	
	public HsmsSsReplyMessageManager() {
		/* Nothing */
	}
	
	public void clear() {
		synchronized ( this ) {
			this.packMap.clear();
		}
	}
	
	/**
	 * 登记一条在途事务。
	 *
	 * <p>同一个 SystemBytes 上可以并存多条事务：各自登记各自的 Pack，互不覆盖。</p>
	 *
	 * @param primaryMsg 主报文
	 */
	public void entry(HsmsSsMessage primaryMsg) {
		synchronized ( this ) {
			this.packMap
					.computeIfAbsent(primaryMsg.systemBytesKey(), k -> new ArrayList<>())
					.add(Pack.of(primaryMsg));
		}
	}
	
	/**
	 * 注销一条在途事务。
	 *
	 * <p>只删除自己登记的那一条：SystemBytes 只有 16 位、回绕后两个在途事务会同 key，
	 * 按 key 直接删会把别人的 Pack 删掉，让那条事务白等一个 T3。</p>
	 *
	 * @param primaryMsg 主报文
	 */
	public void exit(HsmsSsMessage primaryMsg) {
		synchronized ( this ) {
			final Integer key = primaryMsg.systemBytesKey();
			final List<Pack> packs = this.packMap.get(key);
			
			if ( packs == null ) {
				return;
			}
			
			packs.removeIf(p -> p.belongsTo(primaryMsg));
			
			if ( packs.isEmpty() ) {
				this.packMap.remove(key);
			}
		}
	}
	
	/**
	 * 找到这条主报文自己登记的 Pack。
	 *
	 * <p>同一个 key 上可能有多条事务，只有引用比对才能确定是哪一条；引用比对失败
	 * 时退回到「该 key 下唯一一条」的兼容分支。</p>
	 *
	 * @param msg 主报文
	 * @return 找到返回该 Pack；找不到返回 {@code null}
	 */
	private Pack getPack(HsmsSsMessage msg) {
		synchronized ( this ) {
			final List<Pack> packs = this.packMap.get(msg.systemBytesKey());
			
			if ( packs == null ) {
				return null;
			}
			
			for ( Pack p : packs ) {
				if ( p.belongsTo(msg) ) {
					return p;
				}
			}
			
			if ( packs.size() == 1 ) {
				return packs.get(0);
			}
			
			return null;
		}
	}
	
	/**
	 * 找到应当接收这条应答的 Pack。
	 *
	 * <p>同一 key 上可能有多条在途事务：按登记顺序找第一条「类型匹配且还没收到
	 * 应答」的。先登记的先收应答，与对端的应答顺序一致。</p>
	 *
	 * @param msg 收到的报文
	 * @return 找到返回该 Pack；找不到返回 {@code null}
	 */
	private Pack findReplyPack(HsmsSsMessage msg) {
		synchronized ( this ) {
			final List<Pack> packs = this.packMap.get(msg.systemBytesKey());
			
			if ( packs == null ) {
				return null;
			}
			
			for ( Pack p : packs ) {
				if ( p.matches(msg) && ! p.hasReply() ) {
					return p;
				}
			}
			
			return null;
		}
	}
	
	public Optional<HsmsSsMessage> reply(HsmsSsMessage primaryMsg, long timeout, TimeUnit unit) throws InterruptedException {
			
		final Pack p = getPack(primaryMsg);
		
		if ( p != null ) {
			
			synchronized ( p ) {
				
				{
					HsmsSsMessage r = p.replyMsg();
					if ( r != null ) {
						return Optional.of(r);
					}
				}
				
				unit.timedWait(p, timeout);
				
				{
					HsmsSsMessage r = p.replyMsg();
					if ( r != null ) {
						return Optional.of(r);
					}
				}
			}
		}
		
		return Optional.empty();
	}
	
	public Optional<HsmsSsMessage> reply(HsmsSsMessage primaryMsg, ReadOnlyTimeProperty timeout) throws InterruptedException {
		return this.reply(primaryMsg, timeout.getMilliSeconds(), TimeUnit.MILLISECONDS);
	}
	
	/**
	 * Return {@code Optional.empty()} if has primaryMsg, otherwise Optional has value.
	 * 
	 * @param msg
	 * @return Return {@code Optional.empty()} if has primaryMsg, otherwise Optional has value
	 */
	public Optional<HsmsSsMessage> put(HsmsSsMessage msg) {
		
		/* 只有 secondary（偶数 function）能当应答消费。SystemBytes 只有 4 字节且由
		   发送端自增，和我们等待中的 W 位请求撞号完全可能；碰撞时只比 key 会
		   把主机的 primary 当成"应答"吞掉。控制帧 getStream()/getFunction() 为 -1，
		   不属于 secondary，直接走原路径。 */
		if ( msg.getStream() >= 0 && msg.getFunction() >= 0 && (msg.getFunction() % 2) != 0 ) {
			return Optional.of(msg);
		}
		
		final Pack p = findReplyPack(msg);
		
		if ( p == null ) {
			
			return Optional.of(msg);
			
		} else {
			
			synchronized ( p ) {
				
				if ( p.hasReply() ) {
					/* 同一 key 上的另一条事务刚好抢走了这条应答：不能再消费，
					   交给接收路径，否则这条报文会凭空消失。 */
					return Optional.of(msg);
				}
				
				p.putReplyMsg(msg);
				p.notifyAll();
				
				return Optional.empty();
			}
		}
	}
	
	private static class Pack {
		
		/** 登记这条 Pack 的主报文；exit 用它做引用比对。 */
		private final HsmsSsMessage primary;
		
		/** 控制帧（SELECT/LINKTEST…）没有 stream/function，按 SystemBytes + 期望应答 SType 匹配。 */
		private final boolean control;
		
		/** 控制事务期望的应答类型（SELECT_REQ→SELECT_RSP…）；数据事务为 null。 */
		private final HsmsSsMessageType replyType;

		private final int stream;
		
		/** 期望的应答 function（primary + 1）。 */
		private final int function;
		
		private HsmsSsMessage replyMsg;
		
		static Pack of(HsmsSsMessage primary) {
			final int stream = primary.getStream();
			final int function = primary.getFunction();
			if ( stream < 0 || function < 0 ) {
				/* E37 §7.2/§7.4/§7.5：控制事务的应答类型由请求 SType 决定
				   （SELECT_REQ→SELECT_RSP、DESELECT_REQ→DESELECT_RSP、LINKTEST_REQ→LINKTEST_RSP），
				   登记期望类型供 matches 校验；其他 SType 无应答，置 null 不匹配任何消息。 */
				HsmsSsMessageType t = null;
				switch ( HsmsSsMessageType.get(primary) ) {
				case SELECT_REQ: {
					t = HsmsSsMessageType.SELECT_RSP;
					break;
				}
				case DESELECT_REQ: {
					t = HsmsSsMessageType.DESELECT_RSP;
					break;
				}
				case LINKTEST_REQ: {
					t = HsmsSsMessageType.LINKTEST_RSP;
					break;
				}
				default: {
					break;
				}
				}
				return new Pack(primary, true, -1, -1, t);
			}
			return new Pack(primary, false, stream, function + 1, null);
		}
		
		boolean belongsTo(HsmsSsMessage msg) {
			return this.primary == msg;
		}
		
		private Pack(HsmsSsMessage primary, boolean control, int stream, int function, HsmsSsMessageType replyType) {
			this.primary = primary;
			this.control = control;
			this.stream = stream;
			this.function = function;
			this.replyType = replyType;
			this.replyMsg = null;
		}
		
		public boolean matches(HsmsSsMessage msg) {
			if ( this.control ) {
				/* E37 §8.1.4.6：SystemBytes 相同还须"对应"成立——应答 SType 必须与
				   请求配对，否则撞号的偶数 function 数据帧会被当成控制应答吞掉
				   （原来恒 true）。 */
				return this.replyType != null && HsmsSsMessageType.get(msg) == this.replyType;
			}
			return msg.getStream() == this.stream && msg.getFunction() == this.function;
		}
		
		/** 是否已经收到过应答：同 key 的多条事务按此决定应答的归属。 */
		public boolean hasReply() {
			synchronized ( this ) {
				return this.replyMsg != null;
			}
		}
		
		public void putReplyMsg(HsmsSsMessage msg) {
			synchronized ( this ) {
				this.replyMsg = msg;
				this.notifyAll();
			}
		}
		
		public HsmsSsMessage replyMsg() {
			synchronized ( this ) {
				return this.replyMsg;
			}
		}
	}
}

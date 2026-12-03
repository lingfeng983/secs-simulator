package com.shimizukenta.secs;

/**
 * Getter, Value-Change-Observer.
 * 
 * @author kenta-shimizu
 *
 * @param <T>
 */
public interface ReadOnlyProperty<T> {
	
	/**
	 * value getter.
	 * 
	 * @return value
	 */
	public T get();
	
	/**
	 * Add Value-Change-Listener
	 * 
	 * @param listener
	 * @return true if success
	 */
	public boolean addChangeListener(PropertyChangeListener<? super T> listener);
	
	/**
	 * Remove Value-Change-Listener.
	 * 
	 * @param listener
	 * @return true if success
	 */
	public boolean removeChangeListener(PropertyChangeListener<? super T> listener);
	
	/**
	 * Wait until {@code (Objects.equals(changedValue, v) == true)}.
	 * 
	 * <p>
	 * Blocking-method.<br />
	 * Blocking until {@code (Objects.equals(changedValue, v) == true)}
	 * </p>
	 * 
	 * @param v
	 * @throws InterruptedException
	 */
	public void waitUntil(T v) throws InterruptedException;
	
	/**
	 * Wait until {@code (Objects.equals(changedValue, v) == true)}, with timeout.
	 * 
	 * <p>
	 * Blocking-method.<br />
	 * Blocking until {@code (Objects.equals(changedValue, v) == true)} or timeout.
	 * </p>
	 * 
	 * <p>
	 * <b>为什么要有带超时的形态</b>：无参版本是"无限等"。调用方（例如主机模拟器
	 * 建链）必须在对端不可达时有个确定的终点，否则等待线程永远挂着——线程不释放、
	 * 句柄不回收，重连退避每轮再漏一条。这里按<b>截止时刻</b>循环等待（不是一次
	 * {@code wait(timeout)}）：中途被 {@code notifyAll} 唤醒后仍要按剩余时间继续等，
	 * 否则一次无关的唤醒就会把长等待提前判成超时。
	 * </p>
	 * 
	 * @param v         目标值
	 * @param timeoutMs 超时毫秒；小于等于 0 表示只检查一次当前值
	 * @return 超时前达到目标值返回 {@code true}；超时返回 {@code false}
	 * @throws InterruptedException 等待被中断
	 */
	public boolean waitUntil(T v, long timeoutMs) throws InterruptedException;
	
	/**
	 * Wait until {@code (Objects.equals(changedValue, v) == false)}.
	 * 
	 * Blocking-method.<br />
	 * Blocking until {@code (Objects.equals(changedValue, v) == false)}
	 * 
	 * @param v
	 * @throws InterruptedException
	 */
	public void waitUntilNot(T v) throws InterruptedException;
	
}

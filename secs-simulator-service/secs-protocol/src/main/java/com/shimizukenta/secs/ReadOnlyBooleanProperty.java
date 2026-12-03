package com.shimizukenta.secs;

/**
 * Boolean getter.
 * 
 * @author kenta-shimizu
 *
 */
public interface ReadOnlyBooleanProperty extends ReadOnlyProperty<Boolean> {
	
	/**
	 * getter
	 * 
	 * @return get().booleanValue()
	 */
	public boolean booleanValue();
	
	/**
	 * Waiting until True.
	 * 
	 * <p>
	 * Blocking-method.<br />
	 * Waiting until {@code get().booleanValue() == true}.
	 * </p>
	 * 
	 * @throws InterruptedException
	 */
	public void waitUntilTrue() throws InterruptedException;
	/**
	 * Waiting until True, with timeout.
	 * 
	 * <p>
	 * Blocking-method.<br />
	 * Waiting until {@code get().booleanValue() == true}, bounded by a deadline.
	 * </p>
	 * 
	 * @param timeoutMs timeout in milliseconds
	 * @return {@code true} if it became true before the deadline; {@code false} on timeout
	 * @throws InterruptedException if interrupted while waiting
	 */
	public boolean waitUntilTrue(long timeoutMs) throws InterruptedException;
		
	/**
	 * Waiting until False.
	 * 
	 * <p>
	 * Blocking-method.<br />
	 * Waiting until {@code get().booleanValue() == false}.
	 * </p>
	 * 
	 * @throws InterruptedException
	 */
	public void waitUntilFalse() throws InterruptedException;
	
}

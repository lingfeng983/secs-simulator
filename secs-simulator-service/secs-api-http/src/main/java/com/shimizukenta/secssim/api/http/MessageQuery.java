package com.shimizukenta.secssim.api.http;

/**
 * 报文历史查询条件。
 *
 * <p>把「按哪个对象查、查哪一段、怎么翻页」收成一个值对象：HTTP 层只负责解析与校验，
 * 运行时层照着它去查内存环（{@code history=false}）或磁盘上的对象日志
 * （{@code history=true}）。</p>
 *
 * @param sessionId   设备会话 id；空串表示不按设备过滤
 * @param hostId      主机实例 id；空串表示不按主机过滤
 * @param perspective 视角（{@code device}/{@code host}）；空串表示不过滤
 * @param direction   {@code in} / {@code out}；空串表示不过滤
 * @param beforeMs    时间游标（只取更早的记录）；0 表示不限
 * @param beforeSeq   同毫秒内的次序号游标；0 表示不限
 * @param stream      只取这个 Stream；null 表示不过滤
 * @param function    只取这个 Function；null 表示不过滤
 * @param limit       最多返回条数
 * @param history     {@code true} 表示回读磁盘上的对象日志（可翻到内存环之外）
 */
public record MessageQuery(String sessionId, String hostId, String perspective, String direction,
                           long beforeMs, long beforeSeq, Integer stream, Integer function,
                           int limit, boolean history) {

    /** 归一化：空值统一成空串，避免下游到处判 null。 */
    public MessageQuery {
        sessionId = sessionId == null ? "" : sessionId.trim();
        hostId = hostId == null ? "" : hostId.trim();
        perspective = perspective == null ? "" : perspective.trim();
        direction = direction == null ? "" : direction.trim();
    }
}

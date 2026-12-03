package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.app.session.HostReportTable;
import com.shimizukenta.secs.SecsMessage;
import com.shimizukenta.secs.secs1.Secs1Message;
import com.shimizukenta.secs.secs2.Secs2;
import com.shimizukenta.secs.secs2.Secs2Builder;

/**
 * P1-4：S2F33 / S2F35 的主机定义必须"全有或全无"。
 *
 * <p>以前是边解析边写表：批次里第 2 条坏了，回 DRACK=1 的同时第 1 条已经生效。
 * 主机收到 DRACK=1 只能认为"整批都没收下"，可设备里那条报告已经在跑，
 * 于是主机的事件带着一条自己从没定义过的报告发出去——现场表现是
 * "设备说没收到，主机那边却有数据"，两边对不上账。</p>
 *
 * <p>这与同文件里 S2F15 刻意选择的"整批不生效"语义是同一套约定。</p>
 */
class HostReportAtomicApplyTest {

    @Test
    void defineReportWithOneBadEntryAppliesNothing() throws Exception {
        HostReportTable table = new HostReportTable();
        HostCommandHandler handler = handler(table);
        List<Integer> acks = new ArrayList<>();
        handler.replySink((primary, stream, function, body) -> acks.add(ackCode(body)));

        Secs2Builder b = Secs2.getBuilder();
        /* 标准形状 L[2]{DATAID, L[n]{L[2]{U4 RPTID, L[m] VID}}}；第 2 条的 VID 不是整数 */
        Secs2 body = b.list(
                b.uint4(0),
                b.list(
                        b.list(b.uint4(1), b.list(b.uint4(100))),
                        b.list(b.uint4(2), b.list(b.ascii("bad")))));

        handler.handleDefineReport(primary(2, 33, body));

        assertEquals(List.of(1), acks, "DRACK=1（整批不生效）");
        assertEquals(0, table.reportCount(), "一条坏的就不能落表：前面那条也不能生效");
        assertEquals(0, table.definedRptids().size(), "表里必须还是空的");
    }

    @Test
    void linkEventReportWithOneBadEntryAppliesNothing() throws Exception {
        HostReportTable table = new HostReportTable();
        HostCommandHandler handler = handler(table);
        List<Integer> acks = new ArrayList<>();
        handler.replySink((primary, stream, function, body) -> acks.add(ackCode(body)));

        Secs2Builder b = Secs2.getBuilder();
        Secs2 body = b.list(
                b.uint4(0),
                b.list(
                        b.list(b.uint4(1001), b.list(b.uint4(1))),
                        b.list(b.uint4(1002), b.list(b.ascii("bad")))));

        handler.handleLinkEventReport(primary(2, 35, body));

        assertEquals(List.of(1), acks, "DRACK=1（整批不生效）");
        assertEquals(0, table.linkCount(), "一条坏的就不能落表：前面那条链接也不能生效");
    }

    @Test
    void aFullyValidBatchIsApplied() throws Exception {
        HostReportTable table = new HostReportTable();
        HostCommandHandler handler = handler(table);
        List<Integer> acks = new ArrayList<>();
        handler.replySink((primary, stream, function, body) -> acks.add(ackCode(body)));

        Secs2Builder b = Secs2.getBuilder();
        Secs2 body = b.list(
                b.uint4(0),
                b.list(
                        b.list(b.uint4(1), b.list(b.uint4(100))),
                        b.list(b.uint4(2), b.list(b.uint4(200)))));

        handler.handleDefineReport(primary(2, 33, body));

        assertEquals(List.of(0), acks, "DRACK=0");
        assertEquals(2, table.reportCount(), "整批合法就要整批生效");
        assertEquals(List.of(100), table.svidsOf(1).orElseThrow(), "报告 1 的 VID 列表");
    }

    /* ---------- helpers ---------- */

    /**
     * 取应答里的确认码（DRACK / LRACK）。
     *
     * <p>{@code getByte} 抛受检异常，而回话出口不声明异常，所以在这里就地消化。</p>
     *
     * @param body 应答报文体
     * @return 确认码；取不到返回 {@code -1}
     */
    private static int ackCode(Secs2 body) {
        try {
            return body.getByte(0) & 0xFF;
        } catch (Exception e) {
            return -1;
        }
    }

    private static HostCommandHandler handler(HostReportTable table) {
        HostCommandHandler handler = new HostCommandHandler(Map.of(), table, null, null);
        handler.errorSink(e -> { });
        return handler;
    }

    /** 造一条 primary 报文（SECS-I 头 10 字节：设备号 / 流 / 功能 / SystemBytes）。 */
    private static SecsMessage primary(int stream, int function, Secs2 body) {
        byte[] head = new byte[10];
        head[0] = 0x00;
        head[1] = 0x01;
        head[2] = (byte) stream;
        head[3] = (byte) function;
        head[9] = 0x01;
        return new Secs1Message(head, body);
    }
}

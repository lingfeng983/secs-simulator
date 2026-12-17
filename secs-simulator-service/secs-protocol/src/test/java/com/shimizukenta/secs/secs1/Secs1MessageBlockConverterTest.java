package com.shimizukenta.secs.secs1;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.shimizukenta.secs.secs2.Secs2;

/**
 * SECS-I 报文与 244 字节分块之间的转换回归（E4 线路层关键路径）。
 */
class Secs1MessageBlockConverterTest {

    /** 10 字节 SECS-I 头：Device-ID / Stream+W / Function / 系统字节。 */
    private static byte[] header(int deviceId, int stream, boolean wbit, int function, int systemBytes) {
        return new byte[] {
                (byte) ((deviceId >> 8) & 0x7F),
                (byte) (deviceId & 0xFF),
                (byte) ((wbit ? 0x80 : 0) | (stream & 0x7F)),
                (byte) (function & 0xFF),
                0, 0,
                (byte) (systemBytes >> 24),
                (byte) (systemBytes >> 16),
                (byte) (systemBytes >> 8),
                (byte) systemBytes,
        };
    }

    @Test
    @DisplayName("小报文编成单个块：校验和正确、E-bit 置位、往返还原")
    void singleBlockRoundTrip() throws Exception {
        Secs1Message message = new Secs1Message(header(0x1234, 1, true, 3, 0x01020304),
                Secs2.list(Secs2.ascii("PING")));

        List<Secs1MessageBlock> blocks = Secs1MessageBlockConverter.toBlocks(message);

        assertEquals(1, blocks.size());
        Secs1MessageBlock block = blocks.get(0);
        assertTrue(block.sumCheck(), "块校验和必须正确");
        assertTrue(block.ebit(), "最后一块 E-bit 必须置位");
        assertTrue(block.isFirst());
        assertEquals(0x1234, block.deviceId());
        assertEquals(0x01020304, block.systemBytesKey());

        Secs1Message parsed = Secs1MessageBlockConverter.toSecs1Message(blocks);
        assertEquals(1, parsed.getStream());
        assertEquals(3, parsed.getFunction());
        assertTrue(parsed.wbit());
        assertEquals(0x1234, parsed.deviceId());
        assertEquals("PING", parsed.secs2().get(0).getAscii());
    }

    @Test
    @DisplayName("超过 244 字节的正文拆成多块：只有末块 E-bit=1，块号递增，往返一致")
    void multiBlockSplitAndReassemble() throws Exception {
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < 600; ++i) {
            text.append((char) ('A' + (i % 26)));
        }
        Secs1Message message = new Secs1Message(header(0x0ABC, 6, false, 11, 0x11223344),
                Secs2.list(Secs2.ascii(text.toString())));

        List<Secs1MessageBlock> blocks = Secs1MessageBlockConverter.toBlocks(message);

        assertTrue(blocks.size() > 1, "正文超过单块上限必须拆块");
        for (int i = 0; i < blocks.size(); ++i) {
            Secs1MessageBlock block = blocks.get(i);
            assertTrue(block.sumCheck(), "第 " + i + " 块校验和错误");
            assertEquals(0x0ABC, block.deviceId());
            assertEquals(i + 1, block.blockNumber());
            assertEquals(0x11223344, block.systemBytesKey());
            assertEquals(i == blocks.size() - 1, block.ebit(),
                    "只有最后一块 E-bit 置位（第 " + i + " 块）");
        }
        assertTrue(blocks.get(0).isFirst());

        Secs1Message parsed = Secs1MessageBlockConverter.toSecs1Message(blocks);
        assertEquals(6, parsed.getStream());
        assertEquals(11, parsed.getFunction());
        assertFalse(parsed.wbit());
        assertEquals(text.toString(), parsed.secs2().get(0).getAscii());
    }

    @Test
    @DisplayName("块正文被改一个字节后 sumCheck 必须返回 false")
    void corruptedBlockFailsChecksum() throws Exception {
        Secs1Message message = new Secs1Message(header(1, 1, false, 1, 1), Secs2.list(Secs2.ascii("DATA")));
        List<Secs1MessageBlock> blocks = Secs1MessageBlockConverter.toBlocks(message);
        byte[] raw = blocks.get(0).getBytes();
        raw[11] ^= 0x01; // 翻转正文首字节

        Secs1MessageBlock corrupted = new Secs1MessageBlock(raw);

        assertFalse(corrupted.sumCheck());
    }

    @Test
    @DisplayName("空正文报文也能编码成块并还原为空 Secs2")
    void emptyBodyRoundTrip() throws Exception {
        Secs1Message message = new Secs1Message(header(0x7FFF, 1, false, 2, 0x00000001));
        List<Secs1MessageBlock> blocks = Secs1MessageBlockConverter.toBlocks(message);

        assertTrue(blocks.get(0).sumCheck());
        assertTrue(blocks.get(0).ebit());
        Secs1Message parsed = Secs1MessageBlockConverter.toSecs1Message(blocks);
        assertEquals(1, parsed.getStream());
        assertEquals(2, parsed.getFunction());
        assertTrue(parsed.secs2().isEmpty(), "空正文还原后仍是空 Secs2");
    }

    @Test
    @DisplayName("头长度不足 10 字节被拒绝")
    void headerLengthIsValidated() {
        org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                () -> new Secs1Message(new byte[] {1, 2, 3}, Secs2.empty()));
    }

    @Test
    @DisplayName("单块正文超过上限时编码抛 Secs1SendMessageException")
    void rejectsTooManyBlocks() {
        /* 每块 244 字节，0x7FFE 块约 7.9 MB：用超大 Secs2 触发块数上限检查 */
        byte[] large = new byte[16 * 1024 * 1024];
        Secs1Message message = new Secs1Message(header(1, 1, false, 1, 1), Secs2.binary(large));

        org.junit.jupiter.api.Assertions.assertThrows(Secs1SendMessageException.class,
                () -> Secs1MessageBlockConverter.toBlocks(message));
    }

    @Test
    @DisplayName("块往返后头部字段（Device-ID / 系统字节）保持一致")
    void blockAccessorsAreConsistent() throws Exception {
        int system = 0x7F0000FF;
        Secs1Message message = new Secs1Message(header(0x7F01, 2, true, 37, system),
                Secs2.list(Secs2.uint2(10)));
        List<Secs1MessageBlock> blocks = Secs1MessageBlockConverter.toBlocks(message);
        Secs1Message parsed = Secs1MessageBlockConverter.toSecs1Message(blocks);

        assertEquals(0x7F01, parsed.deviceId());
        assertEquals(system, parsed.systemBytesKey());
        assertEquals(10, parsed.secs2().get(0).getInt(0));
    }
}

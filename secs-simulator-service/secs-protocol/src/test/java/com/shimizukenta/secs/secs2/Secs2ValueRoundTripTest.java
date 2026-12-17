package com.shimizukenta.secs.secs2;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * 各 SECS-II 数据类型经 8 位长度打包再解析的往返回归
 * （数值边界、ASCII、二进制、布尔与嵌套 LIST）。
 */
class Secs2ValueRoundTripTest {

    private static byte[] packed(Secs2 secs2) throws Secs2BuildException, IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] part : Secs2BytesPackBuilder.build(1024 * 1024, secs2).getBytes()) {
            out.write(part);
        }
        return out.toByteArray();
    }

    private static Secs2 roundTrip(Secs2 secs2) throws Secs2BuildException, Secs2BytesParseException, IOException {
        return Secs2BytesParser.getInstance().parse(List.of(packed(secs2)));
    }

    @Test
    @DisplayName("整数与无符号整数各宽度往返保真")
    void integerTypesRoundTrip() throws Exception {
        Secs2 list = Secs2.list(
                Secs2.int1(-128, 0, 127),
                Secs2.int2(-32768, 0, 32767),
                Secs2.int4(-2147483648L, 0, 2147483647L),
                Secs2.int8(-9007199254740993L, 0, 9007199254740993L),
                Secs2.uint1(0, 127, 255),
                Secs2.uint2(0, 32768, 65535),
                Secs2.uint4(0, 2147483648L, 4294967295L),
                Secs2.uint8(0, 9223372036854775807L));

        Secs2 parsed = roundTrip(list);

        assertEquals(-128, parsed.get(0).getInt(0));
        assertEquals(127, parsed.get(0).getInt(2));
        assertEquals(-32768, parsed.get(1).getInt(0));
        assertEquals(32767, parsed.get(1).getInt(2));
        assertEquals(-2147483648L, parsed.get(2).getLong(0));
        assertEquals(2147483647L, parsed.get(2).getLong(2));
        assertEquals(-9007199254740993L, parsed.get(3).getLong(0));
        assertEquals(9007199254740993L, parsed.get(3).getLong(2));
        assertEquals(255, parsed.get(4).getInt(2));
        assertEquals(65535, parsed.get(5).getInt(2));
        assertEquals(4294967295L, parsed.get(6).getLong(2));
    }

    @Test
    @DisplayName("浮点与布尔往返保真")
    void floatAndBooleanTypesRoundTrip() throws Exception {
        Secs2 list = Secs2.list(
                Secs2.float4(-1.5f, 0.0f, 3.25f),
                Secs2.float8(-1.5d, 0.0d, 123456.789d),
                Secs2.bool(true, false, true));

        Secs2 parsed = roundTrip(list);

        assertEquals(-1.5f, parsed.get(0).getFloat(0), 1e-6f);
        assertEquals(3.25f, parsed.get(0).getFloat(2), 1e-6f);
        assertEquals(123456.789d, parsed.get(1).getDouble(2), 1e-9d);
        assertTrue(parsed.get(2).getBoolean(0));
        assertTrue(!parsed.get(2).getBoolean(1));
    }

    @Test
    @DisplayName("ASCII / 二进制与嵌套 LIST 往返保真")
    void asciiBinaryAndNestedListRoundTrip() throws Exception {
        byte[] binary = new byte[] { 0x00, 0x01, 0x7F, (byte) 0x80, (byte) 0xFF };
        Secs2 list = Secs2.list(
                Secs2.ascii("LOT-01"),
                Secs2.binary(binary),
                Secs2.list(Secs2.list(Secs2.uint1(7)), Secs2.ascii("")));

        Secs2 parsed = roundTrip(list);

        assertEquals("LOT-01", parsed.get(0).getAscii());
        Secs2 parsedBinary = parsed.get(1);
        for (int i = 0; i < binary.length; ++i) {
            assertEquals(binary[i], parsedBinary.getByte(i), "二进制第 " + i + " 字节应保真");
        }
        assertEquals(7, parsed.get(2).get(0).get(0).getInt(0));
        assertEquals("", parsed.get(2).get(1).getAscii());
    }

    @Test
    @DisplayName("空 LIST 与空 ASCII 往返后仍是合法空项")
    void emptyItemsRoundTrip() throws Exception {
        Secs2 parsed = roundTrip(Secs2.list(Secs2.list(), Secs2.ascii("")));

        assertEquals(Secs2Item.LIST, parsed.get(0).secs2Item());
        assertEquals(0, parsed.get(0).size(), "空 LIST 往返后不含元素");
        assertEquals(Secs2Item.ASCII, parsed.get(1).secs2Item());
        assertEquals("", parsed.get(1).getAscii());
    }
}

package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.OptionalDouble;
import java.util.Set;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.compile.EquipmentCompiler;
import com.shimizukenta.secssim.core.compile.ResolvedEquipment;
import com.shimizukenta.secssim.core.domain.EquipmentSpec;
import com.shimizukenta.secssim.core.value.ValueSource;

/**
 * 曲线预览的纯计算块：分桶统计、过滤/截断、JSON 与 SCSP v1 二进制布局。
 */
class PreviewSupportTest {

    private static ResolvedEquipment model() {
        EquipmentSpec demo = DemoEquipment.twoChambers("PREVIEW", 10);
        CompilationResult compiled = EquipmentCompiler.compile(demo);
        assertTrue(compiled.ok(), () -> "演示设备编译失败: " + compiled.errors());
        return compiled.equipment();
    }

    /** 以 svid 为基线的确定值来源；最后一个 SVID 恒为空（验证空桶兜底）。 */
    private static ValueSource values(ResolvedEquipment model, int emptySvid) {
        return new ValueSource() {
            @Override
            public OptionalDouble valueAt(int svid, long tMs) {
                if (svid == emptySvid) {
                    return OptionalDouble.empty();
                }
                return OptionalDouble.of(svid + tMs / 1000.0);
            }

            @Override
            public Set<Integer> svids() {
                return model.svids().keySet();
            }
        };
    }

    @Test
    void computeBucketsMinMaxAvgAndClampsBucketCount() {
        ResolvedEquipment model = model();
        int emptySvid = model.svids().keySet().stream().mapToInt(Integer::intValue).max().orElseThrow();

        PreviewSupport.PreviewData data = PreviewSupport.compute(
                values(model, emptySvid), model, 0L, 4_000L, 4);

        assertEquals(0L, data.fromMs());
        assertEquals(4_000L, data.toMs());
        assertEquals(4, data.buckets());
        assertEquals(1_000L, data.bucketMs());
        assertEquals(model.svids().size(), data.svidTotal());
        assertEquals(model.svids().size(), data.series().size());

        int firstSvid = model.svids().keySet().stream().mapToInt(Integer::intValue).min().orElseThrow();
        PreviewSupport.PreviewSeries first = data.series().get(0);
        assertEquals(firstSvid, first.svid());
        assertEquals(firstSvid, first.min()[0], 1e-9);
        assertEquals(firstSvid + 1.0, first.max()[0], 1e-9);
        assertEquals(firstSvid + 0.5, first.avg()[0], 1e-9);
        assertEquals(firstSvid + 1.5, first.avg()[1], 1e-9, "第二桶从 t=1000ms 起算");

        /* 桶数小于 1 收敛到 1，大于 500 收敛到 500 */
        assertEquals(1, PreviewSupport.compute(values(model, emptySvid), model, 0L, 1_000L, 0).buckets());
        assertEquals(500, PreviewSupport.compute(values(model, emptySvid), model, 0L, 1_000L, 999).buckets());
    }

    @Test
    void emptySamplesFallBackToZero() {
        ResolvedEquipment model = model();
        ValueSource empty = new ValueSource() {
            @Override
            public OptionalDouble valueAt(int svid, long tMs) {
                return OptionalDouble.empty();
            }

            @Override
            public Set<Integer> svids() {
                return model.svids().keySet();
            }
        };

        PreviewSupport.PreviewData data = PreviewSupport.compute(empty, model, 0L, 1_000L, 2);

        assertEquals(0.0, data.series().get(0).min()[0], 1e-9);
        assertEquals(0.0, data.series().get(0).max()[0], 1e-9);
        assertEquals(0.0, data.series().get(0).avg()[0], 1e-9);
    }

    @Test
    void filtersSeriesKeepsSvidTotalAndCarriesEvents() {
        ResolvedEquipment model = model();
        int emptySvid = model.svids().keySet().stream().mapToInt(Integer::intValue).max().orElseThrow();
        int firstSvid = model.svids().keySet().stream().mapToInt(Integer::intValue).min().orElseThrow();
        List<PreviewSupport.PreviewEvent> events = List.of(
                new PreviewSupport.PreviewEvent(500L, 2001, "p1"));

        PreviewSupport.PreviewData data = PreviewSupport.compute(
                values(model, emptySvid), model, 0L, 4_000L, 4, Set.of(firstSvid), events);

        assertEquals(1, data.series().size());
        assertEquals(firstSvid, data.series().get(0).svid());
        assertEquals(model.svids().size(), data.svidTotal(), "过滤只影响序列，不改变目录总数");
        assertEquals(events, data.events());

        String json = PreviewSupport.toJson(data);
        assertTrue(json.contains("\"svidTotal\":" + model.svids().size()), json);
        assertTrue(json.contains("\"truncated\":true"), "只保留部分序列时按截断标注: " + json);
        assertTrue(json.contains("\"ceid\":2001"), json);
        assertTrue(json.contains("\"cycleEvents\":[]"), json);
    }

    @Test
    void truncatesBeyond32SeriesAndJsonReportsIt() {
        ResolvedEquipment model = model();
        Set<Integer> many = new LinkedHashSet<>();
        for (int i = 0; i < 40; i++) {
            many.add(10_000 + i);
        }
        ValueSource values = new ValueSource() {
            @Override
            public OptionalDouble valueAt(int svid, long tMs) {
                return OptionalDouble.of(svid);
            }

            @Override
            public Set<Integer> svids() {
                return many;
            }
        };

        PreviewSupport.PreviewData data = PreviewSupport.compute(values, model, 0L, 1_000L, 1);

        assertEquals(40, data.svidTotal());
        assertEquals(32, data.series().size(), "单次最多渲染 32 条序列");
        assertEquals("", data.series().get(0).owner(), "模型里不存在的 SVID 归属为空串");
        assertTrue(PreviewSupport.toJson(data).contains("\"truncated\":true"));
    }

    @Test
    void binaryLayoutMatchesScspV1() {
        ResolvedEquipment model = model();
        int emptySvid = model.svids().keySet().stream().mapToInt(Integer::intValue).max().orElseThrow();
        int firstSvid = model.svids().keySet().stream().mapToInt(Integer::intValue).min().orElseThrow();
        PreviewSupport.PreviewData data = PreviewSupport.compute(
                values(model, emptySvid), model, 1_000L, 3_000L, 2, Set.of(firstSvid), List.of());

        byte[] binary = PreviewSupport.toBinary(data);
        ByteBuffer buffer = ByteBuffer.wrap(binary).order(ByteOrder.LITTLE_ENDIAN);

        assertEquals(PreviewSupport.PREVIEW_BINARY_HEADER_BYTES
                + 1 * (Integer.BYTES + 3 * 2 * Double.BYTES), binary.length);
        assertEquals('S', buffer.get());
        assertEquals('C', buffer.get());
        assertEquals('S', buffer.get());
        assertEquals('P', buffer.get());
        assertEquals(1, buffer.getShort());
        assertEquals(0, buffer.getShort());
        assertEquals(1_000L, buffer.getLong());
        assertEquals(3_000L, buffer.getLong());
        assertEquals(2, buffer.getInt());
        assertEquals(1_000L, buffer.getLong());
        assertEquals(model.svids().size(), buffer.getInt());
        assertEquals(1, buffer.getInt());
        assertEquals(0, buffer.getInt());
        assertEquals(firstSvid, buffer.getInt());
        for (int i = 0; i < 6; i++) {
            buffer.getDouble();
        }
        assertEquals(0, buffer.remaining(), "序列区后不应有额外字节");
    }

    @Test
    void jsonIncludesCycleEvents() {
        PreviewSupport.PreviewData data = new PreviewSupport.PreviewData(
                0L, 1_000L, 1, 1_000L, 1, List.of(),
                List.of(new PreviewSupport.PreviewEvent(100L, 2001, "p1")),
                List.of(new PreviewSupport.PreviewEvent(200L, 3, "cycle")));

        String json = PreviewSupport.toJson(data);

        assertTrue(json.contains("\"cycleEvents\":[{\"at\":200,\"ceid\":3,\"planId\":\"cycle\"}]"), json);
    }
}

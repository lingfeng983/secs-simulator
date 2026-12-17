package com.shimizukenta.secssim.runtime.hostsim;

import java.util.ArrayList;
import java.util.List;
import java.util.function.IntPredicate;

import com.shimizukenta.jsonhub.JsonHub;

/**
 * 采集配置解析与校验（从 {@link HostSimulator} 拆出）。
 *
 * <p>输入是采集配置 JSON（新格式多计划数组或老格式单份），输出是待下发给
 * {@link HostCollectors} 的计划与配置；目录非空时校验 SVID 是否存在。</p>
 */
final class HostCollectorConfigs {

    /** 一份解析好的采集配置。 */
    record Parsed(String planId, HostCollectorTypes.CollectorConfig config) {
    }

    private HostCollectorConfigs() {
    }

    /** 解析 JSON 文本（非法 JSON 转 IllegalArgumentException）。 */
    static JsonHub parseJson(String json) {
        try {
            return JsonHub.fromJson(json);
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("采集配置不是合法 JSON: " + e.getMessage(), e);
        }
    }

    /** 解析并校验一份配置，planId 空串 = 默认计划。 */
    static Parsed parse(JsonHub root, IntPredicate catalogContains) {
        String planId = JsonFieldReader.stringField(root, "planId");
        int startCeid = JsonFieldReader.intField(root, "startCeid");
        int stopCeid = JsonFieldReader.intField(root, "stopCeid");
        long intervalMs = JsonFieldReader.longField(root, "intervalMs", 1_000L);
        JsonHub svidsJson = JsonFieldReader.arrayField(root, "svids");

        List<HostCollectorTypes.CollectorSvid> svids = new ArrayList<>();
        for (int i = 0; i < svidsJson.length(); i++) {
            JsonHub item = svidsJson.get(i);
            int id = JsonFieldReader.intField(item, "id");
            svids.add(new HostCollectorTypes.CollectorSvid(id,
                    JsonFieldReader.stringField(item, "name"),
                    JsonFieldReader.stringField(item, "unit")));
        }

        HostCollectorTypes.CollectorConfig config =
                new HostCollectorTypes.CollectorConfig(startCeid, stopCeid, intervalMs, svids);

        /* 目录非空时做存在性校验（目录为空 = 手动填写形态，校验由调用方决定跳过） */
        for (HostCollectorTypes.CollectorSvid svid : svids) {
            if (!catalogContains.test(svid.id())) {
                throw new IllegalArgumentException("采集 SVID " + svid.id() + " 不在变量目录里（可先从目标读取变量）");
            }
        }
        return new Parsed(planId, config);
    }

    /**
     * 从持久行恢复全部采集配置：兼容新格式 {@code {"collectors":[...]}} 与老格式单份。
     */
    static List<Parsed> restore(JsonHub root, IntPredicate catalogCheck) {
        List<Parsed> result = new ArrayList<>();
        JsonHub list = root.get("collectors");
        if (list != null && list.isArray()) {
            for (JsonHub item : list.values()) {
                result.add(parse(item, catalogCheck));
            }
            return result;
        }
        if (root.get("startCeid") != null) {
            result.add(parse(root, catalogCheck));
        }
        return result;
    }
}

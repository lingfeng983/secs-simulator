package com.shimizukenta.secssim.api.http;

import java.util.List;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.jsonhub.JsonHubBuilder;
import com.shimizukenta.jsonhub.JsonObjectPair;
import com.shimizukenta.jsonhub.JsonString;

/**
 * 区域分组（/api/v1/ui/regions）的清洗与归一化。
 *
 * <p>从 ConfigHandler 抽出的纯编解码逻辑：只依赖 JsonHub，不碰 HTTP。</p>
 */
final class RegionsCodec {

    /** 未分组的设备与主机都落在这一组（与界面约定一致）。 */
    static final String DEFAULT_REGION = "Default";

    /** 没保存过区域分组时的空分组。 */
    static final String DEFAULT_REGIONS_JSON =
            "{\"names\":[\"" + DEFAULT_REGION + "\"],\"devices\":{},\"hosts\":{}}";

    /** 区域分组正文上限：一台设备的映射几十字节，64 KiB 够容纳几千条。 */
    static final int MAX_REGION_BYTES = 64 * 1024;

    /** 分组名上限（与界面一致：32 个字符）。 */
    private static final int REGION_NAME_MAX = 32;

    /** 设备配置名 / 主机 id 的键长上限。 */
    private static final int REGION_KEY_MAX = 200;

    /** 分组名数量上限。 */
    private static final int REGION_NAMES_MAX = 200;

    /** 设备 + 主机归属条目各自的上限。 */
    private static final int REGION_ENTRIES_MAX = 2_000;

    private RegionsCodec() {
    }

    /** 规范化后的区域分组：JSON + 计数（审计用）。 */
    record Regions(String json, int names, int devices, int hosts) {
    }

    /**
     * 清洗区域分组请求体；结构不合法（names 不是数组、devices/hosts 不是对象）返回 {@code null}。
     *
     * <p>单个条目坏了不拒绝整份：非字符串分组名、超长键一律丢弃，
     * 与旧版界面读到坏 localStorage 时的处理保持一致——界面不能因为一条脏数据整页崩掉。</p>
     */
    static Regions normalize(JsonHub root) {
        java.util.LinkedHashSet<String> names = new java.util.LinkedHashSet<>();
        names.add(DEFAULT_REGION);
        JsonHub rawNames = root.get("names");
        if (rawNames != null && !rawNames.isNull()) {
            if (!rawNames.isArray()) {
                return null;
            }
            for (int i = 0; i < rawNames.length() && names.size() < REGION_NAMES_MAX; i++) {
                String name = cleanRegion(rawNames.get(i));
                if (!name.isEmpty()) {
                    names.add(name);
                }
            }
        }
        java.util.Map<String, String> devices = cleanAssignments(root.get("devices"));
        java.util.Map<String, String> hosts = cleanAssignments(root.get("hosts"));
        if (devices == null || hosts == null) {
            return null;
        }
        /* 只存了归属、目录里没有的分组也补进 names：界面的分组下拉要能看到它 */
        for (String region : concat(devices.values(), hosts.values())) {
            if (names.size() >= REGION_NAMES_MAX) {
                break;
            }
            names.add(region);
        }

        JsonHubBuilder b = JsonHub.getBuilder();
        List<JsonHub> nameNodes = new java.util.ArrayList<>(names.size());
        for (String name : names) {
            nameNodes.add(b.string(name));
        }
        return new Regions(b.object(
                b.pair("names", b.array(nameNodes)),
                b.pair("devices", b.object(pairsOf(devices, b))),
                b.pair("hosts", b.object(pairsOf(hosts, b)))).toJson(),
                names.size(), devices.size(), hosts.size());
    }

    /** 一个分组名：非字符串当空串，去空白后截到 {@link #REGION_NAME_MAX}。 */
    private static String cleanRegion(JsonHub node) {
        if (node == null || node.isNull()) {
            return "";
        }
        String value = node.optionalString().orElse("").trim();
        return value.length() > REGION_NAME_MAX ? value.substring(0, REGION_NAME_MAX) : value;
    }

    /**
     * 一组"标识 → 分组"的映射；结构不是对象返回 {@code null}。
     *
     * <p>非字符串的分组值、空键、超长键直接丢弃：这些只可能来自手改文件或别的脚本，
     * 保留下来只会在界面上渲染成空白。</p>
     */
    private static java.util.Map<String, String> cleanAssignments(JsonHub raw) {
        if (raw == null || raw.isNull()) {
            return new java.util.LinkedHashMap<>();
        }
        if (!raw.isObject()) {
            return null;
        }
        java.util.Map<String, String> result = new java.util.LinkedHashMap<>();
        for (JsonString key : raw.keySet()) {
            if (result.size() >= REGION_ENTRIES_MAX) {
                break;
            }
            String name = key.unescaped();
            if (name.isEmpty() || name.length() > REGION_KEY_MAX) {
                continue;
            }
            String region = cleanRegion(raw.get(name));
            if (!region.isEmpty()) {
                result.put(name, region);
            }
        }
        return result;
    }

    /** 拼两组映射的值为一个可迭代序列（补 names 用）。 */
    private static Iterable<String> concat(java.util.Collection<String> first,
                                           java.util.Collection<String> second) {
        List<String> merged = new java.util.ArrayList<>(first);
        merged.addAll(second);
        return merged;
    }

    /** 映射 → JSON 对象键值对。 */
    private static List<JsonObjectPair> pairsOf(java.util.Map<String, String> assignments, JsonHubBuilder b) {
        List<JsonObjectPair> pairs = new java.util.ArrayList<>(assignments.size());
        for (java.util.Map.Entry<String, String> entry : assignments.entrySet()) {
            pairs.add(b.pair(entry.getKey(), entry.getValue()));
        }
        return pairs;
    }
}

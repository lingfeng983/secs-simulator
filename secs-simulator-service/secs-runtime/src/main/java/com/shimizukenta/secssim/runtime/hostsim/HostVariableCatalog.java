package com.shimizukenta.secssim.runtime.hostsim;

import java.io.IOException;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.jsonhub.JsonHubBuilder;
import com.shimizukenta.secssim.runtime.hostsim.HostSimulator.CatalogEntry;
import com.shimizukenta.secssim.runtime.session.Secs2Read;
import com.shimizukenta.secs.SecsCommunicator;
import com.shimizukenta.secs.SecsMessage;
import com.shimizukenta.secs.SecsWaitReplyMessageException;
import com.shimizukenta.secs.secs2.Secs2;
import com.shimizukenta.secs.secs2.Secs2Item;

/**
 * 主机模拟器的变量目录（从 {@link HostSimulator} 拆出）。
 *
 * <p>svid → 条目：名称/单位可自动读取，类型只能声明。持有持久化 JSON 的
 * 读写与 S1F11/S1F12 拉取逻辑，不持有连接状态——是否已连接由调用方先判定。</p>
 */
final class HostVariableCatalog {

    private final Map<Integer, CatalogEntry> entries;

    HostVariableCatalog(Map<Integer, CatalogEntry> initial) {
        this.entries = new ConcurrentHashMap<>();
        if (initial != null) {
            this.entries.putAll(initial);
        }
    }

    /** 变量目录 JSON → 映射；坏目录按空目录继续（手动填写形态）。 */
    static Map<Integer, CatalogEntry> parse(String json) {
        Map<Integer, CatalogEntry> result = new ConcurrentHashMap<>();
        if (json == null || json.isBlank()) {
            return result;
        }
        try {
            JsonHub root = JsonHub.fromJson(json);
            JsonHub svids = root.get("svids");
            if (svids != null && svids.isArray()) {
                for (JsonHub item : svids.values()) {
                    int svid = item.get("svid").optionalInt().orElse(0);
                    if (svid < 1) {
                        continue;
                    }
                    result.put(svid, new CatalogEntry(
                            item.get("name") == null ? "" : item.get("name").optionalString().orElse(""),
                            item.get("unit") == null ? "" : item.get("unit").optionalString().orElse(""),
                            item.get("type") == null ? "" : item.get("type").optionalString().orElse("")));
                }
            }
        } catch (RuntimeException e) {
            com.shimizukenta.secssim.app.log.Log.warn("主机变量目录解析失败（按空目录继续）: " + e);
        }
        return result;
    }

    /** 目录 → JSON（持久化用）。 */
    String toJson() {
        JsonHubBuilder b = JsonHub.getBuilder();
        java.util.List<JsonHub> items = new java.util.ArrayList<>();
        for (Map.Entry<Integer, CatalogEntry> entry : this.entries.entrySet()) {
            items.add(b.object(
                    b.pair("svid", entry.getKey()),
                    b.pair("name", entry.getValue().name()),
                    b.pair("unit", entry.getValue().unit()),
                    b.pair("type", entry.getValue().declaredType())));
        }
        return b.object(b.pair("svids", b.array(items))).toJson();
    }

    /** 声明/更新一个变量的解码类型。 */
    void declareType(int svid, String type) {
        CatalogEntry entry = this.entries.get(svid);
        String safe = type == null ? "" : type;
        this.entries.put(svid, entry == null
                ? new CatalogEntry("", "", safe)
                : new CatalogEntry(entry.name(), entry.unit(), safe));
    }

    String declaredTypeOf(int svid) {
        CatalogEntry entry = this.entries.get(svid);
        return entry == null ? "" : entry.declaredType();
    }

    boolean contains(int svid) {
        return this.entries.containsKey(svid);
    }

    boolean isEmpty() {
        return this.entries.isEmpty();
    }

    /**
     * 从目标读取变量目录（S1F11 W + 空列表 → 解析 S1F12 的 SVID/名称/单位）。
     *
     * <p>自动获取只覆盖名称与单位，不覆盖使用者已声明的类型；结果为空时
     * 抛 IOException 且保留原目录。</p>
     */
    int refresh(SecsCommunicator comm) throws IOException {
        Optional<SecsMessage> reply;
        try {
            reply = comm.send(1, 11, true, Secs2.getBuilder().list());
        } catch (SecsWaitReplyMessageException e) {
            throw new IOException("目标未响应 S1F11（T3 超时），请手动填写变量");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("读取变量被中断", e);
        } catch (com.shimizukenta.secs.SecsException e) {
            throw new IOException("S1F11 发送失败: " + e.getMessage(), e);
        }
        if (reply.isEmpty()) {
            throw new IOException("目标未提供变量清单（S1F0），请手动填写");
        }
        Secs2 body = reply.get().secs2();
        if (body.secs2Item() != Secs2Item.LIST || body.isEmpty()) {
            throw new IOException("目标返回的 S1F12 为空，请手动填写");
        }

        Map<Integer, CatalogEntry> read = new ConcurrentHashMap<>();
        for (int i = 0; i < body.size(); i++) {
            String svName;
            String unit;
            Secs2 item;
            try {
                item = body.get(i);
            } catch (com.shimizukenta.secs.secs2.Secs2Exception e) {
                continue;
            }
            if (item.secs2Item() != Secs2Item.LIST || item.size() < 3) {
                continue;
            }
            int svid;
            try {
                svid = Secs2Read.asInt(item.get(0));
                svName = safeAscii(item.get(1));
                unit = safeAscii(item.get(2));
            } catch (com.shimizukenta.secs.secs2.Secs2Exception | RuntimeException e) {
                continue;
            }
            CatalogEntry previous = this.entries.get(svid);
            read.put(svid, new CatalogEntry(svName, unit,
                    previous == null ? "" : previous.declaredType()));
        }
        if (read.isEmpty()) {
            throw new IOException("目标返回的变量清单为空，请手动填写");
        }
        this.entries.clear();
        this.entries.putAll(read);
        return read.size();
    }

    private static String safeAscii(Secs2 item) {
        try {
            return item.getAscii();
        } catch (Exception e) {
            return "";
        }
    }
}

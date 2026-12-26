package com.shimizukenta.secssim.runtime;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 「谁正在编辑哪台设备」的登记表（内存、带过期）。
 *
 * <p>两个人同时改同一台设备的配置时，界面上原先没有任何提示——后保存的一方
 * 会被并发保护挡下来（409），但那是保存那一刻才知道的事，改了半天的工夫白费。
 * 这里让配置页在打开期间定期声明「我在编辑这台设备」，清单里就能给被他人编辑
 * 的设备打上标记。</p>
 *
 * <p><b>它不是锁</b>：不拦保存、不改配置，谁都能随时声明也随时能撤销
 * （见 ADR-0023）。所以数据只放内存：进程一重启全部作废，正好符合
 * "编辑中"这个状态的寿命。声明按 {@link #TTL_MS} 过期，心跳没跟上就自动消失，
 * 不需要谁来清理关掉的页面。</p>
 */
public final class EditingRegistry {

    /** 一次声明的有效期（毫秒）：心跳 15 秒一次，45 秒够容忍两次丢包。 */
    public static final long TTL_MS = 45_000L;

    /** 设备 → （操作者 → 声明）。同一台设备允许多人同时声明：清单要能显示"谁在改"。 */
    private final Map<String, Map<String, Entry>> byDevice = new ConcurrentHashMap<>();

    /**
     * 一条编辑声明。
     *
     * @param device    设备（规整后的配置名 stem）
     * @param actor     操作者
     * @param since     第一次声明的时刻（epoch 毫秒）
     * @param expiresAt 这次声明到期的时刻（epoch 毫秒）
     */
    public record Entry(String device, String actor, long since, long expiresAt) {
    }

    /**
     * 声明「我在编辑这台设备」，续期已有的声明。
     *
     * @param device 设备（配置名或 stem）
     * @param actor  操作者；空白按 {@code local} 记
     * @param now    当前时刻（epoch 毫秒）
     * @return 生效的声明
     */
    public Entry claim(String device, String actor, long now) {
        String key = normalize(device);
        String who = actor == null || actor.isBlank() ? "local" : actor.trim();
        Map<String, Entry> holders = this.byDevice.computeIfAbsent(key, ignored -> new ConcurrentHashMap<>());
        Entry previous = holders.get(who);
        long since = previous != null && previous.expiresAt() > now ? previous.since() : now;
        Entry entry = new Entry(key, who, since, now + TTL_MS);
        holders.put(who, entry);
        return entry;
    }

    /**
     * 撤销自己的声明；没有声明时返回 {@code false}（重复调用无害）。
     *
     * @param device 设备
     * @param actor  操作者
     * @return 是否真的撤掉了一条
     */
    public boolean release(String device, String actor) {
        Map<String, Entry> holders = this.byDevice.get(normalize(device));
        if (holders == null) {
            return false;
        }
        String who = actor == null || actor.isBlank() ? "local" : actor.trim();
        boolean removed = holders.remove(who) != null;
        if (holders.isEmpty()) {
            this.byDevice.remove(normalize(device), holders);
        }
        return removed;
    }

    /**
     * 当前有效的全部声明；过期的顺手清掉。
     *
     * @param now 当前时刻（epoch 毫秒）
     * @return 按设备、操作者排序的声明
     */
    public List<Entry> list(long now) {
        List<Entry> out = new ArrayList<>();
        for (Map.Entry<String, Map<String, Entry>> deviceEntry : this.byDevice.entrySet()) {
            Map<String, Entry> holders = deviceEntry.getValue();
            holders.entrySet().removeIf(item -> item.getValue().expiresAt() <= now);
            if (holders.isEmpty()) {
                this.byDevice.remove(deviceEntry.getKey(), holders);
                continue;
            }
            out.addAll(holders.values());
        }
        out.sort(Comparator.comparing(Entry::device).thenComparing(Entry::actor));
        return out;
    }

    /** 声明列表 JSON：{@code {"items":[{"device","actor","since","expiresAt"}]}}。 */
    public String listJson(long now) {
        StringBuilder sb = new StringBuilder(96);
        sb.append("{\"items\":[");
        List<Entry> entries = list(now);
        for (int i = 0; i < entries.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('{');
            appendFields(sb, entries.get(i));
            sb.append('}');
        }
        return sb.append("]}").toString();
    }

    /** 声明结果 JSON：{@code {"ok":true,"device","actor","since","expiresAt"}}。 */
    public String claimJson(String device, String actor, long now) {
        Entry entry = claim(device, actor, now);
        StringBuilder sb = new StringBuilder(128);
        sb.append("{\"ok\":true,");
        appendFields(sb, entry);
        return sb.append('}').toString();
    }

    /** 追加一条声明的各个字段（调用方负责对象的花括号）。 */
    private static void appendFields(StringBuilder sb, Entry entry) {
        sb.append("\"device\":").append(RuntimeJson.quote(entry.device()))
                .append(",\"actor\":").append(RuntimeJson.quote(entry.actor()))
                .append(",\"since\":").append(entry.since())
                .append(",\"expiresAt\":").append(entry.expiresAt());
    }

    /** 规整设备名：去空白、统一小写、去掉 {@code .json} 后缀（清单与配置页两边的写法要对得上）。 */
    static String normalize(String device) {
        String value = device == null ? "" : device.trim().toLowerCase(Locale.ROOT);
        return value.endsWith(".json") ? value.substring(0, value.length() - ".json".length()) : value;
    }
}

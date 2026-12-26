package com.shimizukenta.secssim.runtime;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.secssim.api.http.ConfigOutcome;
import com.shimizukenta.secssim.api.http.ConfigResult;
import com.shimizukenta.secssim.api.http.DemoDevice;
import com.shimizukenta.secssim.app.session.SessionManager;
import com.shimizukenta.secssim.app.session.SessionRuntime;

/**
 * 创建演示设备（从 RuntimeApi 抽出，与 {@link DeviceBatchCreate} 同一层）。
 *
 * <p>与批量新建的差别只有两条：正文来自内置演示配置而不是模板，名字与端口
 * 由这里挑没被占用的——演示设备是「随手点一下」的东西，让用户先查端口、
 * 再想名字，就把这一下的意义抹掉了。设备只入库不启动（ADR-0019）。</p>
 */
final class DemoDeviceCreate {

    /** 名字最多试多少个序号（{@code demo-etch}、{@code demo-etch-2}…）。 */
    private static final int MAX_NAME_TRIES = 50;

    /** 端口最多往后找多少个。 */
    private static final int MAX_PORT_TRIES = 200;

    /** 正文读不出端口时的兜底起始端口。 */
    private static final int FALLBACK_PORT = 15730;

    private DemoDeviceCreate() {
        /* 纯静态工具 */
    }

    /**
     * 按类型创建演示设备；{@code kind} 为空表示目录里每种各建一台。
     *
     * @param kind     演示类型；空串 = 全部
     * @param configs  配置门面
     * @param sessions 会话注册表（占用端口的活会话）
     * @return 逐台结果
     */
    static DemoDevice.Result create(String kind, ConfigStore configs, SessionManager sessions) {
        String wanted = kind == null ? "" : kind.trim();
        List<DemoDevices.Entry> entries;
        if (wanted.isEmpty()) {
            entries = DemoDevices.catalog();
        } else {
            Optional<DemoDevices.Entry> entry = DemoDevices.find(wanted);
            if (entry.isEmpty()) {
                return new DemoDevice.Result(List.of(), List.of(new DemoDevice.Failed(wanted,
                        "unknown-kind",
                        "未知演示类型: " + wanted + "（可用: " + DemoDevices.ids() + "）")));
            }
            entries = List.of(entry.get());
        }

        /* 占用集合：名字看配置库，端口看配置库 + 活会话。
           配置里写了端口但设备没启动的也避开：两台设备写同一个端口，
           启动第二台时才撞，用户只会看到「端口被占用」而不知道为什么。 */
        Set<String> takenNames = new HashSet<>();
        Set<Integer> takenPorts = new HashSet<>();
        for (ConfigStore.Entry entry : configs.list()) {
            takenNames.add(entry.name().toLowerCase(Locale.ROOT));
            if (entry.port() > 0) {
                takenPorts.add(entry.port());
            }
        }
        for (SessionRuntime session : sessions.list()) {
            com.shimizukenta.secssim.app.session.HsmsConnectionTarget target = session.hostTarget();
            if (target != null && target.port() > 0) {
                takenPorts.add(target.port());
            }
        }

        List<DemoDevice.Created> created = new ArrayList<>();
        List<DemoDevice.Failed> failed = new ArrayList<>();
        for (DemoDevices.Entry entry : entries) {
            Optional<String> text = DemoDevices.json(entry.id());
            if (text.isEmpty()) {
                failed.add(new DemoDevice.Failed(entry.id(), "resource-missing",
                        "内置演示配置缺失或读不出来"));
                continue;
            }
            String base = "demo-" + entry.id();
            String stem = freeStem(base, takenNames);
            if (stem == null) {
                failed.add(new DemoDevice.Failed(entry.id(), "failed",
                        "设备名 " + base + " 起的序号都被占用了"));
                continue;
            }
            int port = freePort(sessionInt(text.get(), "port", FALLBACK_PORT), takenPorts);
            if (port == 0) {
                failed.add(new DemoDevice.Failed(entry.id(), "failed",
                        "找不到空闲端口"));
                continue;
            }
            int deviceId = sessionInt(text.get(), "deviceId", 0);
            String name = stem + ".json";
            String patched = ConfigStore.rewriteConnection(text.get(), stem, stem,
                    port, "0.0.0.0", true, deviceId);
            ConfigResult result = configs.createFromText(name, patched, base);
            if (result.outcome() != ConfigOutcome.OK) {
                failed.add(new DemoDevice.Failed(entry.id(), outcomeCode(result.outcome()),
                        result.problems().isEmpty() ? "创建失败" : String.join("；", result.problems())));
                continue;
            }
            takenNames.add(name.toLowerCase(Locale.ROOT));
            takenPorts.add(port);
            created.add(new DemoDevice.Created(name, stem, port, deviceId, entry.id(), entry.label()));
        }
        return new DemoDevice.Result(created, failed);
    }

    /** 第一个没被占用的设备名主名；都被占用返回 {@code null}。 */
    private static String freeStem(String base, Set<String> takenNames) {
        for (int index = 1; index <= MAX_NAME_TRIES; index++) {
            String stem = index == 1 ? base : base + "-" + index;
            if (!takenNames.contains((stem + ".json").toLowerCase(Locale.ROOT))) {
                return stem;
            }
        }
        return null;
    }

    /** 从起始端口往后找第一个没被占用的；找不到返回 0。 */
    private static int freePort(int wanted, Set<Integer> takenPorts) {
        int start = wanted >= 1 && wanted <= 65535 ? wanted : FALLBACK_PORT;
        for (int offset = 0; offset < MAX_PORT_TRIES; offset++) {
            int port = start + offset;
            if (port > 65535) {
                break;
            }
            if (!takenPorts.contains(port)) {
                return port;
            }
        }
        return 0;
    }

    /** 读正文里 {@code session.<key>} 的整数值；读不到用兜底值。 */
    private static int sessionInt(String text, String key, int fallback) {
        try {
            JsonHub root = JsonHub.fromJson(text);
            if (root == null || !root.isObject() || !root.containsKey("session")) {
                return fallback;
            }
            JsonHub session = root.get("session");
            if (session == null || !session.isObject() || !session.containsKey(key)) {
                return fallback;
            }
            return session.get(key).optionalInt().orElse(fallback);
        } catch (RuntimeException e) {
            /* 原文不合法：交给 createFromText 的统一校验报错，这里不抢先判 */
            return fallback;
        }
    }

    /** 结果码 → 响应里的 error 字段。 */
    private static String outcomeCode(ConfigOutcome outcome) {
        return switch (outcome) {
            case CONFLICT -> "conflict";
            case INVALID -> "invalid";
            case NOT_FOUND -> "bad-name";
            default -> "failed";
        };
    }
}

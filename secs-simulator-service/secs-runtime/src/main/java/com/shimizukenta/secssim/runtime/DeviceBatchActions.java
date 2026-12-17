package com.shimizukenta.secssim.runtime;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.secssim.api.http.ApiContext.ConfigSnapshot;
import com.shimizukenta.secssim.api.http.ApiContextSessionOps.DeviceBatchResult;
import com.shimizukenta.secssim.api.http.ConfigOutcome;
import com.shimizukenta.secssim.api.http.ConfigResult;
import com.shimizukenta.secssim.api.http.SessionOutcome;
import com.shimizukenta.secssim.app.log.Log;

/**
 * 工作台的批量动作：一次请求里把启停/重启/删除/同步配置作用到多台设备。
 *
 * <p>界面原先是逐台发请求：批量重启十台就是十条 HTTP，中途断网或页面刷新会
 * 留下"一半重启了"的不明状态，而且审计里只有十条各说各的。这里把循环收到
 * 后端：顺序执行、逐项给出状态码与原因、汇总成功/失败条数，由 HTTP 层落一条
 * 批量审计。</p>
 *
 * <p>逐项执行而不是并发：每台的失败原因要归到具体设备上，并发只会让日志
 * 交错、端口分配互相踩。单项失败不中断整批——工作台的价值正是"其余照常跑完"。</p>
 */
final class DeviceBatchActions {

    private final DeviceV2Delegates deviceV2;
    private final DeviceSessions devices;
    private final RuntimeApi api;
    private final ConfigStore configs;

    DeviceBatchActions(DeviceV2Delegates deviceV2, DeviceSessions devices,
                       RuntimeApi api, ConfigStore configs) {
        this.deviceV2 = deviceV2;
        this.devices = devices;
        this.api = api;
        this.configs = configs;
    }

    /**
     * 执行一批动作。
     *
     * @param action       start / stop / reload / delete / sync-config
     * @param keys         目标标识列表
     * @param source       sync-config 的源标识
     * @param portBase     sync-config 的端口起点
     * @param deviceIdBase sync-config 的 device-id 起点
     * @return 逐项结果；未知动作返回 {@code null}
     */
    DeviceBatchResult run(String action, List<String> keys, String source,
                          int portBase, int deviceIdBase) {
        return switch (action) {
            case "start" -> this.lifecycle(action, keys, this.deviceV2::deviceConnectV2);
            case "stop" -> this.lifecycle(action, keys, this.deviceV2::deviceDisconnectV2);
            case "reload" -> this.lifecycle(action, keys, this.deviceV2::deviceReloadV2);
            case "delete" -> this.delete(keys);
            case "sync-config" -> this.sync(keys, source, portBase, deviceIdBase);
            default -> null;
        };
    }

    /** 启停/重启/销毁：同一套结果映射。 */
    private DeviceBatchResult lifecycle(String action, List<String> keys,
                                        Function<String, SessionOutcome> operation) {
        List<String> items = new ArrayList<>(keys.size());
        int succeeded = 0;
        for (String key : keys) {
            SessionOutcome outcome;
            String message = "";
            try {
                outcome = operation.apply(key);
            } catch (RuntimeException e) {
                outcome = SessionOutcome.FAILED;
                message = e.getMessage() == null ? e.toString() : e.getMessage();
            }
            boolean ok = outcome == SessionOutcome.OK;
            if (ok) {
                succeeded++;
            } else {
                Log.debug("批量 " + action + " 失败: " + key + " " + outcome);
            }
            items.add(item(key, ok, statusOf(outcome), errorOf(outcome), message));
        }
        return result(action, keys.size(), succeeded, items);
    }

    /** 删除配置：每项都是一个配置文件名（设备实体与配置正文一起删）。 */
    private DeviceBatchResult delete(List<String> names) {
        List<String> items = new ArrayList<>(names.size());
        int succeeded = 0;
        for (String name : names) {
            ConfigResult outcome;
            try {
                outcome = this.api.deleteConfig(name);
            } catch (RuntimeException e) {
                outcome = ConfigResult.failed(e.getMessage() == null ? e.toString() : e.getMessage());
            }
            boolean ok = outcome.outcome() == ConfigOutcome.OK;
            if (ok) {
                succeeded++;
            }
            items.add(item(name, ok, statusOf(outcome.outcome()), errorOf(outcome.outcome()),
                    String.join("; ", outcome.problems())));
        }
        return result("delete", names.size(), succeeded, items);
    }

    /**
     * 同步配置：把源设备的连接参数（端口 / device-id / 设备名 / session.id）写到其余设备。
     *
     * <p>端口从 {@code portBase} 起找第一个没被任何配置占用的值，逐台递增；
     * 目标配置自己的 {@code bindHost}/{@code passive} 保持不变——同步的是
     * "这些设备是谁、在哪"，不是"怎么监听"。</p>
     */
    private DeviceBatchResult sync(List<String> keys, String sourceKey, int portBase, int deviceIdBase) {
        Map<String, ConfigStore.Entry> entries = new LinkedHashMap<>();
        for (ConfigStore.Entry entry : this.configs.list()) {
            entries.put(entry.name(), entry);
        }
        String sourceName = this.configNameOf(sourceKey, entries);
        if (sourceName == null) {
            return failedAll("sync-config", keys, 404, "unknown-source", "源设备不存在: " + sourceKey);
        }
        ConfigSnapshot source = this.configs.readSnapshot(sourceName);
        if (source == null) {
            return failedAll("sync-config", keys, 404, "source-unavailable",
                    "读不到源配置: " + sourceName);
        }

        Set<Integer> usedPorts = new LinkedHashSet<>();
        for (ConfigStore.Entry entry : entries.values()) {
            if (entry.port() > 0) {
                usedPorts.add(entry.port());
            }
        }
        int portCursor = Math.max(1, portBase);
        int deviceIdCursor = Math.max(0, deviceIdBase);

        List<String> items = new ArrayList<>(keys.size());
        int succeeded = 0;
        for (String key : keys) {
            String name = this.configNameOf(key, entries);
            if (name == null) {
                items.add(item(key, false, 404, "unknown-device", "设备不存在: " + key));
                continue;
            }
            if (name.equals(sourceName)) {
                succeeded++;
                items.add(item(key, true, 200, "", "同源配置，已跳过"));
                continue;
            }
            ConfigStore.Entry target = entries.get(name);
            /* 并发基准必须取 config_document.updated_at（与 saveDocument 比对的是同一列）。
               entries 里的 modifiedMs 来自 device.updated_at：它在 touchDevice 那一句用
               独立的时间戳写，同毫秒时可能比正文的 updated_at 小，拿它做 If-Match 会让
               刚建好的设备被 saveDocument 判成「被其他操作修改过」而 409。 */
            Long currentModifiedMs = target == null ? null : this.configs.modifiedMs(name);
            if (target == null || currentModifiedMs == null) {
                items.add(item(key, false, 404, "unknown-device", "配置不存在: " + name));
                continue;
            }
            int port = nextFreePort(usedPorts, portCursor);
            if (port < 0) {
                items.add(item(key, false, 409, "no-free-port",
                        "端口已用满（从 " + portCursor + " 起没有空位）"));
                continue;
            }
            usedPorts.add(port);
            portCursor = port + 1;

            String text = this.targetText(name);
            if (text == null) {
                items.add(item(key, false, 500, "read-failed", "读不到目标配置: " + name));
                continue;
            }
            String sessionId = this.sessionIdOf(key, name);
            String deviceName = this.deviceNameOf(key, name);
            String rewritten = ConfigStore.rewriteConnection(text, sessionId, deviceName, port,
                    bindHostOf(text, "0.0.0.0"), passiveOf(text, true), deviceIdCursor);

            List<String> problems = ConfigStore.validate(rewritten);
            if (!problems.isEmpty()) {
                items.add(item(key, false, 422, "config-invalid", String.join("; ", problems)));
                continue;
            }
            ConfigResult saved = this.configs.save(name, rewritten, currentModifiedMs, "");
            boolean ok = saved.outcome() == ConfigOutcome.OK;
            if (ok) {
                succeeded++;
                deviceIdCursor++;
            }
            items.add(item(key, ok, statusOf(saved.outcome()), errorOf(saved.outcome()),
                    String.join("; ", saved.problems())));
        }
        return result("sync-config", keys.size(), succeeded, items);
    }

    /** 键 → 配置文件名（带 {@code .json}）；识别不了返回 {@code null}。 */
    private String configNameOf(String key, Map<String, ConfigStore.Entry> entries) {
        if (key == null || key.isBlank()) {
            return null;
        }
        if (entries.containsKey(key)) {
            return key;
        }
        String withSuffix = key.endsWith(".json") ? key : key + ".json";
        if (entries.containsKey(withSuffix)) {
            return withSuffix;
        }
        /* 键可能是会话 id（界面勾选的设备就是会话 id）：经启动器换算成配置文件名 */
        String configName = this.devices.configNameOf(key);
        if (!configName.isEmpty() && entries.containsKey(configName)) {
            return configName;
        }
        return null;
    }

    /** 目标当前的会话 id；没在运行就用配置文件名 stem（与 UI 建会话时的约定一致）。 */
    private String sessionIdOf(String key, String configName) {
        var session = this.devices.sessionOf(key);
        if (session != null) {
            return session.id();
        }
        return stemOf(configName);
    }

    /** 目标当前的设备名；没在运行就用配置文件名 stem。 */
    private String deviceNameOf(String key, String configName) {
        var session = this.devices.sessionOf(key);
        if (session != null && !session.deviceName().isBlank()) {
            return session.deviceName();
        }
        return stemOf(configName);
    }

    private String targetText(String name) {
        ConfigSnapshot snapshot = this.configs.readSnapshot(name);
        return snapshot == null ? null : snapshot.text();
    }

    /** 从 {@code cursor} 起找第一个未被占用的端口；1..65535 用尽返回 -1。 */
    static int nextFreePort(Set<Integer> used, int cursor) {
        int port = Math.max(1, cursor);
        while (port <= 65_535 && used.contains(port)) {
            port++;
        }
        return port <= 65_535 ? port : -1;
    }

    /** 读目标配置里的监听地址；解析不了用兜底值（随后校验会报具体错误）。 */
    private static String bindHostOf(String text, String fallback) {
        try {
            JsonHub root = JsonHub.fromJson(text);
            JsonHub session = root.get("session");
            if (session != null && session.isObject()) {
                JsonHub value = session.get("bindHost");
                if (value != null) {
                    String host = value.optionalString().orElse("").trim();
                    return host.isEmpty() ? fallback : host;
                }
            }
        } catch (RuntimeException ignored) {
            /* 交给 validate 报语法错误 */
        }
        return fallback;
    }

    /** 读目标配置里的主被动标志；解析不了按被动（与配置层默认一致）。 */
    private static boolean passiveOf(String text, boolean fallback) {
        try {
            JsonHub root = JsonHub.fromJson(text);
            JsonHub session = root.get("session");
            if (session != null && session.isObject()) {
                JsonHub value = session.get("passive");
                if (value != null) {
                    return value.optionalBoolean().orElse(fallback);
                }
            }
        } catch (RuntimeException ignored) {
            /* 交给 validate 报语法错误 */
        }
        return fallback;
    }

    private static String stemOf(String configName) {
        return configName.endsWith(".json")
                ? configName.substring(0, configName.length() - ".json".length())
                : configName;
    }

    private static DeviceBatchResult failedAll(String action, List<String> keys,
                                               int status, String error, String message) {
        List<String> items = new ArrayList<>(keys.size());
        for (String key : keys) {
            items.add(item(key, false, status, error, message));
        }
        return new DeviceBatchResult(action, 0, keys.size(),
                envelope(action, 0, keys.size(), items));
    }

    private static DeviceBatchResult result(String action, int total, int succeeded, List<String> items) {
        return new DeviceBatchResult(action, succeeded, total - succeeded,
                envelope(action, succeeded, total - succeeded, items));
    }

    private static String envelope(String action, int succeeded, int failed, List<String> items) {
        return "{\"ok\":true,\"action\":" + RuntimeJson.quote(action)
                + ",\"succeeded\":" + succeeded + ",\"failed\":" + failed
                + ",\"results\":[" + String.join(",", items) + "]}";
    }

    private static String item(String device, boolean ok, int status, String error, String message) {
        StringBuilder sb = new StringBuilder(96);
        sb.append("{\"device\":").append(RuntimeJson.quote(device))
                .append(",\"ok\":").append(ok)
                .append(",\"status\":").append(status)
                .append(",\"error\":").append(RuntimeJson.quote(error == null ? "" : error));
        if (message != null && !message.isBlank()) {
            sb.append(",\"message\":").append(RuntimeJson.quote(message));
        }
        return sb.append('}').toString();
    }

    /** {@link SessionOutcome} → 逐项 HTTP 状态（批量请求本身仍回 200）。 */
    private static int statusOf(SessionOutcome outcome) {
        return switch (outcome) {
            case OK -> 200;
            case UNKNOWN_SESSION -> 404;
            case NOT_RELOADABLE, NOT_CONNECTED, NOT_ONLINE, CONFLICT -> 409;
            case FAILED -> 502;
        };
    }

    private static String errorOf(SessionOutcome outcome) {
        return switch (outcome) {
            case OK -> "";
            case UNKNOWN_SESSION -> "device-not-running";
            case NOT_RELOADABLE -> "not-reloadable";
            case NOT_CONNECTED -> "not-connected";
            case NOT_ONLINE -> "not-online";
            case CONFLICT -> "conflict";
            case FAILED -> "failed";
        };
    }

    /** {@link ConfigOutcome} → 逐项 HTTP 状态。 */
    private static int statusOf(ConfigOutcome outcome) {
        return switch (outcome) {
            case OK -> 200;
            case NOT_FOUND -> 404;
            case INVALID -> 422;
            case CONFLICT -> 409;
            case FAILED -> 500;
        };
    }

    private static String errorOf(ConfigOutcome outcome) {
        return switch (outcome) {
            case OK -> "";
            case NOT_FOUND -> "config-not-found";
            case INVALID -> "config-invalid";
            case CONFLICT -> "conflict";
            case FAILED -> "failed";
        };
    }
}

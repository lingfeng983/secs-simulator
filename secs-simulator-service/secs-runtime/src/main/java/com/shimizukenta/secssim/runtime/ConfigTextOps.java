package com.shimizukenta.secssim.runtime;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.jsonhub.JsonHubBuilder;
import com.shimizukenta.jsonhub.JsonObjectPair;
import com.shimizukenta.jsonhub.JsonString;
import com.shimizukenta.secssim.app.config.ConfigException;
import com.shimizukenta.secssim.app.config.SessionConfigJson;
import com.shimizukenta.secssim.core.domain.EquipmentConstantDef;

/**
 * 配置文本改写与文件名校验的纯函数集合（从 {@link ConfigStore} 拆出）。
 *
 * <p>只做 JSON 文本层的局部替换、常量合并与文件名判据，不触碰存储与日志；
 * 所有方法保持原有语义：解析失败时尽量原样返回或抛出，由调用方统一校验报错。</p>
 */
final class ConfigTextOps {

    /** 配置文件名后缀。 */
    static final String CONFIG_SUFFIX = ".json";

    private ConfigTextOps() {
    }

    /**
     * 换掉正文里的身份字段：{@code session.id} 与 {@code equipment.name}。
     *
     * @param text        正文
     * @param sessionId   session.id
     * @param deviceName  equipment.name
     * @return 新正文；解析不了时原样返回，交给后续校验报错
     */
    static String rewriteIdentity(String text, String sessionId, String deviceName) {
        try {
            JsonHub root = JsonHub.fromJson(text);
            if (!root.isObject()) {
                return text;
            }
            JsonHubBuilder b = JsonHub.getBuilder();
            List<JsonObjectPair> pairs = new ArrayList<>();
            for (JsonString key : root.keySet()) {
                String field = key.unescaped();
                if ("session".equals(field) && root.get(field).isObject()) {
                    JsonHub session = root.get(field);
                    List<JsonObjectPair> sessionPairs = new ArrayList<>();
                    for (JsonString sessionKey : session.keySet()) {
                        String nameKey = sessionKey.unescaped();
                        sessionPairs.add("id".equals(nameKey)
                                ? b.pair("id", sessionId)
                                : b.pair(nameKey, session.get(nameKey)));
                    }
                    pairs.add(b.pair("session", b.object(sessionPairs)));
                } else if ("equipment".equals(field) && root.get(field).isObject()) {
                    JsonHub equipment = root.get(field);
                    List<JsonObjectPair> equipmentPairs = new ArrayList<>();
                    for (JsonString equipmentKey : equipment.keySet()) {
                        String nameKey = equipmentKey.unescaped();
                        equipmentPairs.add("name".equals(nameKey)
                                ? b.pair("name", deviceName)
                                : b.pair(nameKey, equipment.get(nameKey)));
                    }
                    pairs.add(b.pair("equipment", b.object(equipmentPairs)));
                } else {
                    pairs.add(b.pair(field, root.get(field)));
                }
            }
            return b.object(pairs).toJson();
        } catch (RuntimeException e) {
            /* 原样交给校验报错 */
            return text;
        }
    }

    /**
     * 换掉连接参数：{@code session} 段的 id / port / bindHost / passive / deviceId。
     *
     * <p>缺哪个键就补哪个键，已有键原位替换——不重排其它字段，
     * 也不把配置里没写的键变成"不存在"。</p>
     *
     * @param text       正文
     * @param sessionId  session.id
     * @param deviceName equipment.name
     * @param port       端口
     * @param bindHost   绑定地址
     * @param passive    是否被动
     * @param deviceId   device-id
     * @return 新正文；解析不了时原样返回，交给后续校验报错
     */
    static String rewriteConnection(String text, String sessionId, String deviceName,
                                    int port, String bindHost, boolean passive, int deviceId) {
        try {
            JsonHub root = JsonHub.fromJson(text);
            if (!root.isObject()) {
                return text;
            }
            JsonHubBuilder b = JsonHub.getBuilder();
            String host = bindHost == null || bindHost.isBlank() ? "0.0.0.0" : bindHost.trim();
            JsonHub session = root.get("session");
            if (session == null || !session.isObject()) {
                session = b.emptyObject();
            }
            /* 先按原顺序改写已有键，再补上模板里没写的键：
               模板骨架都带这五个字段，补键只会发生在自定义模板上 */
            JsonHub newSession = withSessionFields(session, b, sessionId, port, host, passive, deviceId);
            JsonHub equipment = root.get("equipment");
            JsonHub newEquipment = equipment == null || !equipment.isObject()
                    ? b.object(List.of(b.pair("name", deviceName)))
                    : withStringField(equipment, b, "name", deviceName);
            List<JsonObjectPair> pairs = new ArrayList<>();
            boolean sessionDone = false;
            boolean equipmentDone = false;
            for (JsonString key : root.keySet()) {
                String field = key.unescaped();
                if ("session".equals(field)) {
                    pairs.add(b.pair("session", newSession));
                    sessionDone = true;
                } else if ("equipment".equals(field)) {
                    pairs.add(b.pair("equipment", newEquipment));
                    equipmentDone = true;
                } else {
                    pairs.add(b.pair(field, root.get(field)));
                }
            }
            if (!sessionDone) {
                pairs.add(0, b.pair("session", newSession));
            }
            if (!equipmentDone) {
                pairs.add(b.pair("equipment", newEquipment));
            }
            return b.object(pairs).toJson();
        } catch (RuntimeException e) {
            /* 原样交给校验报错 */
            return text;
        }
    }

    /**
     * 用一个字符串值替换对象里的某个键，其余键序与内容原样保留。
     *
     * @param object 对象
     * @param b      构造器
     * @param field  键名
     * @param value  新值
     * @return 新对象；原对象没有这个键时补在末尾
     */
    private static JsonHub withStringField(JsonHub object, JsonHubBuilder b, String field, String value) {
        List<JsonObjectPair> pairs = new ArrayList<>();
        boolean replaced = false;
        for (JsonString key : object.keySet()) {
            String name = key.unescaped();
            if (field.equals(name)) {
                pairs.add(b.pair(name, value));
                replaced = true;
            } else {
                pairs.add(b.pair(name, object.get(name)));
            }
        }
        if (!replaced) {
            pairs.add(b.pair(field, value));
        }
        return b.object(pairs);
    }

    /** 按原键序改写 {@code session} 段的五个连接字段，缺的补在末尾。 */
    private static JsonHub withSessionFields(JsonHub session, JsonHubBuilder b, String sessionId,
                                             int port, String host, boolean passive, int deviceId) {
        List<JsonObjectPair> pairs = new ArrayList<>();
        boolean id = false;
        boolean portDone = false;
        boolean hostDone = false;
        boolean passiveDone = false;
        boolean deviceDone = false;
        for (JsonString key : session.keySet()) {
            String field = key.unescaped();
            switch (field) {
                case "id" -> {
                    pairs.add(b.pair("id", sessionId));
                    id = true;
                }
                case "port" -> {
                    pairs.add(b.pair("port", port));
                    portDone = true;
                }
                case "bindHost" -> {
                    pairs.add(b.pair("bindHost", host));
                    hostDone = true;
                }
                case "passive" -> {
                    pairs.add(b.pair("passive", passive));
                    passiveDone = true;
                }
                case "deviceId" -> {
                    pairs.add(b.pair("deviceId", deviceId));
                    deviceDone = true;
                }
                default -> pairs.add(b.pair(field, session.get(field)));
            }
        }
        if (!id) {
            pairs.add(0, b.pair("id", sessionId));
        }
        if (!portDone) {
            pairs.add(b.pair("port", port));
        }
        if (!hostDone) {
            pairs.add(b.pair("bindHost", host));
        }
        if (!passiveDone) {
            pairs.add(b.pair("passive", passive));
        }
        if (!deviceDone) {
            pairs.add(b.pair("deviceId", deviceId));
        }
        return b.object(pairs);
    }

    /** 把常量快照合并进配置正文（只动 equipment.constants，其余逐字保留）；解析失败拒绝覆盖。 */
    static String mergeConstants(String name, String text, Map<Integer, EquipmentConstantDef> constants) throws java.io.IOException {
        JsonHub root;
        try {
            root = JsonHub.fromJson(text);
        } catch (RuntimeException e) {
            /* 解析失败就不覆盖：宁可写失败，也不要把原文弄丢 */
            throw new java.io.IOException("配置无法解析，拒绝覆盖 " + name + ": " + e.getMessage(), e);
        }
        if (!root.isObject() || !root.containsKey("equipment") || !root.get("equipment").isObject()) {
            throw new java.io.IOException("配置没有 equipment 段，拒绝覆盖 " + name);
        }

        JsonHubBuilder b = JsonHub.getBuilder();
        JsonHub equipment = root.get("equipment");
        List<JsonObjectPair> equipmentPairs = new ArrayList<>();
        boolean replaced = false;

        for (JsonString key2 : equipment.keySet()) {
            String field = key2.unescaped();
            if ("constants".equals(field)) {
                equipmentPairs.add(b.pair(field, SessionConfigJson.constantsJson(constants.values(), b)));
                replaced = true;
            } else {
                equipmentPairs.add(b.pair(field, equipment.get(field)));
            }
        }
        if (!replaced) {
            equipmentPairs.add(b.pair("constants", SessionConfigJson.constantsJson(constants.values(), b)));
        }

        JsonHub newEquipment = b.object(equipmentPairs);
        List<JsonObjectPair> rootPairs = new ArrayList<>();
        for (JsonString key2 : root.keySet()) {
            String field = key2.unescaped();
            rootPairs.add(b.pair(field, "equipment".equals(field) ? newEquipment : root.get(field)));
        }
        return b.object(rootPairs).prettyPrint();
    }

    /**
     * 校验配置文件名，只允许文件名。
     *
     * @param name  请求给的名字
     * @param field 出错时要指出的字段路径
     * @return 去掉首尾空白后的文件名
     * @throws ConfigException 名字为空、后缀不对或带路径
     */
    static String requireFileName(String name, String field) throws ConfigException {
        String trimmed = name == null ? "" : name.trim();
        if (trimmed.isEmpty()) {
            throw new ConfigException(field, "不能为空");
        }
        if (!trimmed.endsWith(CONFIG_SUFFIX)) {
            throw new ConfigException(field, "必须是 " + CONFIG_SUFFIX + " 文件");
        }
        if (trimmed.contains("/") || trimmed.contains("\\") || trimmed.contains("..") || trimmed.contains(":")) {
            throw new ConfigException(field, "只能是 --work-dir 下的文件名，不能带路径");
        }

        try {
            Path.of(trimmed);
        } catch (java.nio.file.InvalidPathException e) {
            throw new ConfigException(field, "不是合法的文件名");
        }
        return trimmed;
    }

    /** v1 文件名 → 设备 key（去掉 .json 的 stem）。 */
    static String keyOf(String name) throws ConfigException {
        String trimmed = requireFileName(name, "$.name");
        return trimmed.substring(0, trimmed.length() - CONFIG_SUFFIX.length());
    }

    /** 配置名 → 设备 stem。 */
    static String stemOf(String name) throws ConfigException {
        return keyOf(name);
    }

    /** JSON 字符串转义；只处理会破坏 JSON 结构的字符，中文原样保留。 */
    static String escape(String value) {
        StringBuilder sb = new StringBuilder(value.length() + 8);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '\\' -> sb.append("\\\\");
                case '"' -> sb.append("\\\"");
                case '\r' -> sb.append("\\r");
                case '\n' -> sb.append("\\n");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format(java.util.Locale.ROOT, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.toString();
    }
}

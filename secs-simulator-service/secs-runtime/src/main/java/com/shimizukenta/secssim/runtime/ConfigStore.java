package com.shimizukenta.secssim.runtime;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

import com.shimizukenta.jsonhub.JsonHub;
import com.shimizukenta.jsonhub.JsonHubBuilder;
import com.shimizukenta.jsonhub.JsonObjectPair;
import com.shimizukenta.jsonhub.JsonString;
import com.shimizukenta.secssim.api.http.ConfigResult;
import com.shimizukenta.secssim.app.config.ConfigException;
import com.shimizukenta.secssim.app.config.SessionConfig;
import com.shimizukenta.secssim.app.config.SessionConfigJson;
import com.shimizukenta.secssim.app.log.Log;
import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.domain.EquipmentConstantDef;
import com.shimizukenta.secssim.store.ConfigRepository;
import com.shimizukenta.secssim.store.StoreException;
import com.shimizukenta.secssim.store.TemplateRepository;

/**
 * 配置门面（3.0 / ADR 0017）：v1 的「work-dir 文件」语义原样保留，
 * 存储换成 config.db 的 config_document。
 *
 * <p><b>正文仍是权威</b>：编辑器操作的还是原始 JSON 文本，不经过领域模型往返；
 * <b>先校验再入库</b>的判据不变。文件名（{@code line1.json}）继续是 v1 的身份——
 * 门面把它映射成设备名（文件名 stem），正文与版本存
 * {@code config_document}，修改时间用 {@code updated_at}（毫秒）承担 If-Match
 * （设计 §2.5 的 v1 兼容规则）。设备实体 id（{@code dev_} ULID）只在需要
 * 跨表引用时使用，不再参与文件名解析。</p>
 *
 * <p>S2F15 的常量回写走 {@link #writeConstants}：只替换 constants 子树、
 * 升版本但不写快照、不产生配置漂移（{@link ConfigRepository#updateConstants}）。</p>
 */
public final class ConfigStore {

    /** 配置文件名后缀。 */
    private static final String CONFIG_SUFFIX = ".json";

    private final ConfigRepository repository;
    private final TemplateRepository templates;
    private final Path workDir;
    /** 配置名 → 端口解析结果；按 updated_at 失效，列表轮询不会每次重解析全量配置。 */
    private final Map<String, PortCache> portCache = new java.util.concurrent.ConcurrentHashMap<>();

    /**
     * 创建配置门面。
     *
     * @param repository 配置仓储
     * @param templates  设备模板仓储
     * @param workDir    工作目录（模板、日志等运行期文件仍在它下面）
     */
    public ConfigStore(ConfigRepository repository, TemplateRepository templates, Path workDir) {
        this.repository = repository;
        this.templates = templates;
        this.workDir = workDir;
    }

    /** 配置目录。 */
    public Path workDir() {
        return this.workDir;
    }

    /**
     * 全部配置（按名称排序）。
     *
     * <p>3.0 里这就是设备列表：设备名 + {@code .json} 就是 v1 的「配置文件名」。</p>
     */
    public List<Entry> list() {
        List<Entry> entries = new ArrayList<>();
        for (ConfigRepository.DeviceView device : this.repository.listDevices()) {
            java.util.Optional<ConfigRepository.DocumentView> document =
                    this.repository.readDocument(device.name());
            String body = document
                    .map(ConfigRepository.DocumentView::body)
                    .orElse("");
            /* modifiedMs 取 config_document.updated_at，与 If-Match 在 saveDocument 里比对的
               是同一列；device.updated_at 由 touchDevice 单独取时间戳写，与正文的 updated_at
               不保证相等（同毫秒时可能小 1ms），列表页的 modifiedMs 若取它，客户端把目录里的值
               当 If-Match 带回来就会被判成冲突。没有正文时退回 device.updated_at。 */
            long modifiedMs = document.map(ConfigRepository.DocumentView::updatedAt)
                    .orElse(device.updatedAt());
            String name = device.name() + CONFIG_SUFFIX;
            entries.add(new Entry(name, body.getBytes(StandardCharsets.UTF_8).length,
                    modifiedMs, device.templateId() == null ? "" : device.templateId(),
                    portOf(name, body, modifiedMs), device.revision()));
        }
        entries.sort(Comparator.comparing(Entry::name));
        return entries;
    }

    /**
     * 配置里的监听端口。
     *
     * <p>列表页要显示"启动后会占哪个端口"，而端口只存在配置正文里。
     * 逐台读全文是前端当初被迫做的事（N 台设备 N 次请求），这里把解析
     * 结果缓存在进程内：同一份配置（{@code updated_at} 未变）只解析一次，
     * 配置一改版本号就变，缓存自然失效。</p>
     *
     * @return 端口；配置坏掉或端口非法时返回 0（界面退回运行态数据）
     */
    private int portOf(String name, String body, long updatedAt) {
        PortCache cached = this.portCache.get(name);
        if (cached != null && cached.updatedAt() == updatedAt) {
            return cached.port();
        }
        int port = 0;
        try {
            int candidate = SessionConfigJson.parse(body).spec().port();
            if (candidate >= 1 && candidate <= 65535) {
                port = candidate;
            }
        } catch (RuntimeException e) {
            /* 配置当前不合法：端口未知就够了，别让一份坏配置拖垮整个目录列表 */
        }
        this.portCache.put(name, new PortCache(updatedAt, port));
        return port;
    }

    /** 端口解析缓存：跟着配置的 {@code updated_at} 失效。 */
    private record PortCache(long updatedAt, int port) {
    }

    /**
     * 设备实体 id（{@code dev_} ULID）。
     *
     * <p>运行态（device_link / 台账 / 钉值）一律按设备 id 归属；会话只记配置名，
     * 需要落运行态时经这里换算。接受配置名（{@code x.json}）、文件名 stem
     * （{@code x}）或设备 id 三种写法，配置不存在返回 {@code empty}。</p>
     *
     * @param key 配置名 / stem / 设备 id
     * @return 设备 id
     */
    public java.util.Optional<String> deviceIdOf(String key) {
        String trimmed = key == null ? "" : key.trim();
        if (trimmed.endsWith(CONFIG_SUFFIX)) {
            trimmed = trimmed.substring(0, trimmed.length() - CONFIG_SUFFIX.length());
        }
        if (trimmed.isEmpty()) {
            return java.util.Optional.empty();
        }
        return this.repository.findDevice(trimmed).map(ConfigRepository.DeviceView::id);
    }

    /** 目录内容的 JSON 数组（与 v1 形状一致）。 */
    public String listJson() {
        StringBuilder sb = new StringBuilder("[");
        boolean first = true;
        for (Entry entry : this.list()) {
            if (!first) {
                sb.append(',');
            }
            first = false;
            sb.append("{\"name\":\"").append(escape(entry.name()))
                    .append("\",\"sizeBytes\":").append(entry.sizeBytes())
                    .append(",\"modifiedMs\":").append(entry.modifiedMs())
                    .append(",\"port\":").append(entry.port())
                    .append(",\"revision\":").append(entry.revision())
                    .append(",\"template\":\"").append(escape(entry.template()))
                    .append("\"}");
        }
        return sb.append(']').toString();
    }

    /**
     * 一次读取正文与修改时间（编辑器保存的并发基准）。
     *
     * @param name 文件名
     * @return 快照；设备不存在或名字非法返回 {@code null}
     */
    public com.shimizukenta.secssim.api.http.ApiContext.ConfigSnapshot readSnapshot(String name) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return null;
        }
        return this.repository.readDocument(key)
                .map(doc -> new com.shimizukenta.secssim.api.http.ApiContext.ConfigSnapshot(
                        doc.body(), doc.updatedAt()))
                .orElse(null);
    }

    /** 取一份配置的最后「修改时间」（= 文档 updated_at，epoch 毫秒）。 */
    public Long modifiedMs(String name) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return null;
        }
        return this.repository.readDocument(key)
                .map(ConfigRepository.DocumentView::updatedAt)
                .orElse(null);
    }

    /** 一个配置文件的元信息。 */
    public record Entry(String name, long sizeBytes, long modifiedMs, String template, int port, long revision) {
    }

    /** 读原始文本。 */
    public String read(String name) throws ConfigException, IOException {
        String key = keyOf(name);
        return this.repository.readDocument(key)
                .map(ConfigRepository.DocumentView::body)
                .orElseThrow(() -> new ConfigException("$.name", "配置不存在: " + name));
    }

    /**
     * 校验一段配置文本（不落盘）。
     *
     * <p>判据与 {@code SessionLauncher.prepare} 一致：解析 + 编译设备模型。
     * 静态方法保留：TemplateStore 与接口校验共用这一份。</p>
     *
     * @param text JSON 文本
     * @return 问题列表；空表示合法
     */
    public static List<String> validate(String text) {
        SessionConfig config;
        try {
            config = SessionConfigJson.parse(text);
        } catch (ConfigException e) {
            return List.of(e.getMessage());
        } catch (RuntimeException e) {
            return List.of("解析失败：" + e);
        }

        CompilationResult compiled;
        try {
            compiled = config.compile();
        } catch (RuntimeException e) {
            return List.of("编译失败：" + e);
        }
        if (!compiled.ok()) {
            return compiled.errors().stream().map(Object::toString).toList();
        }

        return List.of();
    }

    /** 新建一份配置，内容是能直接编译的骨架。 */
    public ConfigResult create(String name) {
        return this.create(name, DeviceTemplates.BARE_ID);
    }

    /**
     * 按内置设备模板新建一份配置（= 新建设备实体）。
     *
     * @param name       文件名
     * @param templateId 模板标识；未知模板按非法请求拒绝
     * @return 结果
     */
    public ConfigResult create(String name, String templateId) {
        String stem;
        try {
            stem = stemOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }
        if (this.repository.findDevice(stem).isPresent()) {
            return ConfigResult.conflict("已经有同名的配置了: " + name);
        }
        String text = DeviceTemplates.json(templateId, name).orElse(null);
        if (text == null) {
            return ConfigResult.invalid(List.of(
                    "未知模板: " + templateId + "（可用: " + DeviceTemplates.ids() + "）"));
        }
        return this.createFromTemplateText(name, text, templateId);
    }

    /** 用任意模板文本新建配置：先补顶层 {@code template} 标记，再校验、入库。 */
    public ConfigResult createFromText(String name, String text, String templateId) {
        String stem;
        try {
            stem = stemOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }
        if (this.repository.findDevice(stem).isPresent()) {
            return ConfigResult.conflict("已经有同名的配置了: " + name);
        }
        String marked = TemplateStore.withTemplate(text, templateId);
        List<String> problems = validate(marked);
        if (!problems.isEmpty()) {
            Log.error("配置骨架生成失败: " + name, null);
            return ConfigResult.invalid(problems);
        }
        try {
            this.repository.createDevice(stem, templateId, marked, true, "ui");
            Log.info("已新建配置: " + name);
            return ConfigResult.ok();
        } catch (StoreException e) {
            Log.error("新建配置失败: " + name, e);
            return ConfigResult.failed(e.getMessage());
        }
    }

    /** 用自定义模板新建设备：把 session.id / equipment.name 改成名 stem，保证设备名与文件名一致。 */
    public ConfigResult createFromTemplateText(String name, String text, String templateId) {
        String stem;
        try {
            stem = stemOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }
        return this.createFromText(name, rewriteIdentity(text, stem, stem), templateId);
    }

    /**
     * 按模板新建一台设备，设备名与配置文件名可以不同。
     *
     * <p>批量新建要的正是这个：文件名是「前缀+序号」（清单里的唯一键），
     * 设备名也是「前缀+序号」，但两者都取自同一份模板正文，
     * {@code session.id} 还要跟着文件名走。</p>
     *
     * <p>连接参数按参数覆盖，{@code deviceId} 由调用方给（批量新建恒为 0）。
     * 覆盖只写进这份配置正文——它就是这台设备自己的定义，不像
     * {@code SessionOverrides} 那样只在运行期生效。</p>
     *
     * @param name       配置文件名（{@code dev-1.json}）
     * @param templateId 设备模板标识
     * @param deviceName 设备名（{@code equipment.name}）；空串取文件名主名
     * @param port       HSMS 端口（1–65535）
     * @param bindHost   监听/连接地址；空串按 {@code 0.0.0.0}
     * @param passive    是否被动监听
     * @param deviceId   device-id（0–32767）
     * @return 结果
     */
    public ConfigResult createNamed(String name, String templateId, String deviceName,
                                    int port, String bindHost, boolean passive, int deviceId) {
        String stem;
        try {
            stem = stemOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }
        if (this.repository.findDevice(stem).isPresent()) {
            return ConfigResult.conflict("已经有同名的配置了: " + name);
        }
        String text = DeviceTemplates.json(templateId, name).orElse(null);
        if (text == null) {
            return ConfigResult.invalid(List.of(
                    "未知模板: " + templateId + "（可用: " + DeviceTemplates.ids() + "）"));
        }
        String wanted = deviceName == null || deviceName.isBlank() ? stem : deviceName.trim();
        String patched = rewriteConnection(text, stem, wanted, port, bindHost, passive, deviceId);
        return this.createFromText(name, patched, templateId);
    }

    /**
     * 换掉正文里的身份字段：{@code session.id} 与 {@code equipment.name}。
     *
     * @param text       正文
     * @param sessionId  session.id
     * @param deviceName equipment.name
     * @return 新正文；解析不了时原样返回，交给后续校验报错
     */
    private static String rewriteIdentity(String text, String sessionId, String deviceName) {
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

    /**
     * 删除一份配置（= 从设备清单里删掉一台设备）。
     *
     * <p>只做软删：设备从列表里消失、名字可以再用，正文与版本历史留在库里。
     * 调用方必须先停掉这台设备的会话——配置删了端口还在监听，
     * 界面上就会出现"清单里没有、端口却占着"的幽灵设备。</p>
     *
     * @param name 文件名
     * @return 结果
     */
    public ConfigResult delete(String name) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }
        try {
            if (!this.repository.deleteDevice(key)) {
                return ConfigResult.notFound("配置不存在: " + name);
            }
            Log.info("已删除配置: " + name);
            return ConfigResult.ok();
        } catch (StoreException e) {
            Log.error("删除配置失败: " + name, e);
            return ConfigResult.failed(e.getMessage());
        }
    }

    /**
     * 分段保存（2026-11-18 配置按页保存）：正文由 {@link ConfigSectionPatcher}
     * 按段替换后交过来，这里做整份编译与入库。
     *
     * <p>判据与整份保存完全一致——计划引用的 CEID、周期事件的 CEID、报告引用的
     * SVID / {@code ctx.*} 这些跨段关系只有整份编译才查得出。</p>
     *
     * @param name               文件名
     * @param text               替换后的整份正文
     * @param expectedModifiedMs If-Match 带回的修改时间；null 不检查
     * @param note               版本备注（{@code section:cycle} 之类）
     * @return 校验/入库结果
     */
    public ConfigResult saveSections(String name, String text, Long expectedModifiedMs, String note) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }

        List<String> problems = validate(text);
        if (!problems.isEmpty()) {
            return ConfigResult.invalid(problems);
        }

        try {
            if (this.repository.findDevice(key).isEmpty()) {
                return ConfigResult.notFound("配置不存在: " + name);
            }
            this.repository.saveDocument(key, text, null, expectedModifiedMs, "ui",
                    note == null ? "" : note);
            Log.info("配置分段已保存: " + name + " (" + note + ")");
            return ConfigResult.ok();
        } catch (StoreException e) {
            if (e.kind() == StoreException.Kind.CONFLICT) {
                return ConfigResult.conflict(e.getMessage());
            }
            Log.error("配置分段保存失败: " + name, e);
            return ConfigResult.failed(e.getMessage());
        }
    }

    /** 当前版本号（分段保存的响应里回给前端做下一次 If-Match 基准）。 */
    public Long revision(String name) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return null;
        }
        return this.repository.readDocument(key)
                .map(ConfigRepository.DocumentView::revision)
                .orElse(null);
    }

    /**
     * 保存配置：先校验，通过后入库（无并发检查）。
     */
    public ConfigResult save(String name, String text) {        return this.save(name, text, null);
    }

    /**
     * 保存配置（带并发保护）。
     *
     * <p>{@code expectedModifiedMs} 非空时（If-Match 带回的修改时间），与文档的
     * {@code updated_at} 比对——不等说明别的窗口/进程改过，拒绝覆盖并回 CONFLICT。</p>
     *
     * @param name               文件名
     * @param text               JSON 文本
     * @param expectedModifiedMs 期望的最后修改时间；null 表示不检查
     * @return 校验/入库结果，问题清单随结果带回
     */
    public ConfigResult save(String name, String text, Long expectedModifiedMs) {
        return this.save(name, text, expectedModifiedMs, "");
    }

    /**
     * 保存正文并记一条版本备注（回滚等需要说明来由的写入口）。
     *
     * @param name               文件名
     * @param text               JSON 文本
     * @param expectedModifiedMs 期望的最后修改时间；null 表示不检查
     * @param note               版本备注（写进 config_revision）
     * @return 校验/入库结果
     */
    public ConfigResult save(String name, String text, Long expectedModifiedMs, String note) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }

        List<String> problems = validate(text);
        if (!problems.isEmpty()) {
            /* 存一份编译不过的配置，等于给下一次启动埋雷 */
            return ConfigResult.invalid(problems);
        }

        try {
            if (this.repository.findDevice(key).isEmpty()) {
                /* v1 语义保留：save 可以从零建一份配置（模板编辑器场景） */
                this.repository.createDevice(key, null, text, true, "ui");
            } else {
                this.repository.saveDocument(key, text, null, expectedModifiedMs, "ui", note);
            }
            Log.info("配置已保存: " + name);
            return ConfigResult.ok();
        } catch (StoreException e) {
            if (e.kind() == StoreException.Kind.CONFLICT) {
                return ConfigResult.conflict(e.getMessage());
            }
            Log.error("配置保存失败: " + name, e);
            return ConfigResult.failed(e.getMessage());
        }
    }

    /**
     * 某一历史版本的原文（版本对比 / 回滚预览用）。
     *
     * @param name     文件名
     * @param revision 版本号
     * @return {@code {"revision":n,"body":"..."}}；配置或版本不存在返回 {@code null}
     */
    public String revisionJson(String name, long revision) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return null;
        }
        if (this.repository.findDevice(key).isEmpty()) {
            return null;
        }
        java.util.Optional<String> body = this.repository.readRevision(key, revision);
        if (body.isEmpty()) {
            return null;
        }
        com.shimizukenta.jsonhub.JsonHubBuilder b = com.shimizukenta.jsonhub.JsonHub.getBuilder();
        return b.object(
                b.pair("name", name),
                b.pair("revision", revision),
                b.pair("body", body.get())).toJson();
    }

    /**
     * 回滚到某一历史版本。
     *
     * <p>语义是「把那一版的正文当作一次新的保存」：产生新版本、不删除历史，
     * 所以回滚本身也能再被回滚。走 {@link #revertToRevision}（最终落到
     * {@link ConfigRepository#revertDocument}）而不是 {@link #save}：后者在
     * 「正文与当前逐字节相同」时会幂等短路，那样回滚到与当前同文的版本不会
     * 升版本、也不会留快照，界面却已经提示成功；回滚必须总留下新版本。
     * 新正文仍然要过编译校验，历史版本如果已不符合当前 schema，会以 422
     * 拒绝而不是把坏配置写进去。</p>
     *
     * @param name               文件名
     * @param revision           目标版本
     * @param expectedModifiedMs If-Match 带回的当前修改时间；null 不检查
     * @return 结果
     */
    public ConfigResult revert(String name, long revision, Long expectedModifiedMs) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return ConfigResult.notFound(e.getMessage());
        }
        if (this.repository.findDevice(key).isEmpty()) {
            return ConfigResult.notFound("配置不存在: " + name);
        }
        java.util.Optional<String> body = this.repository.readRevision(key, revision);
        if (body.isEmpty()) {
            return ConfigResult.notFound("版本不存在: v" + revision);
        }
        return this.revertToRevision(key, name, body.get(), revision, expectedModifiedMs);
    }

    /** 回滚写正文：校验 → revertDocument（强制升版本）→ 落日志/结果映射。 */
    private ConfigResult revertToRevision(String key, String name, String text, long revision,
                                          Long expectedModifiedMs) {
        List<String> problems = validate(text);
        if (!problems.isEmpty()) {
            return ConfigResult.invalid(problems);
        }
        try {
            this.repository.revertDocument(key, text, expectedModifiedMs, "ui", "回滚到 v" + revision);
            Log.info("配置已回滚: " + name + " -> v" + revision);
            return ConfigResult.ok();
        } catch (StoreException e) {
            if (e.kind() == StoreException.Kind.CONFLICT) {
                return ConfigResult.conflict(e.getMessage());
            }
            Log.error("配置回滚失败: " + name, e);
            return ConfigResult.failed(e.getMessage());
        }
    }

    /**
     * 把设备常量写回配置正文（S2F15 用）。
     *
     * <p>做法是「读正文 → 只替换 equipment.constants 节点 → 重新序列化 →
     * {@link ConfigRepository#updateConstants}」：其余段、未知键、schemaVersion
     * 全部原样保留。版本照常 +1，但不写快照、运行版本被追平——现场高频写常量
     * 不该产生永久「配置待生效」，也不该撑爆版本历史（设计 §2.3.2）。</p>
     *
     * @param name      配置名（文件名）
     * @param constants ECID → 常量（调用方传入的是快照）
     * @throws IOException 读不了、解析不了或写不了
     */
    public void writeConstants(String name, Map<Integer, EquipmentConstantDef> constants) throws IOException {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            throw new IOException(e.getMessage(), e);
        }
        /* 读改写要带版本基准（评审 2026-11-24 S3）：读与写之间用户可能保存了新正文，
           无基准的覆盖会静默丢掉用户编辑。冲突时重读重算再试，最多 3 次；
           仍冲突就放弃——S2F15 回失败比覆盖用户编辑好。 */
        for (int attempt = 0; attempt < 3; attempt++) {
            ConfigRepository.DocumentView doc = this.repository.readDocument(key)
                    .orElseThrow(() -> new IOException("读不了配置 " + name + ": 设备不存在"));
            String newBody = mergeConstants(name, doc.body(), constants);
            try {
                this.repository.updateConstants(key, newBody, doc.revision(), "device");
                return;
            } catch (StoreException e) {
                if (e.kind() == StoreException.Kind.CONFLICT && attempt < 2) {
                    Log.warn("常量回写遇到并发编辑，重读重试 " + name + "（第 " + (attempt + 1) + " 次）");
                    continue;
                }
                throw new IOException("常量落库失败: " + e.getMessage(), e);
            }
        }
    }

    /** 把常量快照合并进配置正文（只动 equipment.constants，其余逐字保留）；解析失败拒绝覆盖。 */
    private static String mergeConstants(String name, String text, Map<Integer, EquipmentConstantDef> constants) throws IOException {
        JsonHub root;
        try {
            root = JsonHub.fromJson(text);
        } catch (RuntimeException e) {
            /* 解析失败就不覆盖：宁可写失败，也不要把原文弄丢 */
            throw new IOException("配置无法解析，拒绝覆盖 " + name + ": " + e.getMessage(), e);
        }
        if (!root.isObject() || !root.containsKey("equipment") || !root.get("equipment").isObject()) {
            throw new IOException("配置没有 equipment 段，拒绝覆盖 " + name);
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
     * 版本历史（新→旧；3.0 的 config_revision 快照）。
     *
     * @param name  文件名
     * @param limit 条数上限
     * @return JSON 数组；设备不存在返回 {@code null}
     */
    public String revisionsJson(String name, int limit) {
        String key;
        try {
            key = keyOf(name);
        } catch (ConfigException e) {
            return null;
        }
        if (this.repository.findDevice(key).isEmpty()) {
            return null;
        }
        com.shimizukenta.jsonhub.JsonHubBuilder b = com.shimizukenta.jsonhub.JsonHub.getBuilder();
        List<com.shimizukenta.jsonhub.JsonHub> items = new ArrayList<>();
        for (ConfigRepository.RevisionView revision : this.repository.listRevisions(key, Math.max(1, limit))) {
            items.add(b.object(
                    b.pair("revision", revision.revision()),
                    b.pair("sha256", revision.sha256()),
                    b.pair("createdAt", revision.createdAt()),
                    b.pair("createdBy", revision.createdBy()),
                    b.pair("note", revision.note())));
        }
        return b.object(b.pair("revisions", b.array(items))).toJson();
    }

    /**
     * 校验配置文件名，只允许文件名（静态保留：SessionLauncher 共用这一份判据）。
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

    /** 校验名字并定位设备 key（stem）；设备不存在抛 ConfigException。 */
    String resolve(String name) throws ConfigException {
        String key = keyOf(name);
        if (this.repository.findDevice(key).isEmpty()) {
            throw new ConfigException("$.name", "配置不存在: " + name);
        }
        return key;
    }

    /** v1 文件名 → 设备 key（去掉 .json 的 stem）。 */
    private static String keyOf(String name) throws ConfigException {
        String trimmed = requireFileName(name, "$.name");
        return trimmed.substring(0, trimmed.length() - CONFIG_SUFFIX.length());
    }

    private static String stemOf(String name) throws ConfigException {
        String trimmed = requireFileName(name, "$.name");
        return trimmed.substring(0, trimmed.length() - CONFIG_SUFFIX.length());
    }

    /** JSON 字符串转义；只处理会破坏 JSON 结构的字符，中文原样保留。 */
    private static String escape(String value) {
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

package com.shimizukenta.secssim.runtime;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;

import com.shimizukenta.secssim.app.log.Log;

/**
 * 内置演示设备配置：classpath 上的 {@code defaults/demo-<类型>.json}。
 *
 * <p>与 {@link DeviceTemplates} 的分工：模板是「起点」，给要自己写配置的人一个骨架；
 * 演示设备是「样例」，给第一次打开界面的人一台<b>能直接看到数据在动</b>的设备——
 * 晶圆属性进报告、随时间变化的设备常量、多腔曲线，这三类数据各有一份。</p>
 *
 * <p>这两份 JSON 同时是测试资产（host-e2e 与原生 IT 用 {@code --config} 显式启动），
 * 所以它们一直留在 classpath 上、不参与播种；这里只是把「产品里也能一键建出来」
 * 这条路补上。</p>
 */
public final class DemoDevices {

    /** 资源路径前缀；类型只认 {@link #catalog()} 里的 id，不拿用户输入拼路径。 */
    private static final String RESOURCE_PREFIX = "defaults/demo-";

    /** 资源路径后缀。 */
    private static final String RESOURCE_SUFFIX = ".json";

    private static final List<Entry> CATALOG = List.of(
            new Entry("etch", "刻蚀演示",
                    "晶圆周期 + 三类数据：晶圆属性进报告、随时间变化的设备常量、双腔温度与压力"),
            new Entry("cvd", "CVD 演示",
                    "表达式 + 分段工艺：一个腔、分段曲线与片内事件"));

    private DemoDevices() {
    }

    /**
     * 目录里的一项。
     *
     * @param id          演示类型（请求里的 {@code kind} 字段）
     * @param label       界面显示名
     * @param description 一句话说明这份演示在演什么
     */
    public record Entry(String id, String label, String description) {
    }

    /** 全部演示类型。 */
    public static List<Entry> catalog() {
        return CATALOG;
    }

    /**
     * 按类型找一项（大小写不敏感）。
     *
     * @param kind 演示类型；空串返回空
     * @return 目录项；未知类型为空
     */
    public static Optional<Entry> find(String kind) {
        String wanted = kind == null ? "" : kind.trim();
        if (wanted.isEmpty()) {
            return Optional.empty();
        }
        return CATALOG.stream()
                .filter(entry -> entry.id().equalsIgnoreCase(wanted))
                .findFirst();
    }

    /** 供错误提示的类型清单，如 {@code etch / cvd}。 */
    public static String ids() {
        return String.join(" / ", CATALOG.stream().map(Entry::id).toList());
    }

    /**
     * 读一份演示配置的原文。
     *
     * @param kind 演示类型；未知类型或资源缺失返回空
     * @return Schema v7 JSON 文本
     */
    public static Optional<String> json(String kind) {
        Optional<Entry> entry = find(kind);
        if (entry.isEmpty()) {
            return Optional.empty();
        }
        String resource = RESOURCE_PREFIX + entry.get().id() + RESOURCE_SUFFIX;
        try (InputStream in = DemoDevices.class.getClassLoader().getResourceAsStream(resource)) {
            if (in == null) {
                Log.error("内置演示配置缺失: " + resource, null);
                return Optional.empty();
            }
            return Optional.of(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        } catch (IOException e) {
            /* 读失败按「这台建不出来」降级：调用方会把它记进 failed，界面照样能建另一台 */
            Log.error("读取内置演示配置失败: " + resource, e);
            return Optional.empty();
        }
    }
}

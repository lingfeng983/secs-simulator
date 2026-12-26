package com.shimizukenta.secssim.api.http;

import java.util.List;

/**
 * 创建演示设备（{@code POST /api/v2/devices/demo}）的结果。
 *
 * <p>演示设备与「按模板新建设备」不是一回事：模板是空骨架加几条示例变量，
 * 演示设备是<b>能直接看到三类数据在动</b>的完整配置（晶圆属性进报告、
 * 时间变化型设备常量、多腔曲线），第一次打开界面的人点一下就能看懂这台工具做什么。</p>
 *
 * <p>名字与端口由后端挑没被占用的：演示设备是「随手点一下」的东西，
 * 让用户先去查端口、再想名字，就把这一下的意义抹掉了。设备只入库、
 * 不启动（ADR-0019：启动是显式动作）。</p>
 */
public final class DemoDevice {

    private DemoDevice() {
    }

    /**
     * 建成的一台演示设备。
     *
     * @param name       配置文件名（{@code demo-etch.json}）
     * @param deviceName 设备名（{@code equipment.name}）
     * @param port       这台设备写进配置的 HSMS 端口
     * @param deviceId   这台设备的 device-id
     * @param kind       演示类型（{@code etch} / {@code cvd}）
     * @param label      演示类型的中文名
     */
    public record Created(String name, String deviceName, int port, int deviceId,
                          String kind, String label) {
    }

    /**
     * 没建成的一台演示设备。
     *
     * @param kind    演示类型
     * @param error   失败分类（{@code unknown-kind} / {@code resource-missing} / {@code invalid} / {@code failed}）
     * @param message 人话原因
     */
    public record Failed(String kind, String error, String message) {
    }

    /**
     * 一次创建的结果。
     *
     * @param created 建成的设备
     * @param failed  没建成的设备（含未知类型）
     */
    public record Result(List<Created> created, List<Failed> failed) {

        /**
         * 固化列表。
         *
         * @param created 建成的设备
         * @param failed  没建成的设备
         */
        public Result {
            created = List.copyOf(created);
            failed = List.copyOf(failed);
        }
    }
}

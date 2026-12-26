package com.shimizukenta.secssim.app.update;

/**
 * 当前版本到最新版本之间的一个发布（版本差异摘要里的一行）。
 *
 * <p>只看最新一版的说明不够：落后好几个版本的人点开更新弹窗，想知道的是
 * "从我现在这个版本升上去，中间都改了什么"，而不是最后一版那几行。</p>
 *
 * @param version     版本号（去掉前导 {@code v}）
 * @param name        发布标题
 * @param publishedAt 发布时间（GitHub 原文）
 * @param notes       发布说明正文（GitHub 原文）
 */
public record ReleaseChange(String version, String name, String publishedAt, String notes) {

    /** 空值归一。 */
    public ReleaseChange {
        version = version == null ? "" : version;
        name = name == null ? "" : name;
        publishedAt = publishedAt == null ? "" : publishedAt;
        notes = notes == null ? "" : notes;
    }
}

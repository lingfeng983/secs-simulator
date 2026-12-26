package com.shimizukenta.secssim.app.update;

import java.util.Locale;

/**
 * 版本号比较（够用的 SemVer 子集）。
 *
 * <p>项目版本形如 {@code 3.7.1}、{@code v3.6.0-rc1}。比较规则：
 * 去掉前导 {@code v}；点分核心段逐段按数字比较，缺段按 0；
 * 有 {@code -} 后缀的是预发布版，预发布版比同核心的正式版旧。</p>
 */
public final class UpdateVersions {

    private UpdateVersions() {
    }

    /**
     * 去掉首尾空白与前导 {@code v}/{@code V}。
     *
     * @param version 原始版本号
     * @return 归一化后的版本号
     */
    public static String normalize(String version) {
        String trimmed = version == null ? "" : version.trim();
        if (trimmed.startsWith("v") || trimmed.startsWith("V")) {
            return trimmed.substring(1).trim();
        }
        return trimmed;
    }

    /**
     * 比较两个版本号。
     *
     * @param left  左版本
     * @param right 右版本
     * @return 负数表示 {@code left} 更旧，0 相等，正数表示 {@code left} 更新
     */
    public static int compare(String left, String right) {
        String[] a = split(left);
        String[] b = split(right);
        int core = compareCore(a[0], b[0]);
        if (core != 0) {
            return core;
        }
        return comparePrerelease(a[1], b[1]);
    }

    /** 拆成 [核心版本, 预发布后缀]；没有后缀时第二项为空串。 */
    private static String[] split(String version) {
        String normalized = normalize(version);
        int dash = normalized.indexOf('-');
        if (dash < 0) {
            return new String[] {normalized, ""};
        }
        return new String[] {normalized.substring(0, dash), normalized.substring(dash + 1)};
    }

    private static int compareCore(String left, String right) {
        String[] a = left.split("\\.");
        String[] b = right.split("\\.");
        int length = Math.max(a.length, b.length);
        for (int i = 0; i < length; i += 1) {
            long x = numericPrefix(i < a.length ? a[i] : "");
            long y = numericPrefix(i < b.length ? b[i] : "");
            int compared = Long.compare(x, y);
            if (compared != 0) {
                return compared;
            }
        }
        return 0;
    }

    private static long numericPrefix(String segment) {
        String trimmed = segment.trim();
        int end = 0;
        while (end < trimmed.length() && Character.isDigit(trimmed.charAt(end))) {
            end += 1;
        }
        if (end == 0) {
            return 0L;
        }
        try {
            return Long.parseLong(trimmed.substring(0, end));
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    private static int comparePrerelease(String left, String right) {
        boolean leftEmpty = left.isEmpty();
        boolean rightEmpty = right.isEmpty();
        if (leftEmpty && rightEmpty) {
            return 0;
        }
        /* 正式版比同核心的预发布版新 */
        if (leftEmpty) {
            return 1;
        }
        if (rightEmpty) {
            return -1;
        }
        String[] a = left.split("\\.");
        String[] b = right.split("\\.");
        int length = Math.min(a.length, b.length);
        for (int i = 0; i < length; i += 1) {
            int compared = compareIdentifier(a[i], b[i]);
            if (compared != 0) {
                return compared;
            }
        }
        return Integer.compare(a.length, b.length);
    }

    private static int compareIdentifier(String left, String right) {
        boolean leftNumeric = isNumeric(left);
        boolean rightNumeric = isNumeric(right);
        if (leftNumeric && rightNumeric) {
            try {
                return Long.compare(Long.parseLong(left), Long.parseLong(right));
            } catch (NumberFormatException e) {
                return left.compareTo(right);
            }
        }
        /* 数字标识符比非数字标识符旧（SemVer 2.0 §11） */
        if (leftNumeric) {
            return -1;
        }
        if (rightNumeric) {
            return 1;
        }
        return left.toLowerCase(Locale.ROOT).compareTo(right.toLowerCase(Locale.ROOT));
    }

    private static boolean isNumeric(String text) {
        if (text.isEmpty()) {
            return false;
        }
        for (int i = 0; i < text.length(); i += 1) {
            if (!Character.isDigit(text.charAt(i))) {
                return false;
            }
        }
        return true;
    }
}

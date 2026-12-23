package com.shimizukenta.secssim.app.log;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

/**
 * 日志行格式化：时间、级别、上下文、来源、正文与堆栈策略。
 *
 * <p>从 Log 抽出的纯函数部分，不持有任何文件或线程状态，便于单测与阅读。</p>
 */
final class LogFormat {

    /** 带日期：只有 HH:mm:ss 的话，跨天之后根本对不上。 */
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS");

    /** 单条消息上限（字符）。超长的 SML / JSON 会撑爆一行，也拖慢终端。 */
    private static final int MAX_MESSAGE_CHARS = 2_048;

    /** 堆栈每行缩进，跟正文区分开。 */
    private static final String STACK_INDENT = "        ";

    /** 级别列宽：最长是 {@code ERROR}/{@code DEBUG}/{@code TRACE} 五个字符。 */
    private static final int LEVEL_WIDTH = 5;

    /** 来源列宽：短类名对齐，便于人眼扫。 */
    private static final int SOURCE_WIDTH = 8;

    private LogFormat() {
    }

    static String compose(Log.Level lvl, String ctx, String source, String message, Throwable cause) {
        String safeMessage = truncate(message);
        StringBuilder sb = new StringBuilder(64 + safeMessage.length());
        sb.append('[').append(LocalDateTime.now().format(TIME)).append("] ");
        sb.append(pad(lvl.name(), LEVEL_WIDTH)).append(' ');
        if (ctx != null && !ctx.isEmpty()) {
            sb.append('[').append(ctx).append("] ");
        }
        sb.append(pad(source, SOURCE_WIDTH)).append(' ');
        sb.append(safeMessage);
        if (cause != null) {
            String stack = stack(cause, lvl);
            if (stack.isEmpty()) {
                /* 该级别不打堆栈：至少留一句异常类型，否则这条日志没有信息量 */
                sb.append(": ").append(cause);
            } else {
                sb.append(stack);
            }
        }
        return sb.toString();
    }

    private static String pad(String value, int width) {
        if (value.length() >= width) {
            return value;
        }
        return value + " ".repeat(width - value.length());
    }

    /**
     * 堆栈策略：ERROR 打完整链，WARN 只打类型 + 首个帧，其余不打。
     *
     * <p>WARN 的调用点都是"已降级、继续运行"，完整堆栈只会把日志刷爆；
     * 但至少要给出一行 {@code at}，否则无法判断是哪个文件。</p>
     */
    private static String stack(Throwable cause, Log.Level lvl) {
        if (Log.rankOf(lvl) >= Log.rankOf(Log.Level.INFO)) {
            return "";
        }
        StringWriter sw = new StringWriter(512);
        cause.printStackTrace(new PrintWriter(sw));
        String[] lines = sw.toString().split("\\R");
        int count = lvl == Log.Level.ERROR ? lines.length : Math.min(lines.length, 2);
        StringBuilder sb = new StringBuilder(64 * count);
        for (int i = 0; i < count; i++) {
            sb.append('\n').append(STACK_INDENT).append(lines[i]);
        }
        return sb.toString();
    }

    /** 单条消息超长时截断，并把原始长度带上——否则看不出"少了一截"。 */
    private static String truncate(String message) {
        String text = message == null ? "" : message;
        if (text.length() <= MAX_MESSAGE_CHARS) {
            return text;
        }
        return text.substring(0, MAX_MESSAGE_CHARS) + "…(truncated, total=" + text.length() + ")";
    }

    /**
     * {@code {}} 占位替换（按出现顺序）。级别关闭时调用方已提前返回，
     * 这里只处理真正要输出的那条。
     */
    static String format(String pattern, Object[] args) {
        if (pattern == null) {
            return "";
        }
        if (args == null || args.length == 0) {
            return pattern;
        }
        StringBuilder sb = new StringBuilder(pattern.length() + 32);
        int arg = 0;
        int from = 0;
        while (from < pattern.length()) {
            int at = pattern.indexOf("{}", from);
            if (at < 0 || arg >= args.length) {
                break;
            }
            sb.append(pattern, from, at).append(stringify(args[arg++]));
            from = at + 2;
        }
        sb.append(pattern, from, pattern.length());
        return sb.toString();
    }

    private static String stringify(Object value) {
        if (value == null) {
            return "null";
        }
        if (value instanceof Throwable t) {
            return t.toString();
        }
        return String.valueOf(value);
    }
}

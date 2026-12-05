package com.shimizukenta.secssim.store;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Objects;

/**
 * 界面偏好仓储（config.db 的 ui_preference）。
 *
 * <p>区域分组这类"界面怎么组织设备"的偏好原先只存在浏览器 localStorage：
 * 换一台机器打开界面就全变成默认分组，多人共用同一套后端时也各看各的。
 * 落到 config.db 后与设备/主机配置同库，备份、迁移与设备清单一致。</p>
 *
 * <p>目前只有区域分组一个键；表按 key/value 设计，后续界面偏好不必再改结构。</p>
 */
public final class UiPreferencesRepository {

    /** 区域分组（设备/主机 → 分组名）的键。 */
    public static final String REGIONS_KEY = "ui.regions";

    private final Db db;

    /**
     * @param db 双库门面
     */
    public UiPreferencesRepository(Db db) {
        this.db = Objects.requireNonNull(db, "db");
    }

    /**
     * 读区域分组 JSON。
     *
     * @return 已保存的 JSON 原文；没保存过返回 {@code null}
     */
    public String regionsJson() {
        return this.text(REGIONS_KEY);
    }

    /**
     * 保存区域分组 JSON（覆盖写）。
     *
     * @param json 已规范化的 JSON 原文
     * @throws StoreException 写库失败
     */
    public void saveRegionsJson(String json) {
        this.putText(REGIONS_KEY, Objects.requireNonNull(json, "json"));
    }

    /**
     * 读一个偏好值。
     *
     * @param key 键
     * @return 值；不存在返回 {@code null}
     */
    public String text(String key) {
        try (Connection connection = this.db.readConfig();
             PreparedStatement st = connection.prepareStatement(
                     "SELECT value FROM ui_preference WHERE key=?")) {
            st.setString(1, key);
            try (ResultSet rs = st.executeQuery()) {
                return rs.next() ? rs.getString(1) : null;
            }
        } catch (SQLException e) {
            throw new StoreException("读界面偏好失败: " + e.getMessage(), e);
        }
    }

    /**
     * 写一个偏好值（不存在则插入）。
     *
     * @param key   键
     * @param value 值
     * @throws StoreException 写库失败
     */
    public void putText(String key, String value) {
        long now = System.currentTimeMillis();
        this.db.writeConfig(connection -> {
            try (PreparedStatement st = connection.prepareStatement(
                    "INSERT INTO ui_preference(key, value, updated_at) VALUES(?,?,?) "
                            + "ON CONFLICT(key) DO UPDATE SET value=excluded.value, "
                            + "updated_at=excluded.updated_at")) {
                st.setString(1, key);
                st.setString(2, value);
                st.setLong(3, now);
                st.executeUpdate();
            } catch (SQLException e) {
                throw new StoreException("写界面偏好失败: " + e.getMessage(), e);
            }
            return null;
        });
    }
}

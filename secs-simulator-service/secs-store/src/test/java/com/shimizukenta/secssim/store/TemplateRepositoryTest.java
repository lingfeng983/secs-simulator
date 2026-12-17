package com.shimizukenta.secssim.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

/** TemplateRepository（设备模板）：播种幂等（含软删）、自定义 CRUD 与冲突判据。 */
class TemplateRepositoryTest {

    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    private Db db;
    private TemplateRepository repo;

    void setUp() {
        this.db = Db.open(this.workDir);
        this.repo = new TemplateRepository(this.db);
    }

    @Test
    void seedIsIdempotent() {
        setUp();

        assertTrue(this.repo.seed("t-1", "标签", "说明", true, "{}"), "首播应成功");
        assertFalse(this.repo.seed("t-1", "标签", "说明", true, "{}"), "重复播应跳过");
        assertTrue(this.repo.find("t-1").orElseThrow().readonly());
    }

    /** P2-2：软删同 id 行存在时，播种应跳过而不是 PRIMARY KEY 失败。 */
    @Test
    void seedSkipsSoftDeletedRowWithoutPrimaryKeyFailure() {
        setUp();

        this.repo.createCustom("t-x", "甲", "", "{}");
        this.repo.deleteCustom("t-x");
        assertFalse(this.repo.seed("t-x", "甲", "", true, "{}"), "软删同 id 行应被跳过");
        assertTrue(this.repo.find("t-x").isEmpty(), "播种不得复活软删行");
    }

    /** P3-1：同 id 冲突按扩展错误码判定，回 CONFLICT。 */
    @Test
    void duplicateCreateIsConflict() {
        setUp();

        this.repo.createCustom("t-1", "甲", "", "{}");
        StoreException e = assertThrows(StoreException.class,
                () -> this.repo.createCustom("t-1", "乙", "", "{}"));
        assertEquals(StoreException.Kind.CONFLICT, e.kind());
    }

    /** 软删后同 id 重新创建：复活删除记录（清 deleted_at）并写入新正文，而不是撞主键回 409。 */
    @Test
    void softDeletedTemplateCanBeRecreatedWithSameId() {
        setUp();

        this.repo.createCustom("t-re", "旧名", "旧说明", "{\"a\":1}");
        this.repo.deleteCustom("t-re");
        assertTrue(this.repo.find("t-re").isEmpty(), "软删后不可见");

        this.repo.createCustom("t-re", "新名", "新说明", "{\"b\":2}");
        var view = this.repo.find("t-re").orElseThrow();
        assertEquals("新名", view.label());
        assertEquals("新说明", view.description());
        assertEquals("custom", view.source());
        assertFalse(view.readonly());
        assertEquals("{\"b\":2}", this.repo.body("t-re").orElseThrow());
        assertTrue(this.repo.list().stream().anyMatch((item) -> item.id().equals("t-re")),
                "复活后列表里应重新出现");
    }
}
package com.shimizukenta.secssim.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.CleanupMode;
import org.junit.jupiter.api.io.TempDir;

/** ParamTemplateRepository：播种幂等、内置只读、自定义增删改查、软删。 */
class ParamTemplateRepositoryTest {

    @TempDir(cleanup = CleanupMode.NEVER)
    Path workDir;

    private Db db;
    private ParamTemplateRepository repo;

    void setUp() {
        this.db = Db.open(this.workDir);
        this.repo = new ParamTemplateRepository(this.db);
    }

    @Test
    void seedIsIdempotentAndBuiltinIsReadOnly() {
        setUp();

        assertTrue(this.repo.seed("builtin-1", "恒温", "说明", "{\"curve\":{}}"), "首播应成功");
        assertFalse(this.repo.seed("builtin-1", "恒温", "说明", "{\"curve\":{}}"), "重复播应跳过");

        var view = this.repo.find("builtin-1").orElseThrow();
        assertEquals("builtin", view.source());
        assertTrue(view.readonly());

        assertThrows(StoreException.class, () -> this.repo.saveCustom("builtin-1", "改", "改", "{}"));
        assertThrows(StoreException.class, () -> this.repo.deleteCustom("builtin-1"));
        assertTrue(this.repo.find("builtin-1").isPresent(), "只读拒绝后行还在");
    }

    @Test
    void createSaveAndDeleteCustom() {
        setUp();

        this.repo.createCustom("pt-1", "模板甲", "说明", "{\"curve\":{}}");
        assertEquals("custom", this.repo.find("pt-1").orElseThrow().source());
        assertEquals("{\"curve\":{}}", this.repo.body("pt-1").orElseThrow());

        this.repo.saveCustom("pt-1", "模板乙", "新说明", "{\"curves\":[]}");
        var updated = this.repo.find("pt-1").orElseThrow();
        assertEquals("模板乙", updated.name());
        assertEquals("{\"curves\":[]}", updated.body());

        assertTrue(this.repo.list().stream().anyMatch((v) -> v.id().equals("pt-1")));
        this.repo.deleteCustom("pt-1");
        assertTrue(this.repo.find("pt-1").isEmpty(), "删除后列表与查找都不可见");
        assertTrue(this.repo.list().stream().noneMatch((v) -> v.id().equals("pt-1")));
    }

    @Test
    void duplicateCreateIsConflict() {
        setUp();

        this.repo.createCustom("pt-1", "甲", "", "{}");
        StoreException e = assertThrows(StoreException.class,
                () -> this.repo.createCustom("pt-1", "乙", "", "{}"));
        assertEquals(StoreException.Kind.CONFLICT, e.kind());
    }

    /** 软删后同 id 重新创建：复活删除记录并写入新正文，而不是撞主键回 409。 */
    @Test
    void softDeletedTemplateCanBeRecreatedWithSameId() {
        setUp();

        this.repo.createCustom("pt-re", "旧名", "旧说明", "{\"a\":1}");
        this.repo.deleteCustom("pt-re");
        assertTrue(this.repo.find("pt-re").isEmpty(), "软删后不可见");

        this.repo.createCustom("pt-re", "新名", "新说明", "{\"b\":2}");
        var view = this.repo.find("pt-re").orElseThrow();
        assertEquals("新名", view.name());
        assertEquals("custom", view.source());
        assertFalse(view.readonly());
        assertEquals("{\"b\":2}", this.repo.body("pt-re").orElseThrow());
        assertTrue(this.repo.list().stream().anyMatch((item) -> item.id().equals("pt-re")),
                "复活后列表里应重新出现");
    }

    @Test
    void missingTemplateIsNotFound() {
        setUp();

        StoreException e = assertThrows(StoreException.class,
                () -> this.repo.saveCustom("ghost", "名", "", "{}"));
        assertEquals(StoreException.Kind.NOT_FOUND, e.kind());
    }

    /** P2-2：软删同 id 行不能让播种撞 PRIMARY KEY；也不因播种复活。 */
    @Test
    void seedSkipsSoftDeletedRowWithoutPrimaryKeyFailure() {
        setUp();

        this.repo.createCustom("pt-x", "甲", "", "{}");
        this.repo.deleteCustom("pt-x");
        assertFalse(this.repo.seed("pt-x", "甲", "", "{}"), "软删同 id 行应被跳过而不是抛冲突");
        assertTrue(this.repo.find("pt-x").isEmpty(), "播种不得复活软删行");
    }

    /** P2-2：内置模板被 pruneBuiltin 软删后，重启播种同样应跳过而不是失败。 */
    @Test
    void seedSkipsPrunedBuiltinRow() {
        setUp();

        assertTrue(this.repo.seed("builtin-x", "曲线", "", "{}"));
        assertEquals(1, this.repo.pruneBuiltin(java.util.List.of()));
        assertFalse(this.repo.seed("builtin-x", "曲线", "", "{}"));
        assertTrue(this.repo.find("builtin-x").isEmpty());
    }
}

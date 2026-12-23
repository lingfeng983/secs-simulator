package com.shimizukenta.secssim.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.runtime.session.SectionApplyOutcome;

/**
 * 分段生效响应的 JSON 拼装：字段口径与转义不能漂移。
 */
class SectionsJsonTest {

    @Test
    void nothingChangedResetsNothingAndPreservesEverything() {
        SectionApplyOutcome nothing = SectionApplyOutcome.nothing();

        assertEquals("[]", SectionsJson.resetJson(nothing));
        assertEquals("[\"plans\",\"pins\",\"cycle\",\"counters\"]", SectionsJson.preservedJson(nothing));
    }

    @Test
    void modelChangeResetsDependentsAndStopsPlans() {
        SectionApplyOutcome model = new SectionApplyOutcome(
                true, true, true, true, false, false, true, 0, 0);

        assertEquals("[\"model\",\"trace\",\"edits\",\"values\",\"plans\",\"cycle\"]",
                SectionsJson.resetJson(model));
        assertEquals("[\"counters\"]", SectionsJson.preservedJson(model));
    }

    @Test
    void scheduleOnlyChangeKeepsEnabledPlans() {
        SectionApplyOutcome schedule = new SectionApplyOutcome(
                false, false, false, true, false, false, false, 2, 3);

        assertEquals("[]", SectionsJson.resetJson(schedule));
        assertEquals("[\"plans\",\"pins\",\"cycle\",\"counters\"]", SectionsJson.preservedJson(schedule));
    }

    @Test
    void problemsAndErrorsEscapeJsonSyntax() {
        assertEquals(
                "{\"ok\":false,\"error\":\"config-invalid\",\"problems\":[\"a\\\"b\",\"line1\\nline2\"]}",
                SectionsJson.problemsJson(List.of("a\"b", "line1\nline2")));
        assertEquals(
                "{\"ok\":false,\"error\":\"bad\",\"detail\":\"x\\\\y\"}",
                SectionsJson.sectionsError("bad", "x\\y"));
    }

    @Test
    void conflictsAndOverwritesRenderArrays() {
        ConfigSectionGuards.Conflict conflict = new ConfigSectionGuards.Conflict(
                "cycle", "c\\1", List.of(2001, 2002));

        assertEquals(
                "{\"ok\":false,\"error\":\"cycle-running-guard\",\"detail\":["
                        + "{\"kind\":\"cycle\",\"name\":\"c\\\\1\",\"ceids\":[2001,2002]}]}",
                SectionsJson.conflictsJson(List.of(conflict)));
        assertEquals("{\"ok\":false,\"error\":\"cycle-running-guard\",\"detail\":[]}",
                SectionsJson.conflictsJson(List.of()));

        assertEquals("[{\"ecid\":501,\"runtime\":1.5,\"config\":2.0}]",
                SectionsJson.overwritesJson(List.of(
                        new ConfigSectionGuards.ConstantOverwrite(501, 1.5, 2.0))));
        assertEquals("[]", SectionsJson.overwritesJson(List.of()));
    }

    @Test
    void jsonStringsAndEscapeEdgeCases() {
        assertEquals("[]", SectionsJson.jsonStrings(List.of()));
        assertEquals("[\"a\",\"b\"]", SectionsJson.jsonStrings(List.of("a", "b")));
        assertEquals("", SectionsJson.escape(null));
        assertTrue(SectionsJson.escape("\u0001").equals("\\u0001"));
        assertEquals("a\\\"b\\\\c\\nd\\re\\tf", SectionsJson.escape("a\"b\\c\nd\re\tf"));
    }
}

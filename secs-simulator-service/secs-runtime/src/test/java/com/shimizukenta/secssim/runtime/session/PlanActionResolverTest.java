package com.shimizukenta.secssim.runtime.session;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.OptionalDouble;
import java.util.Set;

import org.junit.jupiter.api.Test;

import com.shimizukenta.secssim.app.sml.SmlParser;
import com.shimizukenta.secssim.core.compile.CompilationResult;
import com.shimizukenta.secssim.core.compile.EquipmentCompiler;
import com.shimizukenta.secssim.core.compile.ResolvedEquipment;
import com.shimizukenta.secssim.core.domain.EquipmentSpec;
import com.shimizukenta.secssim.core.event.PlanAction;
import com.shimizukenta.secssim.core.value.ValueSource;

/**
 * 计划动作解析：S6F11 / SML / 报警 / 终端 / Trace 五类及参数校验。
 */
class PlanActionResolverTest {

    private static ResolvedEquipment model() {
        EquipmentSpec demo = DemoEquipment.twoChambers("PLAN", 10);
        CompilationResult compiled = EquipmentCompiler.compile(demo);
        assertTrue(compiled.ok());
        return compiled.equipment();
    }

    private static ValueSource values(ResolvedEquipment model) {
        return new ValueSource() {
            @Override
            public OptionalDouble valueAt(int svid, long tMs) {
                return OptionalDouble.of(svid == 1001 ? 12.5 : 0.0);
            }

            @Override
            public Set<Integer> svids() {
                return model.svids().keySet();
            }
        };
    }

    private static PlanActionResolver resolver(ResolvedEquipment model) {
        ValueSource values = values(model);
        return new PlanActionResolver(
                () -> new S6F11Assembler(model, values),
                () -> true,
                () -> false,
                () -> values);
    }

    @Test
    void s6f11UsesAssemblerAndWbit() throws Exception {
        ResolvedEquipment model = model();
        int ceid = model.ceids().keySet().iterator().next();

        SmlParser.Message message = resolver(model).resolve(PlanAction.s6f11(), ceid, 0L);

        assertEquals(6, message.stream());
        assertEquals(11, message.function());
        assertTrue(message.wbit());
        assertNotNull(message.body());
    }

    @Test
    void smlActionParsesAndReplacesSvidPlaceholders() throws Exception {
        ResolvedEquipment model = model();
        PlanAction action = new PlanAction(PlanAction.KIND_SML, null, null, null,
                "S10F1\n<L\n  <B 0x0>\n  <A \"{{svid.1001}}\">\n>.", Map.of());

        SmlParser.Message message = resolver(model).resolve(action, 1, 0L);

        assertEquals(10, message.stream());
        assertEquals(1, message.function());
        assertNotNull(message.body());
    }

    @Test
    void alarmActionBuildsSetAndClearWithDefaultText() throws Exception {
        ResolvedEquipment model = model();
        PlanActionResolver resolver = resolver(model);

        SmlParser.Message set = resolver.resolve(
                new PlanAction(PlanAction.KIND_ALARM, null, null, null, null,
                        Map.of("alid", "1001", "category", "9")), 1, 0L);
        SmlParser.Message clear = resolver.resolve(
                new PlanAction(PlanAction.KIND_ALARM, null, null, null, null,
                        Map.of("alid", "1001", "set", "false", "text", "DONE")), 1, 0L);

        assertEquals(5, set.stream());
        assertEquals(1, set.function());
        assertTrue(set.wbit());
        assertEquals(5, clear.stream());
        assertTrue(clear.wbit());
    }

    @Test
    void alarmRejectsNonAsciiAltText() {
        ResolvedEquipment model = model();
        PlanAction action = new PlanAction(PlanAction.KIND_ALARM, null, null, null, null,
                Map.of("text", "中文报警"));

        IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
                () -> resolver(model).resolve(action, 1, 0L));
        assertTrue(error.getMessage().contains("US-ASCII"));
    }

    @Test
    void terminalActionHasNoWbitAndDefaultsToEmptyText() throws Exception {
        SmlParser.Message message = resolver(model()).resolve(
                new PlanAction(PlanAction.KIND_TERMINAL, null, null, null, null, Map.of()), 1, 0L);

        assertEquals(10, message.stream());
        assertEquals(1, message.function());
        assertEquals(false, message.wbit());
        assertNotNull(message.body());
    }

    @Test
    void traceActionSamplesDeclaredSvidsAndUsesOwnWbit() throws Exception {
        SmlParser.Message message = resolver(model()).resolve(
                new PlanAction(PlanAction.KIND_TRACE, null, null, null, null,
                        Map.of("trid", "7", "svids", "1001, ,1002")), 1, 0L);

        assertEquals(6, message.stream());
        assertEquals(1, message.function());
        assertEquals(false, message.wbit());
        assertNotNull(message.body());
    }

    @Test
    void traceActionRejectsNonNumericSvid() {
        PlanAction action = new PlanAction(PlanAction.KIND_TRACE, null, null, null, null,
                Map.of("svids", "1001,abc"));

        IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
                () -> resolver(model()).resolve(action, 1, 0L));
        assertTrue(error.getMessage().contains("abc"));
    }

    @Test
    void nonNumericActionIntegerIsRejected() {
        PlanAction action = new PlanAction(PlanAction.KIND_ALARM, null, null, null, null,
                Map.of("alid", "not-a-number"));

        assertThrows(IllegalArgumentException.class,
                () -> resolver(model()).resolve(action, 1, 0L));
    }
}

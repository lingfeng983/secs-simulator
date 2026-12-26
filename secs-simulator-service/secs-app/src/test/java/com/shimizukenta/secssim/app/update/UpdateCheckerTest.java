package com.shimizukenta.secssim.app.update;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.shimizukenta.jsonhub.JsonHub;

/**
 * 更新检查：解析 GitHub Release、版本比较、缓存与失败语义。
 */
class UpdateCheckerTest {

    private static final String RELEASE_JSON = """
            {
              "tag_name": "v3.8.0",
              "name": "SECS Simulator 3.8.0",
              "html_url": "https://github.com/lingfeng983/secs-simulator/releases/tag/v3.8.0",
              "published_at": "2026-12-26T08:00:00Z",
              "body": "## 新功能\\n- 远程更新检查\\n",
              "assets": [
                {
                  "name": "SECS.Simulator_3.8.0_x64-setup.exe",
                  "browser_download_url": "https://github.com/lingfeng983/secs-simulator/releases/download/v3.8.0/SECS.Simulator_3.8.0_x64-setup.exe",
                  "size": 73400320
                },
                {
                  "name": "secs-sim-3.8.0-linux-x64.tar.gz",
                  "browser_download_url": "https://github.com/lingfeng983/secs-simulator/releases/download/v3.8.0/secs-sim-3.8.0-linux-x64.tar.gz",
                  "size": 52428800
                },
                {
                  "name": "notes.txt",
                  "browser_download_url": "https://example.test/notes.txt"
                },
                {
                  "name": "broken-without-url"
                }
              ]
            }
            """;

    @Test
    void reportsNewerReleaseWithAssetsAndNotes() {
        AtomicReference<String> seenRepo = new AtomicReference<>();
        UpdateChecker checker = new UpdateChecker("lingfeng983/secs-simulator", "3.7.1", repo -> {
            seenRepo.set(repo);
            return RELEASE_JSON;
        });

        UpdateCheckOutcome outcome = checker.check(false);

        assertEquals(200, outcome.status());
        assertEquals("lingfeng983/secs-simulator", seenRepo.get());
        JsonHub body = JsonHub.fromJson(outcome.json());
        assertTrue(body.get("ok").booleanValue());
        assertEquals("github", body.get("source").optionalString().orElse(""));
        assertEquals("3.7.1", body.get("currentVersion").optionalString().orElse(""));
        assertEquals("3.8.0", body.get("latestVersion").optionalString().orElse(""));
        assertTrue(body.get("updateAvailable").booleanValue());
        assertEquals("SECS Simulator 3.8.0", body.get("releaseName").optionalString().orElse(""));
        assertTrue(body.get("releaseUrl").optionalString().orElse("").endsWith("/releases/tag/v3.8.0"));
        assertTrue(body.get("notes").optionalString().orElse("").contains("远程更新检查"));
        assertEquals(3, body.get("assets").length());

        List<String> platforms = new ArrayList<>();
        for (JsonHub asset : body.get("assets").values()) {
            platforms.add(asset.get("platform").optionalString().orElse(""));
        }
        assertEquals(List.of("windows", "linux", "other"), platforms);
        assertEquals(73400320L, body.get("assets").get(0).get("size").longValue());
        assertEquals(0L, body.get("assets").get(2).get("size").longValue());
        assertTrue(body.get("checkedAt").longValue() > 0L);
    }

    @Test
    void currentNewerOrEqualMeansNoUpdate() {
        UpdateChecker older = new UpdateChecker("lingfeng983/secs-simulator", "3.9.0", repo -> RELEASE_JSON);
        JsonHub olderBody = JsonHub.fromJson(older.check(false).json());
        assertFalse(olderBody.get("updateAvailable").booleanValue());

        UpdateChecker equal = new UpdateChecker("lingfeng983/secs-simulator", "3.8.0", repo -> RELEASE_JSON);
        JsonHub equalBody = JsonHub.fromJson(equal.check(false).json());
        assertFalse(equalBody.get("updateAvailable").booleanValue());
    }

    @Test
    void cachesSuccessAndForceBypassesCache() {
        AtomicInteger calls = new AtomicInteger();
        MutableClock clock = new MutableClock(1_000L);
        UpdateChecker checker = new UpdateChecker("lingfeng983/secs-simulator", "3.7.1", repo -> {
            calls.incrementAndGet();
            return RELEASE_JSON;
        }, clock);

        assertEquals(200, checker.check(false).status());
        assertEquals(200, checker.check(false).status());
        assertEquals(1, calls.get(), "缓存期内不应重复访问 GitHub");

        assertEquals(200, checker.check(true).status());
        assertEquals(2, calls.get(), "强制刷新应绕过缓存");

        clock.advance(UpdateChecker.CACHE_TTL_MS + 1L);
        assertEquals(200, checker.check(false).status());
        assertEquals(3, calls.get(), "缓存过期后应重新查询");
    }

    @Test
    void fetchFailureIsReportedAs502AndNotCached() {
        AtomicInteger calls = new AtomicInteger();
        UpdateChecker checker = new UpdateChecker("lingfeng983/secs-simulator", "3.7.1", repo -> {
            if (calls.incrementAndGet() == 1) {
                throw new IOException("GitHub 访问受限（403）");
            }
            return RELEASE_JSON;
        });

        UpdateCheckOutcome failed = checker.check(false);
        assertEquals(502, failed.status());
        JsonHub failedBody = JsonHub.fromJson(failed.json());
        assertFalse(failedBody.get("ok").booleanValue());
        assertEquals("update-check-failed", failedBody.get("error").optionalString().orElse(""));
        assertTrue(failedBody.get("message").optionalString().orElse("").contains("403"));

        UpdateCheckOutcome retried = checker.check(false);
        assertEquals(200, retried.status(), "失败不应被缓存，下一次应重试");
        assertEquals(2, calls.get());
    }

    @Test
    void malformedReleaseIsReportedAsFailure() {
        UpdateChecker checker = new UpdateChecker("lingfeng983/secs-simulator", "3.7.1",
                repo -> "{\"assets\":[]}");
        UpdateCheckOutcome outcome = checker.check(false);

        assertEquals(502, outcome.status());
        JsonHub body = JsonHub.fromJson(outcome.json());
        assertFalse(body.get("ok").booleanValue());
        assertEquals("update-check-failed", body.get("error").optionalString().orElse(""));
    }

    @Test
    void nonJsonAndEmptyResponseAreReportedAsFailure() {
        UpdateChecker notJson = new UpdateChecker("lingfeng983/secs-simulator", "3.7.1", repo -> "<html>oops</html>");
        assertEquals(502, notJson.check(false).status());

        UpdateChecker noMessage = new UpdateChecker("lingfeng983/secs-simulator", "3.7.1", repo -> {
            throw new IOException();
        });
        JsonHub body = JsonHub.fromJson(noMessage.check(false).json());
        assertTrue(body.get("message").optionalString().orElse("").contains("GitHub"));
    }

    @Test
    void blankRepoFallsBackToDefault() {
        AtomicReference<String> seenRepo = new AtomicReference<>();
        UpdateChecker checker = new UpdateChecker("  ", "3.7.1", repo -> {
            seenRepo.set(repo);
            return RELEASE_JSON;
        });
        checker.check(false);
        assertEquals(UpdateChecker.DEFAULT_REPO, seenRepo.get());
    }

    @Test
    void platformOfClassifiesAssetNames() {
        assertEquals("windows", UpdateChecker.platformOf("SECS.Simulator_3.8.0_x64-setup.exe"));
        assertEquals("windows", UpdateChecker.platformOf("app.MSI"));
        assertEquals("linux", UpdateChecker.platformOf("secs-sim-3.8.0-linux-x64.tar.gz"));
        assertEquals("linux", UpdateChecker.platformOf("secs-sim-3.8.0.tgz"));
        assertEquals("linux", UpdateChecker.platformOf("secs-sim.deb"));
        assertEquals("linux", UpdateChecker.platformOf("secs-sim.rpm"));
        assertEquals("macos", UpdateChecker.platformOf("secs-sim.dmg"));
        assertEquals("macos", UpdateChecker.platformOf("secs-sim.pkg"));
        assertEquals("other", UpdateChecker.platformOf("checksums.txt"));
        assertEquals("other", UpdateChecker.platformOf(null));
    }

    /** 可推进的测试时钟：验证缓存过期而不真的等待。 */
    private static final class MutableClock extends Clock {
        private long millis;

        MutableClock(long millis) {
            this.millis = millis;
        }

        void advance(long deltaMs) {
            this.millis += deltaMs;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return Instant.ofEpochMilli(this.millis);
        }

        @Override
        public long millis() {
            return this.millis;
        }
    }
}

package com.shimizukenta.secssim.app.update;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.shimizukenta.jsonhub.JsonHub;

/**
 * 版本差异摘要：只列「当前版本与最新版之间」的正式发布。
 *
 * <p>落后好几个版本的人想看的是中间那几版，所以最新一版本身不重复列、
 * 草稿与预发布版不列、已经装到的不列。</p>
 */
class UpdateChangesTest {

    private static final String RELEASES_JSON = """
            [
              {"tag_name":"v3.8.0","name":"3.8.0","published_at":"2026-12-01T00:00:00Z","body":"latest","draft":false,"prerelease":false},
              {"tag_name":"v3.7.2","name":"3.7.2","published_at":"2026-11-20T00:00:00Z","body":"fix a","draft":false,"prerelease":false},
              {"tag_name":"v3.7.1","name":"3.7.1","published_at":"2026-11-01T00:00:00Z","body":"older","draft":false,"prerelease":false},
              {"tag_name":"v3.8.0-rc1","name":"rc","prerelease":true,"body":"rc"},
              {"tag_name":"v3.7.3","name":"draft","draft":true,"body":"draft"}
            ]
            """;

    private static final String LATEST_JSON = """
            {"tag_name":"v3.8.0","name":"3.8.0","html_url":"https://example.test/r","published_at":"2026-12-01T00:00:00Z",
             "body":"latest","assets":[]}
            """;

    @Test
    void keepsOnlyReleasesBetweenCurrentAndLatestNewestFirst() {
        List<ReleaseChange> changes = UpdateChecker.parseChanges(RELEASES_JSON, "3.7.1", "3.8.0");

        assertEquals(List.of("3.7.2"), changes.stream().map(ReleaseChange::version).toList());
        assertEquals("fix a", changes.get(0).notes());
    }

    @Test
    void listsEveryIntermediateVersionWhenSeveralAreSkipped() {
        List<ReleaseChange> changes = UpdateChecker.parseChanges(RELEASES_JSON, "3.7.0", "3.8.0");

        assertEquals(List.of("3.7.2", "3.7.1"), changes.stream().map(ReleaseChange::version).toList());
    }

    @Test
    void nonArrayOrGarbageYieldsNoChanges() {
        assertEquals(List.of(), UpdateChecker.parseChanges("{}", "3.7.1", "3.8.0"));
        assertEquals(List.of(), UpdateChecker.parseChanges("[]", "3.7.1", "3.8.0"));
        assertEquals(List.of(), UpdateChecker.parseChanges("oops", "3.7.1", "3.8.0"));
    }

    @Test
    void checkJsonCarriesChangesAndSurvivesListFailure() {
        UpdateChecker ok = new UpdateChecker("owner/name", "3.7.1", new ReleaseFetcher() {
            @Override
            public String fetchLatestRelease(String repo) {
                return LATEST_JSON;
            }

            @Override
            public String fetchReleases(String repo) {
                return RELEASES_JSON;
            }
        });
        JsonHub body = JsonHub.fromJson(ok.check(false).json());
        assertEquals(1, body.get("changes").length());
        assertEquals("3.7.2", body.get("changes").get(0).get("version").optionalString().orElse(""));

        /* 列表读不到只丢差异摘要，最新版的说明照常给——不能让整个检查失败 */
        UpdateChecker degraded = new UpdateChecker("owner/name", "3.7.1", new ReleaseFetcher() {
            @Override
            public String fetchLatestRelease(String repo) {
                return LATEST_JSON;
            }

            @Override
            public String fetchReleases(String repo) throws IOException {
                throw new IOException("GitHub 访问受限（403）");
            }
        });
        JsonHub degradedBody = JsonHub.fromJson(degraded.check(false).json());
        assertTrue(degradedBody.get("ok").booleanValue());
        assertEquals(0, degradedBody.get("changes").length());
        assertEquals("latest", degradedBody.get("notes").optionalString().orElse(""));
    }
}

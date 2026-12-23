package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.AppUpdates
import io.github.yintamaa.lifeagent.mobile.ReleaseDownloads
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.InterruptedIOException

class AppUpdatesTest {
    private val cert = "a".repeat(64)
    private val policy = AppUpdates("example/app", cert)
    private val previous = AppUpdates.Package("example.app", "0.9.1", 10, cert)
    private val bytes = ByteArray(123456) { it.toByte() }
    private val sha = AppUpdates.fingerprint(bytes)
    private val base = "https://github.com/example/app/releases/download/android-v0.10.0/"

    private fun row(tag: String = "android-v0.10.0") = JSONObject().apply {
        put("tag_name", tag)
        put("draft", false)
        put("prerelease", false)
        put("assets", JSONArray().apply {
            put(JSONObject().put("name", "life-agent.apk").put("browser_download_url", base + "life-agent.apk")
                .put("size", bytes.size).put("digest", "sha256:$sha"))
            put(JSONObject().put("name", "android.json").put("browser_download_url", base + "android.json"))
        })
    }
    private fun manifest() = JSONObject().put("version", "0.10.0").put("version_code", 11)
        .put("certificate_sha256", cert).put("name", "life-agent.apk").put("sha256", sha)
    private fun release(row: JSONObject = row()) = policy.latest(JSONArray().put(row).toString())
    private fun update() = policy.update(release(), manifest().toString(), previous)
    private fun reject(block: () -> Unit) { assertThrows(Exception::class.java, block) }

    @Test fun newestStableAndroidOnly() {
        val rows = JSONArray().put(row("android-v0.9.9")).put(row("ios-v6.7.8"))
            .put(row("android-v9.0.1").put("draft", true))
            .put(row("android-v7.8.1").put("prerelease", true))
            .put(row("android-v5.1.0-rc1")).put(row("android-v1.0.0/other")).put(row())
        val best = policy.latest(rows.toString())
        assertEquals("0.10.0", best.version)
        assertEquals(base + "life-agent.apk", best.apk)
        assertEquals(base + "android.json", best.manifest)
        reject { policy.latest("[]") }
        reject { policy.latest("offline") }
        reject { release(row("android-vinvalid")) }
        reject { policy.latest(rows.put(row("android-v1.0.1").put("assets", JSONArray())).toString()) }
    }

    @Test fun releaseMustBelongToTheSelectedRepoAndTag() {
        for (index in 0..1) {
            val altered = row()
            altered.getJSONArray("assets").getJSONObject(index).put("browser_download_url", "https://other.example.org/x")
            reject { release(altered) }
        }
        for (invalid in listOf(0, -1, (128 shl 20) + 1, 2.2, "25")) {
            val altered = row()
            altered.getJSONArray("assets").getJSONObject(0).put("size", invalid)
            reject { release(altered) }
        }
        val ambiguous = row()
        val assets = ambiguous.getJSONArray("assets")
        assets.put(assets.getJSONObject(0))
        reject { release(ambiguous) }
    }

    @Test fun renamedReleaseMustUseOneTrustedPathForBothFiles() {
        val migrating = AppUpdates("example/new", cert, repositoryId = 127L, previousName = "app")
        assertEquals("https://api.github.com/repositories/127/releases?per_page=50", migrating.catalogue)
        assertEquals("https://api.github.com/repos/example/app/releases?per_page=50", policy.catalogue)
        val before = JSONArray().put(row()).toString()
        val after = before.replace("example/app", "example/new")
        for ((body, prefix) in listOf(before to base, after to base.replace("example/app", "example/new"))) {
            val release = migrating.latest(body)
            assertEquals(prefix + "android.json", release.manifest)
            assertEquals(prefix + "life-agent.apk", release.apk)
            migrating.update(release, manifest().toString(), previous)
        }
        reject { policy.latest(after) }
        reject { migrating.latest(before.replaceFirst("example/app", "example/new")) }
        for (invalid in listOf("other/new", "other/app", "example/unknown", "example/new/../new")) {
            reject { migrating.latest(before.replace("example/app", invalid)) }
        }
        reject { AppUpdates("example/new", cert, previousName = "app") }
        reject { AppUpdates("example/new", cert, 0L, "app") }
        reject { AppUpdates("example/new", cert, 127L, "other/app") }
        reject { ReleaseDownloads.assetLocation(migrating.catalogue.toHttpUrl(), policy.catalogue) }
        reject { ReleaseDownloads.assetLocation(migrating.catalogue.toHttpUrl(),
            "https://release-assets.githubusercontent.com/file") }
    }

    @Test fun noCredentialsOrUntrustedRedirects() {
        val origin = (base + "android.json").toHttpUrl()
        fun target(url: String?) = ReleaseDownloads.assetLocation(origin, url)
        val valid = "https://release-assets.githubusercontent.com/path/file?q=1"
        assertEquals(valid, target(valid).toString())
        reject { ReleaseDownloads.assetLocation(policy.catalogue.toHttpUrl(), valid) }
        for (url in listOf(null, "/elsewhere", "http://release-assets.githubusercontent.com/x",
            "https://release-assets.githubusercontent.com.foo.org/", "https://example.org/",
            "https://user@objects.githubusercontent.com/a", "https://objects.githubusercontent.com:8443/a")) {
            reject { target(url) }
        }
    }

    @Test fun rejectDifferentCertificateOrNotStrictlyNewer() {
        assertEquals(AppUpdates.Status.AVAILABLE, policy.status(release(), previous))
        assertEquals(AppUpdates.Status.CURRENT, policy.status(release(), previous.copy(version = "0.10.0")))
        assertEquals(AppUpdates.Status.AHEAD, policy.status(release(), previous.copy(version = "0.11.0")))
        assertEquals(AppUpdates.Status.SIGNATURE_MISMATCH, policy.status(release(), previous.copy(signer = "test")))
        for (current in listOf(previous.copy(version = "0.10.0"), previous.copy(version = "1.0.0"),
            previous.copy(code = 11), previous.copy(code = 12), previous.copy(signer = "b".repeat(64)))) {
            reject { policy.update(release(), manifest().toString(), current) }
        }
        for ((key, value) in listOf("name" to "another.apk", "version" to "1.0.0", "version_code" to "11",
            "certificate_sha256" to "c".repeat(64), "sha256" to "", "sha256" to "b".repeat(64))) {
            reject { policy.update(release(), manifest().put(key, value).toString(), previous) }
        }
        val verified = update()
        val pkg = previous.copy(version = "0.10.0", code = 11)
        assertTrue(verified.matches(pkg))
        for (other in listOf(pkg.copy(name = "other.app"), pkg.copy(code = 12), pkg.copy(version = "0.0.1"),
            pkg.copy(signer = "c".repeat(64)))) assertFalse(verified.matches(other))
    }

    @Test fun checksExactBytesWithAndWithoutGithubDigest() {
        val old = row()
        old.getJSONArray("assets").getJSONObject(0).remove("digest")
        val verified = policy.update(release(old), manifest().toString(), previous)
        val output = ByteArrayOutputStream()
        val steps = mutableListOf<Int>()
        verified.copyVerified(bytes.inputStream(), output) { steps += it }
        assertArrayEquals(bytes, output.toByteArray())
        assertTrue(steps.size > 1)
        assertEquals(steps.sorted().distinct(), steps)
        assertEquals(100, steps.last())
        for (bad in listOf(bytes.dropLast(1).toByteArray(), bytes + 1, bytes.clone().apply { this[5] = 42 })) {
            val sink = ByteArrayOutputStream()
            reject { verified.copyVerified(bad.inputStream(), sink) }
            assertTrue(sink.size() <= bytes.size)
        }
    }

    @Test fun cancelledDownloadCanBeRetried() {
        val verified = update()
        try {
            assertThrows(InterruptedIOException::class.java) {
                verified.copyVerified(bytes.inputStream(), ByteArrayOutputStream()) { Thread.currentThread().interrupt() }
            }
        } finally { Thread.interrupted() }
        verified.copyVerified(bytes.inputStream(), ByteArrayOutputStream())
    }
}

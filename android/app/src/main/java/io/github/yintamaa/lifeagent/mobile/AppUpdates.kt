package io.github.yintamaa.lifeagent.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.io.InterruptedIOException
import java.io.OutputStream
import java.security.MessageDigest

/** Public release rules. The host supplies the trusted identity and inspects the APK with PackageManager. */
class AppUpdates(
    repository: String,
    private val certificate: String,
    repositoryId: Long? = null,
    previousName: String? = null
) {
    init {
        require(repository.matches(Regex("[A-Za-z0-9_-]+/[A-Za-z0-9_-]+")))
        require(certificate.matches(Regex("[a-f0-9]{64}")))
        require(repositoryId == null || repositoryId > 0)
        require(previousName == null || (repositoryId != null && previousName.matches(Regex("[A-Za-z0-9_-]+"))))
    }

    // The immutable repository ID works on both sides of a rename. Do not follow
    // catalogue redirects or infer trusted download locations from the response.
    private val repositories = setOfNotNull(repository, previousName?.let { repository.substringBefore('/') + "/" + it })
    private val path = repositoryId?.let { "repositories/$it" } ?: "repos/$repository"
    val catalogue = "https://api.github.com/$path/releases?per_page=50"

    class Release internal constructor(val version: String, val size: Long, private val base: String, val digest: String?) {
        val manifest get() = base + "android.json"
        val apk get() = base + "life-agent.apk"
    }

    data class Package(val name: String, val version: String, val code: Long, val signer: String)

    // Never treat a missing or broken newest release as "up to date".
    fun latest(body: String): Release {
        val rows = JSONArray(body)
        var best = "0.0.0"
        var selected: JSONObject? = null
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            if (row.opt("draft") != false || row.opt("prerelease") != false) continue
            val version = Mobile.newer(row.optString("tag_name"), best) ?: continue
            best = version
            selected = row
        }
        val assets = requireNotNull(selected).getJSONArray("assets")
        fun asset(name: String) = (0 until assets.length()).map { assets.getJSONObject(it) }
            .single { it.optString("name") == name }
        val manifest = asset("android.json")
        val apk = asset("life-agent.apk")
        val base = repositories.map { "https://github.com/$it/releases/download/android-v$best/" }.single {
            manifest.getString("browser_download_url") == it + "android.json" &&
                apk.getString("browser_download_url") == it + "life-agent.apk"
        }
        val size = apk.get("size")
        require(size is Int && size in 1..(128 shl 20))
        return Release(best, size.toLong(), base, if (apk.isNull("digest")) null else apk.getString("digest"))
    }

    enum class Status { CURRENT, AHEAD, SIGNATURE_MISMATCH, AVAILABLE }

    fun status(release: Release, installed: Package): Status = when {
        release.version == installed.version -> Status.CURRENT
        Mobile.newer("android-v" + release.version, installed.version) == null -> Status.AHEAD
        installed.signer != certificate -> Status.SIGNATURE_MISMATCH
        else -> Status.AVAILABLE
    }

    fun update(release: Release, manifest: String, installed: Package): Update {
        val data = JSONObject(manifest)
        val code = data.get("version_code")
        val sha = data.getString("sha256")
        require(status(release, installed) == Status.AVAILABLE && data.getString("certificate_sha256") == certificate)
        require(data.getString("name") == "life-agent.apk" && data.getString("version") == release.version)
        require(code is Int && code > installed.code)
        require(sha.matches(Regex("[a-f0-9]{64}")) && (release.digest == null || release.digest == "sha256:$sha"))
        return Update(release, sha, installed.copy(version = release.version, code = code.toLong()))
    }

    class Update internal constructor(val release: Release, val sha256: String, private val expected: Package) {
        fun matches(archive: Package) = archive == expected

        /** Leave stream ownership with the caller. Never write more than the advertised size. */
        fun copyVerified(input: InputStream, output: OutputStream, progress: (Int) -> Unit = {}) {
            val hash = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(32768)
            var written = 0L
            var percent = 0
            while (true) {
                if (Thread.currentThread().isInterrupted) throw InterruptedIOException()
                val n = input.read(buffer)
                if (n < 0) break
                written += n
                require(written <= release.size)
                hash.update(buffer, 0, n)
                output.write(buffer, 0, n)
                val next = (written * 100 / release.size).toInt()
                if (next > percent) {
                    percent = next
                    progress(percent)
                }
            }
            require(written == release.size && hex(hash.digest()) == sha256)
        }
    }

    companion object {
        fun fingerprint(bytes: ByteArray) = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
        private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    }
}

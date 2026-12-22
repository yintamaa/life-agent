package io.github.yintamaa.lifeagent.mobile

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit

/** Isolated HTTPS client. No Hub credentials, cookies, proxy tunnel or WebView state. */
class ReleaseDownloads(private val updates: AppUpdates) {
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    fun cancel() = client.dispatcher.cancelAll()

    fun latest() = updates.latest(text(updates.catalogue, 4 shl 20))

    fun update(release: AppUpdates.Release, installed: AppUpdates.Package) =
        updates.update(release, text(release.manifest, 65536), installed)

    fun download(update: AppUpdates.Update, target: OutputStream, progress: (Int) -> Unit) {
        fetch(update.release.apk, update.release.size) { update.copyVerified(it, target, progress) }
    }

    private fun text(url: String, limit: Int): String = fetch(url, limit.toLong()) { input ->
        val buffer = ByteArray(8192)
        val bytes = ByteArrayOutputStream()
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            require(bytes.size() + n <= limit)
            bytes.write(buffer, 0, n)
        }
        bytes.toString("UTF-8")
    }

    private fun <T> fetch(start: String, limit: Long, read: (InputStream) -> T): T {
        var url = start.toHttpUrl()
        repeat(3) {
            if (Thread.currentThread().isInterrupted) throw IOException()
            val request = Request.Builder().url(url).header("User-Agent", "Moki-Android").build()
            val call = client.newCall(request)
            call.timeout().timeout(if (start.endsWith(".apk")) 180 else 30, TimeUnit.SECONDS)
            call.execute().use { response ->
                if (response.isRedirect) {
                    url = assetLocation(url, response.header("Location"))
                } else {
                    if (response.code != 200) throw IOException("HTTP " + response.code)
                    val body = response.body ?: throw IOException()
                    require(body.contentLength() <= limit)
                    return read(body.byteStream())
                }
            }
        }
        throw IOException("Too many redirects")
    }

    companion object {
        internal fun assetLocation(from: HttpUrl, location: String?): HttpUrl {
            val url = requireNotNull(location?.let { from.resolve(it) })
            require(from.host != "api.github.com" && url.isHttps && url.port == 443 &&
                url.username.isEmpty() && url.password.isEmpty() && url.fragment == null &&
                url.host in setOf("release-assets.githubusercontent.com", "objects.githubusercontent.com"))
            return url
        }
    }
}

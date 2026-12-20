package io.github.yintamaa.lifeagent

import com.google.zxing.integration.android.IntentIntegrator
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import io.github.yintamaa.lifeagent.mobile.Mobile
import org.json.JSONArray
import org.json.JSONObject

internal fun Activity.checkUpdates() {
    val current = BuildConfig.VERSION_NAME
    Toast.makeText(this, "正在检查 Android 更新…", Toast.LENGTH_SHORT).show()
    Thread {
        val outcome = runCatching {
            val response = HubClient("https://api.github.com", "").get("/repos/yintamaa/life-agent/releases?per_page=50")
            check(response.ok)
            val releases = JSONArray(response.body)
            var best = current
            var found = false
            for (i in 0 until releases.length()) {
                val release = releases.getJSONObject(i)
                if (release.optBoolean("draft") || release.optBoolean("prerelease")) continue
                val tag = release.getString("tag_name")
                if (!tag.startsWith("android-v")) continue
                val assets = release.getJSONArray("assets")
                if ((0 until assets.length()).none { assets.getJSONObject(it).getString("name") == "life-agent.apk" }) continue
                found = true
                best = Mobile.newer(tag, best) ?: best
            }
            check(found)
            best
        }
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            val version = outcome.getOrNull()
            val dialog = AlertDialog.Builder(this).setTitle("Android · 当前版本 $current")
            when (version) {
                null -> dialog.setMessage("未能读取公开版本，请检查网络后重试。").setPositiveButton("重试") { _, _ -> checkUpdates() }
                current -> dialog.setMessage("已是最新正式版。")
                else -> dialog.setMessage("发现 $version，下载后由 Android 验证签名并安装。")
                    .setPositiveButton("下载 APK") { _, _ ->
                        val url = "https://github.com/yintamaa/life-agent/releases/download/android-v$version/life-agent.apk"
                        runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                            .onFailure { Toast.makeText(this, "未找到浏览器", Toast.LENGTH_LONG).show() }
                    }
            }
            dialog.setNegativeButton("关闭", null).show()
        }
    }.start()
}

internal fun Activity.tryOffline() {
    startActivity(Intent(this, WelcomeActivity::class.java).putExtra("demo", true))
}

internal fun Activity.scanHub() {
    IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
        .setPrompt("扫描工作台手机连接码").setBeepEnabled(false).setOrientationLocked(false)
        .setCaptureActivity(PhoneScanner::class.java).initiateScan()
}

/**
 * Plain http is fine over Tailscale (WireGuard encrypts it) and to this
 * phone or the emulator host; anywhere else the token, SMS and
 * notifications travel in clear text.
 */
internal fun cleartextWarning(url: String): String {
    if (!url.startsWith("http://")) return ""
    val host = Uri.parse(url).host ?: ""
    return if (Prefs.isTrustedPlainHost(host)) "" else "⚠ 这是未加密的 http 地址：令牌、短信和通知会明文传输。建议经 Tailscale 访问，或用 https。"
}

internal fun Activity.verifyScan(raw: String, onVerified: (String) -> Unit) {
    val address = Mobile.origin(raw)
    if (address == null) {
        Toast.makeText(this, "请扫描工作台的手机连接码", Toast.LENGTH_LONG).show()
        return
    }
    AlertDialog.Builder(this).setTitle("核对工作台地址")
        .setMessage("$address\n\n只连接自己的工作台。校验时不会发送旧令牌或设备数据。")
        .setNegativeButton("取消", null)
        .setPositiveButton("检查连接") { _, _ ->
            verifyHub(address, "") { onVerified(address) }
        }.show()
}

internal fun Activity.verifyHub(address: String, token: String, onVerified: () -> Unit) {
    val previous = Prefs(this).hub
    val progress = AlertDialog.Builder(this).setMessage("正在检查连接…").setNegativeButton("取消", null).show()
    Thread {
        val ok = runCatching {
            val r = HubClient(address, token).get("/api/device/info")
            r.ok && JSONObject(r.body).let { it.has("user") && it.has("ingest") && it.has("stream") }
        }.getOrDefault(false)
        runOnUiThread {
            if (isDestroyed || isFinishing || !progress.isShowing) return@runOnUiThread
            progress.dismiss()
            if (previous != Prefs(this).hub) return@runOnUiThread
            if (ok) onVerified()
            else AlertDialog.Builder(this).setTitle("无法连接工作台")
                .setMessage("请检查地址和手机网络。如果工作台需要访问令牌，请使用手动连接并核对令牌。")
                .setPositiveButton("知道了", null).show()
        }
    }.start()
}

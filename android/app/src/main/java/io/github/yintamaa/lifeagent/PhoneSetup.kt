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

internal fun Activity.scanHub() {
    IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
        .setPrompt("扫描电脑「设备配对」里的二维码").setBeepEnabled(false).setOrientationLocked(false)
        .setCaptureActivity(PhoneScanner::class.java).initiateScan()
}

package io.github.yintamaa.lifeagent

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

/** No Hub, permission prompts, device interfaces or persistent state. */
internal fun Activity.tryOffline() {
    AlertDialog.Builder(this).setTitle("离线体验 · 今天")
        .setMessage("产品群里有人问「明天评审，能帮忙列出发布风险吗？」\n\n小刺可以先整理一份清单，你来决定是否发送。")
        .setPositiveButton("交给小刺") { _, _ ->
            AlertDialog.Builder(this).setTitle("示例草稿 · 等你确认")
                .setMessage("建议先确认两件事。旧版能否保留设置升级？扫码失败时能否改用手动连接？\n\n这是离线示例，不会发送消息。")
                .setNegativeButton("退回修改") { _, _ ->
                    AlertDialog.Builder(this).setTitle("小刺已修改 · 示例")
                        .setMessage("发布前用旧版升级一次，再断网检查扫码失败后能否恢复。")
                        .setPositiveButton("结束体验", null).show()
                }.setPositiveButton("模拟发送") { _, _ ->
                    Toast.makeText(this, "体验完成，没有发送真实消息。", Toast.LENGTH_LONG).show()
                }.show()
        }.setNegativeButton("退出体验", null).show()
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
            val previous = Prefs(this).hub
            val progress = AlertDialog.Builder(this).setMessage("正在检查连接…").setNegativeButton("取消", null).show()
            Thread {
                val ok = runCatching {
                    val r = HubClient(address, "").get("/api/device/info")
                    r.ok && JSONObject(r.body).let { it.has("user") && it.has("ingest") && it.has("stream") }
                }.getOrDefault(false)
                runOnUiThread {
                    if (isDestroyed || isFinishing || !progress.isShowing) return@runOnUiThread
                    progress.dismiss()
                    if (previous != Prefs(this).hub) return@runOnUiThread
                    if (ok) onVerified(address)
                    else AlertDialog.Builder(this).setTitle("无法连接，原设置已保留")
                        .setMessage("请确认手机已接入获准访问工作台的网络。使用令牌时，请手动填写地址和令牌。")
                        .setPositiveButton("知道了", null).show()
                }
            }.start()
        }.show()
}

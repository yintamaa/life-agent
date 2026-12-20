package io.github.yintamaa.lifeagent.mobile

/** The Hub can reject the phone after pairing. Retrying the same credential
 * is useful for a network failure, but can never renew revoked access. */
enum class ConnectionIssue(val title: String, val detail: String, val retry: Boolean, val pair: Boolean) {
    UNREACHABLE("暂时连不上工作台", "请确认工作台正在运行，手机和电脑能互访。电脑换了网络可重新配对。", true, true),
    REVOKED("这台手机的授权已失效", "请在电脑「设置 → 设备配对」生成新配对码，再用手机扫码或输入配对码。", false, true),
    WEBVIEW("需要更新 Android 系统 WebView", "请在手机应用商店更新 Android 系统 WebView，更新后返回这里重试。", true, false);

    companion object {
        // WebView and the native network layer can report the same failure
        // more than once, sometimes followed by a generic load error.
        fun fromResponse(code: Int, previous: ConnectionIssue? = null): ConnectionIssue =
            when {
                previous == WEBVIEW -> WEBVIEW
                code == 401 || previous == REVOKED -> REVOKED
                else -> UNREACHABLE
            }
    }
}

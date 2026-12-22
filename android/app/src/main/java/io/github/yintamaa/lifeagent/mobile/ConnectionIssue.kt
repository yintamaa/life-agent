package io.github.yintamaa.lifeagent.mobile

/** The Hub can reject the phone after pairing. Retrying the same credential
 * is useful for a network failure, but can never renew revoked access. */
enum class ConnectionIssue(val title: String, val detail: String, val retry: Boolean, val pair: Boolean) {
    UNREACHABLE("暂时连不上工作台", "请查看连接状态，并确认电脑工作台正在运行。线路恢复后会自动重试。", true, true),
    REVOKED("这台手机的授权已失效", "请在电脑工作台右上角打开「设备配对」，重新生成配对码或跨网邀请。", false, true),
    WEBVIEW("需要更新 Android 系统 WebView", "请在手机应用商店更新 Android 系统 WebView，更新后返回这里重试。", true, false);

    companion object {
        // A disconnected WebSocket can also end the inner TLS handshake.
        // Only a certificate/hostname failure proves an identity mismatch.
        fun identityFailure(error: Throwable): Boolean =
            generateSequence(error) { it.cause }.take(10).any {
                it is java.security.cert.CertificateException || it is javax.net.ssl.SSLPeerUnverifiedException
            }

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

package io.github.yintamaa.lifeagent.mobile

import java.net.URI

/** Private chat previews are opt-in per app and per destination. No client access. */
object ChatNotifications {
    val packages = setOf("com.tencent.mm", "com.tencent.mobileqq", "com.ss.android.lark", "com.larksuite.suite")

    fun canTest(url: String, testing: Boolean): Boolean {
        if (!testing) return false
        val uri = runCatching { URI(url) }.getOrNull() ?: return false
        if (uri.host == null || uri.rawPath !in setOf("", "/") || uri.userInfo != null || uri.rawQuery != null || uri.fragment != null) return false
        return uri.scheme == "https" || (uri.scheme == "http" && uri.host in setOf("localhost", "127.0.0.1"))
    }

    fun selection(allowed: Set<String>, approved: Set<String>, testing: Boolean): Set<String> =
        (allowed - packages) + if (testing) approved.intersect(packages) else emptySet()

    private val secret = Regex("验证码|校验码|动态码|动态密码|确认码|激活码|安全码|登录码|verification code|security code|one[- ]time|\\bOTP\\b|code is", RegexOption.IGNORE_CASE)

    fun sensitive(pkg: String, title: String, body: String): Boolean =
        pkg in packages && (secret.containsMatchIn(title) || secret.containsMatchIn(body))
}

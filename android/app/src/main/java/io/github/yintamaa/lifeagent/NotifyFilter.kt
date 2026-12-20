package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.ChatNotifications

/**
 * Which notifications are worth sending to the hub. Kept free of Android
 * types so it can be unit-tested on the JVM.
 */
object NotifyFilter {
    /**
     * Pre-selected when installed: payments, banks, parcels and travel — the
     * apps whose notifications carry life records. Chat apps (WeChat, QQ,
     * Feishu) are never preselected. A desktop client does not grant the hub
     * access to personal messages.
     */
    val DEFAULT_PACKAGES = setOf(
        "com.eg.android.AlipayGphone", // 支付宝
        "com.unionpay", // 云闪付
        "cmb.pb", // 招商银行
        "com.cmbchina.ccd.pluto.cmbActivity", // 掌上生活
        "com.icbc", // 工商银行
        "com.chinamworld.main", // 建设银行
        "com.android.bankabc", // 农业银行
        "com.chinamworld.bocmbci", // 中国银行
        "com.bankcomm.Bankcomm", // 交通银行
        "cn.com.spdb.mobilebank.per", // 浦发银行
        "com.ecitic.bank.mobile", // 中信银行
        "com.cainiao.wireless", // 菜鸟
        "com.sf.activity", // 顺丰速运
        "com.MobileTicket", // 铁路 12306
        "ctrip.android.view", // 携程
        "com.sdu.didi.psnger", // 滴滴出行
    )

    /** Never collect SMS app notifications. SMS is read from the provider. */
    val NEVER = setOf(
        "com.google.android.apps.messaging", "com.android.mms", "com.android.messaging",
        "com.samsung.android.messaging",
    )

    /**
     * @param ongoing    FLAG_ONGOING_EVENT / FLAG_FOREGROUND_SERVICE (music, downloads, navigation)
     * @param summary    FLAG_GROUP_SUMMARY (the group header duplicates its children)
     * @param redacted   the system's placeholder text for notifications it hides from
     *                   listeners (Android 15+ does this for one-time codes); such
     *                   notifications carry no content worth keeping
     */
    fun accept(
        pkg: String,
        ownPkg: String,
        allowed: Set<String>,
        ongoing: Boolean,
        summary: Boolean,
        title: String,
        text: String,
        redacted: String = "",
        chatTest: Boolean = false,
    ): Boolean {
        if (pkg == ownPkg || pkg in NEVER || pkg !in allowed) return false
        if (ongoing || summary) return false
        if (pkg in ChatNotifications.packages && (!chatTest || ChatNotifications.sensitive(pkg, title, text))) return false
        if (redacted.isNotEmpty() && text.trim() == redacted) return false
        return title.isNotBlank() || text.isNotBlank()
    }
}

package io.github.yintamaa.lifeagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotifyFilterTest {
    private val own = "io.github.yintamaa.lifeagent"
    private val allowed = setOf("com.eg.android.AlipayGphone", "com.tencent.mm")

    @Test fun acceptsAllowedApp() {
        assertTrue(NotifyFilter.accept("com.eg.android.AlipayGphone", own, allowed, false, false, "收款到账", "10 元"))
    }

    @Test fun rejects() {
        assertFalse("not allowed", NotifyFilter.accept("com.other", own, allowed, false, false, "t", "x"))
        assertFalse("chat app even if allowed", NotifyFilter.accept("com.tencent.mm", own, allowed, false, false, "t", "x"))
        assertFalse("own app", NotifyFilter.accept(own, own, allowed + own, false, false, "t", "x"))
        assertFalse("ongoing", NotifyFilter.accept("com.eg.android.AlipayGphone", own, allowed, true, false, "t", "x"))
        assertFalse("group summary", NotifyFilter.accept("com.eg.android.AlipayGphone", own, allowed, false, true, "t", "x"))
        assertFalse("empty", NotifyFilter.accept("com.eg.android.AlipayGphone", own, allowed, false, false, " ", ""))
        assertFalse("hidden by the system", NotifyFilter.accept("com.eg.android.AlipayGphone", own, allowed, false, false,
            "支付宝", "Sensitive notification content hidden", "Sensitive notification content hidden"))
    }

    @Test fun defaultsExcludeChatApps() {
        assertTrue(NotifyFilter.DEFAULT_PACKAGES.none { it in NotifyFilter.NEVER })
    }

    @Test fun trustedPlainHosts() {
        for (h in listOf("mac.tail1234.ts.net", "100.64.0.1", "100.127.255.254", "localhost", "127.0.0.1", "10.0.2.2")) {
            assertTrue(h, Prefs.isTrustedPlainHost(h))
        }
        for (h in listOf("192.168.1.50", "100.63.0.1", "100.128.0.1", "100.64.example.com", "100.64.0.1.evil.com",
            "100.064.0.1", "hub.example.com")) {
            assertFalse(h, Prefs.isTrustedPlainHost(h))
        }
    }

    @Test fun normalizeHubUrl() {
        assertEquals("https://mac.tail.ts.net", Prefs.normalizeHubUrl(" mac.tail.ts.net/ "))
        assertEquals("http://10.0.2.2:8080", Prefs.normalizeHubUrl("http://10.0.2.2:8080/"))
        assertEquals("", Prefs.normalizeHubUrl("  "))
    }
}

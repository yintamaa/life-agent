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

    @Test fun chatPreviewIsRestrictedToExplicitTests() {
        for (pkg in listOf("com.tencent.mm", "com.tencent.mobileqq", "com.ss.android.lark", "com.larksuite.suite")) {
            assertFalse(pkg in NotifyFilter.DEFAULT_PACKAGES)
            assertFalse(NotifyFilter.accept(pkg, own, setOf(pkg), false, false, "t", "x"))
            assertFalse(NotifyFilter.accept(pkg, own, emptySet(), false, false, "t", "x", chatTest = true))
            assertTrue(NotifyFilter.accept(pkg, own, setOf(pkg), false, false, "t", "x", chatTest = true))
            assertFalse(NotifyFilter.accept(pkg, own, setOf(pkg), false, false, "验证码", "123456", chatTest = true))
            assertFalse(NotifyFilter.accept(pkg, own, setOf(pkg), false, false, "t", "hidden", "hidden", true))
        }
    }

    @Test fun defaultsExcludeChatApps() {
        assertTrue(NotifyFilter.DEFAULT_PACKAGES.none { it in NotifyFilter.NEVER })
    }

    @Test fun trustedPlainHosts() {
        for (h in listOf("mac.tail1234.ts.net", "localhost", "127.0.0.1")) {
            assertTrue(h, Prefs.isTrustedPlainHost(h, debug = false))
        }
        // CGNAT addresses are not proof of Tailscale; the emulator host only counts in debug builds.
        for (h in listOf("192.168.1.50", "100.64.0.1", "10.0.2.2", "hub.example.com", "ts.net.evil.com")) {
            assertFalse(h, Prefs.isTrustedPlainHost(h, debug = false))
        }
        assertTrue(Prefs.isTrustedPlainHost("10.0.2.2", debug = true))
    }

    @Test fun normalizeHubUrl() {
        assertEquals("https://mac.tail.ts.net", Prefs.normalizeHubUrl(" mac.tail.ts.net/ "))
        assertEquals("http://10.0.2.2:8080", Prefs.normalizeHubUrl("http://10.0.2.2:8080/"))
        assertEquals("", Prefs.normalizeHubUrl("  "))
    }
}

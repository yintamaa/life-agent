package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.ChatNotifications
import org.junit.Assert.*
import org.junit.Test

class ChatNotificationsTest {
    @Test fun privateNotificationsNeedAnExplicitSelectionForThisHub() {
        val old = setOf("ordinary", "com.tencent.mm", "com.tencent.mobileqq")
        assertEquals(setOf("ordinary"), ChatNotifications.selection(old, emptySet(), true))
        val optedIn = setOf("com.tencent.mobileqq", "unknown")
        assertEquals(setOf("ordinary", "com.tencent.mobileqq"), ChatNotifications.selection(old, optedIn, true))
        assertEquals(setOf("ordinary"), ChatNotifications.selection(old, optedIn, false))
    }

    @Test fun testsRequireHttpsOrLoopback() {
        for (url in listOf("https://example.org", "http://127.0.0.1:8080")) {
            assertTrue(ChatNotifications.canTest(url, true))
            assertFalse(ChatNotifications.canTest(url, false))
        }
        for (url in listOf("", "http://example.org", "http://localhost.example.org", "https://name@example.org", "https://example.org/a"))
            assertFalse(url, ChatNotifications.canTest(url, true))
    }

    @Test fun secretsAreFilteredBeforeQueueing() {
        for (pkg in ChatNotifications.packages) {
            assertTrue(ChatNotifications.sensitive(pkg, "验证码", "123456"))
            assertTrue(ChatNotifications.sensitive(pkg, "a", "Your OTP is 123456"))
            assertFalse(ChatNotifications.sensitive(pkg, "a", "正常摘要"))
        }
    }
}

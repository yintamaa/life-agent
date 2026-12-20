package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.Mobile
import io.github.yintamaa.lifeagent.mobile.Demo
import org.junit.Assert.*
import org.junit.Test

class MobileTest {
    @Test fun simulatedSendKeepsReviewedText() {
        assertNull(Demo.INBOX.send().draft)
        assertNotEquals(Demo.DRAFT.draft, Demo.REVISED.draft)
        for (step in listOf(Demo.DRAFT, Demo.REVISED)) {
            assertEquals(step.draft, step.send().draft)
            assertEquals(step.send(), step.send().send())
        }
    }
    @Test fun addressOnly() {
        val p = "life-agent:connect:"
        val url = "https://hub.example.org:8443"
        assertEquals(url, Mobile.origin(p + url))
        for (bad in listOf("http://hub", "https://a@hub", "https://hub:99999", "https://hub#x",
            "https://hub?token=x", "https://hub/path", "https://127.0.0.1", "file:///a", "https://hub\\@x"))
            assertNull(bad, Mobile.origin(p + bad))
        assertNull(Mobile.origin(url))
    }
    @Test fun stableOnly() {
        assertEquals("0.10.0", Mobile.newer("android-v0.10.0", "0.9.9"))
        for (tag in listOf("android-v0.2.0", "android-v0.1.0", "v2.1.0", "android-v3.1.0-beta", "android-v3.1.0/foo"))
            assertNull(Mobile.newer(tag, "0.2.0"))
    }
}

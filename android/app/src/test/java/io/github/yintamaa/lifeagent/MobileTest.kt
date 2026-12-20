package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.Mobile
import io.github.yintamaa.lifeagent.mobile.ConnectionIssue
import io.github.yintamaa.lifeagent.mobile.Invite
import org.junit.Assert.*
import org.junit.Test

class MobileTest {
    @Test fun revokedCredentialsCannotBeRetried() {
        val revoked = ConnectionIssue.fromResponse(401)
        assertTrue(revoked.pair)
        assertFalse(revoked.retry)
        assertEquals(revoked, ConnectionIssue.fromResponse(503, revoked))
        assertEquals(revoked, ConnectionIssue.fromResponse(401, ConnectionIssue.UNREACHABLE))
    }

    @Test fun freshLoadResetsRecoveryAndWebViewUpdateDoesNotReplacePairing() {
        val network = ConnectionIssue.fromResponse(503)
        assertTrue(network.pair && network.retry)
        val webView = ConnectionIssue.fromResponse(0, ConnectionIssue.WEBVIEW)
        assertTrue(webView.retry)
        assertFalse(webView.pair)
    }

    @Test fun invitesMatchDesktop() {
        assertEquals("45606514", Invite.digits("a".repeat(64), "b".repeat(64), "example"))
        assertEquals("https://192.168.1.11:32160", Invite.parse("g008 b03n qk8n")?.origin)
        assertEquals("https://10.0.0.1:32191", Invite.parse("00001Z3NQK8N")?.origin)
        assertEquals("https://172.31.255.254:32172", Invite.parse("H1ZZYC3NQK8N")?.origin)
        val raw = "life-agent:pair:1:H230173NQK8N:" + "f".repeat(64)
        assertEquals("https://100.64.12.1:32167", Invite.parse(raw, true)?.origin)
        assertNull(Invite.parse(raw))
        assertNull(Invite.parse(raw + "x", true))
        for (bad in listOf("", "ZZZZZZZZZZZZ","000000ZZZZZZ","A0000000000!","https://hub/")) {
            assertNull(Invite.parse(bad))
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

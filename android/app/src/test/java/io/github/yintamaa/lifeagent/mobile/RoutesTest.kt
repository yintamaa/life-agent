package io.github.yintamaa.lifeagent.mobile

import io.github.yintamaa.lifeagent.Hub
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class RoutesTest {
    private val paths = Routes("https://192.168.1.11:32160", "https://100.64.12.1:32167", "https://relay.example.org")
    private val pin = "a".repeat(64)

    @Test fun qrAndRelayShareTheDesktopFormat() {
        val doc = paths.json().put("Code", "G008B03NQK8N").put("Pin", pin)
        fun qr() = "life-agent:pair:2:" + Base64.getUrlEncoder().withoutPadding().encodeToString(doc.toString().toByteArray())
        val scanned = requireNotNull(Invite.parse(qr(), true))
        assertEquals(paths, scanned.routes)
        assertEquals(pin, scanned.relayKey)
        assertNull(Invite.parse(qr()))
        doc.put("LAN", "https://192.168.1.12:32160")
        assertNull(Invite.parse(qr(), true))
        doc.put("LAN", paths.lan).put("Pin", "not-a-key")
        assertNull(Invite.parse(qr(), true))
        assertNull(Invite.parse("123 456 789"))
        val manual = requireNotNull(Invite.parse("123 456 789", relay = paths.relay + "/"))
        assertEquals("123456789", manual.code)
        assertEquals(paths.relay, manual.routes.relay)
        assertTrue(manual.pin.isEmpty())
        assertEquals(Invite.digest("life-agent:phone:123456789".toByteArray()), manual.relayKey)
    }

    @Test fun relayEnvelopeNeedsNoPresetAndPinsChecksAfterTypedApproval() {
        val doc = org.json.JSONObject().put("Code", "123456789").put("Relay", paths.relay + "/")
            .put("Pin", pin).put("Node", "b".repeat(64))
        fun qr() = Invite.RELAY_PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(doc.toString().toByteArray())
        val fresh = requireNotNull(Invite.parse(qr()))
        assertEquals(fresh, Invite.parse(qr(), qr = true))
        assertEquals(paths.relay, fresh.origin)
        assertEquals(pin, fresh.relayKey)
        assertEquals(Routes(relay = paths.relay), fresh.routes)
        val typed = requireNotNull(Invite.parse("123-456 789", relay = paths.relay))
        assertNotEquals(pin, typed.relayKey)
        assertEquals(fresh, typed.copy(pin = pin))
        assertNull(Invite.parse(qr() + "="))
        for ((key, value) in listOf("Code" to "12345678", "Pin" to "bad", "Node" to "", "Relay" to "https://x@relay.example.org")) {
            val old = doc.getString(key)
            doc.put(key, value)
            assertNull(key, Invite.parse(qr()))
            doc.put(key, old)
        }
        assertNull(Invite.parse(Invite.RELAY_PREFIX + "x".repeat(2049)))
    }

    @Test fun neverUsePublicUrlsAsPrivateAddressesOrAllowRelayCredentials() {
        for (bad in listOf("https://example.org:32160", "https://10.0.1.2:3000", "http://10.0.1.2:32160",
            "https://10.0.1.2:32160/", "https://100.128.0.1:32160", "https://172.32.0.1:32160", "https://127.0.0.1:32160")) {
            assertNull(bad, Routes.direct(bad))
        }
        for (bad in listOf("https://user@example.org", "https://example.org/a", "https://example.org?x",
            "https://中继.example", "https://a_b.example", "https://-bad.example", "https://example..org",
            "https://host/%2f", "https://[::1%25lo0]",
            "http://example.org", "https://example.org:0", "https://example.org:", "https://example.org:65536")) {
            assertNull(bad, Invite.parse("123456789", relay = bad))
        }
        for (valid in listOf("https://[::1]:443", "https://127.0.0.1:8443", "https://r-2.example.org")) {
            assertEquals(valid, Routes.relayRoot(valid))
        }
        assertNull(Routes.fromJson(paths.json().put("LAN", paths.tailscale)))
        assertNull(Routes.fromJson(paths.json().put("Relay", "http://wrong")))
    }

    @Test fun interruptedTunnelIsOfflineAndOnlyAnIdentityFailureBlocksRetry() {
        val interrupted = javax.net.ssl.SSLHandshakeException("socket closed")
        assertFalse(ConnectionIssue.identityFailure(interrupted))
        assertTrue(ConnectionIssue.identityFailure(interrupted.initCause(java.security.cert.CertificateException())))
        assertTrue(ConnectionIssue.identityFailure(javax.net.ssl.SSLPeerUnverifiedException("different host")))
        val only = Routes(relay = paths.relay)
        val failed = LinkReport.probe(only) { _, _ ->
            throw javax.net.ssl.SSLHandshakeException("TLS").apply {
                initCause(java.security.cert.CertificateException("changed"))
            }
        }
        assertTrue(ConnectionIssue.identityFailure(requireNotNull(runCatching { failed.requireActive() }.exceptionOrNull())))
        assertTrue(LinkReport.probe(only) { link, _ -> PathCheck(link, Reach.ONLINE) }.guidance().contains("启用直连"))
        assertFalse(LinkReport.probe(only) { link, _ -> PathCheck(link, Reach.OFFLINE) }.guidance().contains("Wi-Fi"))
    }

    @Test fun allConfiguredChecksRunTogetherAndOnlyOnePathIsSelected() {
        val all = CountDownLatch(3)
        val report = LinkReport.probe(paths) { link, _ ->
            all.countDown()
            assertTrue(all.await(2, TimeUnit.SECONDS))
            PathCheck(link, Reach.ONLINE)
        }
        assertEquals(Link.LAN, report.active)
        assertTrue(report.checks.all { it.state == Reach.ONLINE })
        val second = LinkReport.probe(paths) { link, _ ->
            PathCheck(link, if (link == Link.LAN) Reach.IDENTITY else Reach.ONLINE)
        }
        assertEquals(Link.TAILSCALE, second.active)
        val fallback = LinkReport.probe(paths) { link, _ ->
            if (link != Link.RELAY) throw java.io.IOException("network")
            PathCheck(link, Reach.ONLINE)
        }
        assertEquals(Link.RELAY, fallback.active)
        val closed = LinkReport.probe(paths) { link, _ ->
            PathCheck(link, if (link == Link.RELAY) Reach.REVOKED else Reach.ONLINE)
        }
        assertTrue(closed.revoked)
        assertNull(closed.active)
        assertFalse(closed.describe().contains("使用中"))
        assertFalse(closed.describe().contains("可用"))
        assertTrue(closed.checks.all { it.state == Reach.REVOKED })
        val legacy = LinkReport.probe(Routes.single(paths.lan)) { link, _ -> PathCheck(link, Reach.ONLINE) }
        assertEquals(listOf(Reach.REVOKED, Reach.MISSING, Reach.MISSING), legacy.authorizationLost().checks.map { it.state })
        assertEquals(2, legacy.checks.count { it.state == Reach.MISSING })
        assertEquals(Link.LAN, legacy.active)
        assertTrue(legacy.guidance().contains("手机流量"))
        assertTrue(closed.guidance().contains("重新配对"))
        assertTrue(second.guidance().contains("身份不符"))
        assertTrue(report.guidance().contains("中继可用"))
        assertTrue(fallback.guidance().contains("正在使用公网中继"))
    }

    @Test fun tailscalePreferenceOnlyReordersVerifiedRoutes() {
        fun report(tail: Reach, lan: Reach = Reach.ONLINE) = LinkReport(listOf(
            PathCheck(Link.LAN, lan), PathCheck(Link.TAILSCALE, tail), PathCheck(Link.RELAY, Reach.MISSING)
        ), 1, preferTailscale = true)
        val both = report(Reach.ONLINE)
        assertTrue(both.hasTailscale)
        assertEquals(Link.TAILSCALE, both.requireActive())
        assertTrue(both.describe().contains("Tailscale   使用中"))
        assertTrue(both.guidance().contains("已通过 Tailscale"))
        assertEquals(Link.LAN, both.copy(preferTailscale = false).active)
        assertTrue(report(Reach.OFFLINE).guidance().contains("已改用局域网"))
        assertEquals(Link.LAN, report(Reach.IDENTITY).active)
        assertTrue(report(Reach.IDENTITY).guidance().contains("身份不符"))
        assertNull(report(Reach.IDENTITY, Reach.OFFLINE).active)
        assertNull(report(Reach.ONLINE, Reach.REVOKED).active)
        assertNull(both.authorizationLost().active)
        assertFalse(report(Reach.MISSING).hasTailscale)
        assertTrue(report(Reach.MISSING, Reach.OFFLINE).guidance().contains("还没有 Tailscale 地址"))
        assertTrue(report(Reach.OFFLINE, Reach.OFFLINE).guidance().contains("同一 Tailscale 网络"))
    }

    @Test fun roamingKeepsTheOutboxGenerationUntilTheHubIdentityChanges() {
        val old = Hub(paths.lan, "token", 7, pin)
        assertEquals(7, old.generationFor(paths.tailscale, pin))
        assertEquals(7, old.generationFor(paths.relay, pin))
        assertEquals(8, old.generationFor(paths.lan, "b".repeat(64)))
        assertEquals(8, old.generationFor(paths.lan, ""))
        assertEquals(8, old.copy(pin = "").generationFor(paths.relay, ""))
    }

    @Test fun draftAccessFollowsThePairingNotTheActiveRoute() {
        val paired = Hub(paths.lan, "token", 7, pin)
        assertTrue(paired.sameAuthorization(paired.copy(url = paths.tailscale, routes = paths)))
        assertTrue(paired.sameAuthorization(paired.copy(url = paths.relay)))
        assertFalse(paired.sameAuthorization(paired.copy(token = "new")))
        assertFalse(paired.sameAuthorization(paired.copy(pin = "b".repeat(64))))
        val legacy = paired.copy(pin = "")
        assertFalse(legacy.sameAuthorization(legacy.copy(url = paths.relay)))
    }
}

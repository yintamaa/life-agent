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

    @Test fun neverUsePublicUrlsAsPrivateAddressesOrAllowRelayCredentials() {
        for (bad in listOf("https://example.org:32160", "https://10.0.1.2:3000", "http://10.0.1.2:32160",
            "https://10.0.1.2:32160/", "https://100.128.0.1:32160", "https://172.32.0.1:32160", "https://127.0.0.1:32160")) {
            assertNull(bad, Routes.direct(bad))
        }
        for (bad in listOf("https://user@example.org", "https://example.org/a", "https://example.org?x",
            "http://example.org", "https://example.org:0", "https://example.org:", "https://example.org:65536")) {
            assertNull(bad, Invite.parse("123456789", relay = bad))
        }
        assertNull(Routes.fromJson(paths.json().put("LAN", paths.tailscale)))
        assertNull(Routes.fromJson(paths.json().put("Relay", "http://wrong")))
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

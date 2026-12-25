package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.*
import org.junit.Assert.*
import org.junit.Test

class NearbyTest {
    @Test fun lanOnlyUpgradeAndVpnFailureHaveDifferentNextSteps() {
        fun report(state: Reach) = LinkReport(listOf(PathCheck(Link.LAN, Reach.ONLINE),
            PathCheck(Link.TAILSCALE, state), PathCheck(Link.RELAY, Reach.MISSING)))
        assertTrue(report(Reach.MISSING).guidance().contains("启用两种直连"))
        assertTrue(report(Reach.OFFLINE).guidance().contains("暂时连不上"))
        assertTrue(report(Reach.ONLINE).guidance().contains("已就绪"))
    }

    @Test fun aStandingTailLabelStillRequiresAMatchingCode() {
        val packet = "MOKI1 moki-abcdef123456abcdef123456 32167"
        val hub = NearbyHub.tail(packet, "100.64.12.1")!!
        assertEquals(hub, NearbyHub.tail(packet, "100.64.12.1"))
        assertNull(Invite.parse(hub.label))
        assertTrue(hub.accepts(Invite.parse("H230173NQK8N")!!))
        assertFalse(hub.accepts(Invite.parse("G008803NQK8N")!!))
        assertFalse(NearbyHub.tail(packet, "100.64.12.2")!!.accepts(Invite.parse("H230173NQK8N")!!))
    }

    @Test fun directedPinOnlyRequestsPersonalPairingOnOneVpnRoute() {
        val id = "moki-abcdef123456abcdef123456"
        val pin = "a".repeat(64)
        val packet = "MOKI2 $id 32167 $pin 书房 Mac mini"
        val item = NearbyHub.tail(packet, "100.64.12.1")!!
        assertEquals("书房 Mac mini", item.display)
        assertEquals(pin, item.noteKey)
        val invite = item.personalInvite()!!
        assertTrue(invite.personal)
        assertEquals(Invite.Confirmation.VERIFYING, invite.confirmation(true))
        assertEquals(Invite.Confirmation.COMPUTER, invite.confirmation(null))
        assertEquals(Invite.Confirmation.COMPUTER, invite.confirmation(false))
        assertEquals(Invite.Confirmation.DIGITS, Invite.parse("H230173NQK8N")!!.confirmation(true))
        assertEquals(pin, invite.pin)
        assertEquals(Routes(tailscale = item.origin), invite.routes)
        assertNull(Invite.parse(packet))
        assertNull(NearbyHub.tail("MOKI1 $id 32167", "100.64.12.1")!!.personalInvite())
        assertNull(NearbyHub.tail(packet, "192.168.1.3"))
        assertNull(NearbyHub.restore(id, "https://192.168.1.3:32167", "name", pin))
        for (bad in listOf(packet + "\n", packet + "\u202e", packet.replace(pin, "bad"), packet + "a".repeat(48)))
            assertNull(NearbyHub.tail(bad, "100.64.12.1"))
    }

    @Test fun onlyLocalTypedCandidatesCanRequestEnrollment() {
        val id = "moki-abcdef123456abcdef123456"
        val lan = NearbyHub.from(id, "192.168.1.8", 32160, Link.LAN)!!
        assertEquals("ABCDEF", lan.label)
        assertEquals("https://192.168.1.8:32160", lan.origin)
        assertEquals(lan, NearbyHub.restore(id, lan.origin))
        assertNull(NearbyHub.restore(id, "https://example.org"))
        assertTrue(lan.accepts(Invite.parse("g008 803n qk8n")!!))
        assertFalse(lan.accepts(Invite.parse("G008813NQK8N")!!))
        assertFalse(lan.accepts(Invite.parse("G008903NQK8N")!!))
        assertFalse(lan.accepts(Invite.parse("123456789", relay = "https://example.org")!!))
        assertFalse(lan.accepts(Invite(id, lan.origin, "")))
        assertNull(Invite.parse(id))
        val msg = "MOKI1 $id 32191"
        assertEquals(Link.TAILSCALE, NearbyHub.tail(msg, "100.64.2.18")?.path)
        assertNull(NearbyHub.tail(msg, "192.168.1.1"))
        assertNull(NearbyHub.tail(msg + "0", "100.64.2.18"))
        assertNull(NearbyHub.from(id, "100.64.2.18", 32191, Link.LAN))
        assertNull(NearbyHub.from(id, "192.168.1.8", 80, Link.LAN))
        for (host in listOf("8.8.8.8", "127.0.0.1", "example.org", "192.168.1.1/path"))
            assertNull(NearbyHub.from(id, host, 32160, Link.LAN))
        for (bad in listOf("", "moki-", "moki-ABCDEF123456abcdef123456", id + " ", "G008B03NQK8N"))
            assertNull(NearbyHub.from(bad, "192.168.1.1", 32160, Link.LAN))
    }
}

import XCTest
@testable import LifeCore

final class NearbyTests: XCTestCase {
    func testLanOnlyUpgradeAndVpnFailureHaveDifferentNextSteps() {
        func report(_ state: Reach) -> LinkReport {
            LinkReport(checks: [PathCheck(path: .lan, state: .online),
                                PathCheck(path: .tailscale, state: state),
                                PathCheck(path: .relay, state: .missing)], at: Date())
        }
        XCTAssertTrue(report(.missing).guidance.contains("启用两种直连"))
        XCTAssertTrue(report(.offline).guidance.contains("暂时连不上"))
        XCTAssertTrue(report(.online).guidance.contains("已就绪"))
    }

    func testStandingTailscaleLabelStillRequiresAMatchingCode() throws {
        let packet = Data("MOKI1 moki-abcdef123456abcdef123456 32167".utf8)
        let hub = try XCTUnwrap(NearbyHub.tail(packet, host: "100.64.12.1"))
        XCTAssertEqual(hub, NearbyHub.tail(packet, host: "100.64.12.1"))
        XCTAssertThrowsError(try Invite(hub.label))
        let code = try Invite("H230173NQK8N")
        XCTAssertTrue(hub.accepts(code))
        XCTAssertFalse(hub.accepts(try Invite("G008803NQK8N")))
        let other = try XCTUnwrap(NearbyHub.tail(packet, host: "100.64.12.2"))
        XCTAssertFalse(other.accepts(code))
    }

    func testOnlyDirectedPinsCanSelectPersonalPairing() throws {
        let id = "moki-abcdef123456abcdef123456"
        let pin = String(repeating: "a", count: 64)
        let msg = "MOKI2 \(id) 32167 \(pin) 书房 Mac mini"
        let item = try XCTUnwrap(NearbyHub.tail(Data(msg.utf8), host: "100.64.12.1"))
        XCTAssertEqual(item.display, "书房 Mac mini")
        XCTAssertEqual(item.noteKey, pin)
        let invite = try XCTUnwrap(Invite(personal: item))
        XCTAssertTrue(invite.personal)
        XCTAssertEqual(invite.confirmation(automatic: true), .verifying)
        XCTAssertEqual(invite.confirmation(automatic: false), .computer)
        XCTAssertEqual(invite.confirmation(automatic: nil), .computer)
        XCTAssertEqual(try Invite("H230173NQK8N").confirmation(automatic: true), .digits)
        XCTAssertEqual(invite.pin, pin)
        XCTAssertEqual(invite.routes, Routes(tailscale: item.origin.absoluteString))
        XCTAssertThrowsError(try Invite(msg))
        let legacy = try XCTUnwrap(NearbyHub.tail(Data("MOKI1 \(id) 32167".utf8), host: "100.64.12.1"))
        XCTAssertNil(Invite(personal: legacy))
        XCTAssertNil(NearbyHub.tail(Data(msg.utf8), host: "192.168.1.3"))
        XCTAssertNil(NearbyHub(name: id, host: "192.168.1.3", port: 32167, path: .lan, pin: pin))
        for invalid in [msg + "\n", msg + "\u{202e}", msg.replacingOccurrences(of: pin, with: "bad"), msg + String(repeating: "a", count: 48)] {
            XCTAssertNil(NearbyHub.tail(Data(invalid.utf8), host: "100.64.12.1"))
        }
    }

    func testPublicLabelsCannotBecomeTrustedInvites() throws {
        let id = "moki-abcdef123456abcdef123456"
        let lan = try XCTUnwrap(NearbyHub(name: id, host: "192.168.1.8", port: 32160, path: .lan))
        XCTAssertEqual(lan.label, "ABCDEF")
        XCTAssertEqual(lan.origin.absoluteString, "https://192.168.1.8:32160")
        XCTAssertTrue(lan.accepts(try Invite("g008 803n qk8n")))
        XCTAssertFalse(lan.accepts(try Invite("G008813NQK8N")))
        XCTAssertFalse(lan.accepts(try Invite("G008903NQK8N")))
        XCTAssertFalse(lan.accepts(try Invite("123456789", relay: "https://example.org")))
        XCTAssertThrowsError(try Invite(id))
        let bytes = Data("MOKI1 \(id) 32191".utf8)
        XCTAssertEqual(NearbyHub.tail(bytes, host: "100.64.2.18")?.path, .tailscale)
        XCTAssertNil(NearbyHub.tail(bytes, host: "192.168.1.8"))
        XCTAssertNil(NearbyHub.tail(bytes + Data([0]), host: "100.64.2.18"))
        XCTAssertNil(NearbyHub(name: id, host: "192.168.1.8", port: 80, path: .lan))
        for host in ["8.8.8.8", "example.org", "192.168.1.8/path", "100.64.2.18"] {
            XCTAssertNil(NearbyHub(name: id, host: host, port: 32160, path: .lan))
        }
        for bad in ["", "moki-", "moki-ABCDEF123456abcdef123456", id + " ", "G008B03NQK8N"] {
            XCTAssertNil(NearbyHub(name: bad, host: "192.168.1.8", port: 32160, path: .lan))
        }
    }
}

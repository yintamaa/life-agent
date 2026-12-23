import Foundation
import XCTest
@testable import LifeCore

final class RoutesTests: XCTestCase {
    private let pin = String(repeating: "a", count: 64)
    private let paths = Routes(lan: "https://192.168.1.11:32160", tailscale: "https://100.64.12.1:32167",
                               relay: "https://relay.example.org")

    func testQRAndNineDigits() throws {
        var doc = ["Code": "G008B03NQK8N", "Pin": pin, "LAN": paths.lan, "Tailscale": paths.tailscale, "Relay": paths.relay]
        func qr() throws -> String {
            "life-agent:pair:2:" + (try JSONEncoder().encode(doc)).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: "=", with: "")
        }
        let scanned = try Invite(qr(), qr: true)
        XCTAssertEqual(scanned.routes, paths)
        XCTAssertEqual(scanned.relayKey, pin)
        XCTAssertThrowsError(try Invite(qr()))
        doc["LAN"] = "https://192.168.1.12:32160"
        XCTAssertThrowsError(try Invite(qr(), qr: true))
        doc["LAN"] = paths.lan
        doc["Pin"] = "invalid"
        XCTAssertThrowsError(try Invite(qr(), qr: true))
        let typed = try Invite("123 456 789", relay: paths.relay + "/")
        XCTAssertEqual(typed.code, "123456789")
        XCTAssertEqual(typed.routes, Routes(relay: paths.relay))
        XCTAssertEqual(typed.relayKey, digest(Data("life-agent:phone:123456789".utf8)))
        XCTAssertNil(typed.pin)
        XCTAssertThrowsError(try Invite("123456789"))
    }

    func testRelayInvitationAndPinnedPolling() throws {
        var doc = ["Code": "123456789", "Pin": pin, "Node": String(repeating: "b", count: 64),
                   "Relay": paths.relay + "/"]
        func qr() throws -> String {
            Invite.relayPrefix + (try JSONEncoder().encode(doc)).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: "=", with: "")
        }
        let fresh = try Invite(qr())
        XCTAssertEqual(fresh, try Invite(qr(), qr: true))
        XCTAssertEqual(fresh.routes, Routes(relay: paths.relay))
        XCTAssertEqual(fresh.relayKey, pin)
        let typed = try Invite("123-456 789", relay: paths.relay)
        XCTAssertNotEqual(typed.relayKey, pin)
        XCTAssertEqual(fresh, Invite(verified: typed, pin: pin))
        XCTAssertThrowsError(try Invite(qr() + "="))
        for (key, value) in ["Code": "12345678", "Pin": "bad", "Node": "", "Relay": "https://x@relay.example.org"] {
            let old = doc[key]
            doc[key] = value
            XCTAssertThrowsError(try Invite(qr()))
            doc[key] = old
        }
    }

    func testTrustedOriginsAndLegacyMigration() throws {
        for bad in ["http://relay.example.org", "https://example.org:0", "https://example.org:65536",
                    "https://中继.example", "https://a_b.example", "https://-bad.example", "https://example..org",
                    "https://host/%2f", "https://[::1%25lo0]",
                    "https://example.org:", "https://a@host", "https://host/path", "https://host?x", "https://host#x"] {
            XCTAssertThrowsError(try Invite("123456789", relay: bad), bad)
        }
        for root in ["https://[::1]:443", "https://127.0.0.1:8443", "https://r-2.example.org"] {
            XCTAssertEqual(Routes.relayRoot(root)?.absoluteString, root)
        }
        XCTAssertFalse(Routes(lan: "https://example.org:32160").valid)
        XCTAssertFalse(Routes(lan: paths.tailscale).valid)
        XCTAssertFalse(Routes(tailscale: paths.lan).valid)
        let old = Hub(origin: try XCTUnwrap(URL(string: paths.lan)), pin: pin, name: "", token: pin)
        let decoded = try JSONDecoder().decode(Hub.self, from: JSONEncoder().encode(old))
        XCTAssertTrue(decoded.valid)
        XCTAssertEqual(decoded.initialRoutes, Routes(lan: paths.lan))
        let relay = Hub(origin: try XCTUnwrap(URL(string: paths.relay)), pin: pin, name: "", token: pin,
                        routes: Routes(relay: paths.relay))
        XCTAssertTrue(relay.sameAuthorization(as: old))
        let changed = String(repeating: "b", count: 64)
        XCTAssertFalse(Hub(origin: old.origin, pin: pin, name: "", token: changed).sameAuthorization(as: old))
        XCTAssertFalse(Hub(origin: old.origin, pin: changed, name: "", token: pin).sameAuthorization(as: old))
        let client = try HubClient(relay)
        XCTAssertThrowsError(try client.request("/api/device/info", method: "GET", headers: [:], body: nil))
        client.close()
    }

    func testTailscalePreferenceOnlyReordersVerifiedRoutes() {
        func report(_ tail: Reach, lan: Reach = .online) -> LinkReport {
            LinkReport(checks: [PathCheck(path: .lan, state: lan), PathCheck(path: .tailscale, state: tail),
                                PathCheck(path: .relay, state: .missing)], at: Date(), preferTailscale: true)
        }
        var both = report(.online)
        XCTAssertTrue(both.hasTailscale)
        XCTAssertEqual(both.active, .tailscale)
        XCTAssertTrue(both.guidance.contains("已通过 Tailscale"))
        both.preferTailscale = false
        XCTAssertEqual(both.active, .lan)
        XCTAssertTrue(report(.offline).guidance.contains("已改用局域网"))
        XCTAssertEqual(report(.identity).active, .lan)
        XCTAssertTrue(report(.identity).guidance.contains("身份不符"))
        XCTAssertNil(report(.identity, lan: .offline).active)
        XCTAssertNil(report(.online, lan: .revoked).active)
        XCTAssertNil(report(.online).authorizationLost().active)
        XCTAssertFalse(report(.missing).hasTailscale)
        XCTAssertTrue(report(.missing, lan: .offline).guidance.contains("还没有 Tailscale 地址"))
        XCTAssertTrue(report(.offline, lan: .offline).guidance.contains("同一 Tailscale 网络"))
    }

    func testPriorityOfflineAndRevocation() async {
        let report = await LinkReport.probe(paths) { path, _ in
            PathCheck(path: path, state: path == .lan ? .offline : .online)
        }
        XCTAssertEqual(report.active, .tailscale)
        XCTAssertEqual(report.checks.map(\.path), Link.allCases)
        let denied = await LinkReport.probe(paths) { path, _ in
            PathCheck(path: path, state: path == .relay ? .revoked : .online)
        }
        XCTAssertTrue(denied.revoked)
        XCTAssertNil(denied.active)
        XCTAssertTrue(denied.guidance.contains("重新配对"))
        XCTAssertTrue(report.guidance.contains("中继可用"))
        XCTAssertEqual(denied.checks.map(\.state), [.revoked, .revoked, .revoked])
        let single = await LinkReport.probe(Routes(relay: paths.relay)) { path, _ in PathCheck(path: path, state: .online) }
        XCTAssertEqual(single.active, .relay)
        XCTAssertTrue(single.guidance.contains("正在使用公网中继"))
        XCTAssertTrue(single.guidance.contains("启用直连"))
        XCTAssertEqual(single.checks.map(\.state), [.missing, .missing, .online])
        XCTAssertEqual(single.authorizationLost().checks.map(\.state), [.missing, .missing, .revoked])
    }
}

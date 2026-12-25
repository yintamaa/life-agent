import XCTest
@testable import LifeCore

final class InviteTests: XCTestCase {
    func testAndroidAndHubVectors() throws {
        let pin = String(repeating: "a", count: 64)
        XCTAssertEqual(Invite.digits(pin: pin, id: String(repeating: "b", count: 64), key: "example"), "45606514")
        for (code, host) in [("g008 b03n qk8n", "192.168.1.11:32160"), ("00001Z3NQK8N", "10.0.0.1:32191"),
                             ("H1ZZYC3NQK8N", "172.31.255.254:32172"), ("H230173NQK8N", "100.64.12.1:32167")] {
            let typed = try Invite(code)
            XCTAssertEqual(typed.origin.absoluteString, "https://" + host)
            XCTAssertNil(typed.pin)
            let scanned = try Invite("life-agent:pair:1:" + code + ":" + pin, qr: true)
            XCTAssertEqual(scanned.origin, typed.origin)
            XCTAssertEqual(scanned.pin, pin)
            XCTAssertTrue(Hub(origin: typed.origin, pin: pin, name: "", token: pin).valid)
        }
    }

    func testInvalidSourcesNeverBecomeNetworkRequests() {
        for s in ["", "ZZZZZ0000000", "ZZZZZ1000000", "ZZZZZZZZZZZZ", "000000ZZZZZZ", "A0000000000!", "https://example.org/", "K0001Z3NQK8N"] {
            XCTAssertThrowsError(try Invite(s))
        }
        for qr in ["00001Z3NQK8N", "life-agent:pair:1:00001Z3NQK8N:", "life-agent:pair:1:00001Z3NQK8N:" + String(repeating: "g", count: 64)] {
            XCTAssertThrowsError(try Invite(qr, qr: true))
        }
    }
}

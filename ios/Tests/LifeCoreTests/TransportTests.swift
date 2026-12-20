import Foundation
import XCTest
@testable import LifeCore

final class TransportTests: XCTestCase {
    let pin = String(repeating: "f", count: 64)
    func testUnpairedClientCannotSendCredentials() throws {
        let client = HubClient(try Invite("00001Z3NQK8N"))
        XCTAssertThrowsError(try client.request("/api/tasks", method: "GET", headers: [:], body: nil))
        let req = try client.request("/link/phone", method: "POST", headers: ["Authorization":"bad"], body: nil)
        XCTAssertNil(req.value(forHTTPHeaderField: "Authorization"))
    }

    func testBridgeAndOriginIsolation() throws {
        let hub = Hub(origin: try Invite("00001Z3NQK8N").origin, pin: pin, name: "", token: pin)
        let client = try HubClient(hub)
        for path in ["//example.org", "/api/../link/phone", "/api/%2e%2e/link/phone", "/api/a#b", "/api/\\bad", "http://bad", "/link/phone", "/pairing"] {
            XCTAssertThrowsError(try client.request(path, method: "GET", headers: [:], body: nil), path)
        }
        let b = try BridgeRequest.parse(#"{"id":1,"method":"POST","path":"/api/tasks","headers":{"authorization":"bad","origin":"bad","idempotency-key":"request"},"body":"AP8Q","binary":true}"#)
        let req = try client.request(b.path, method:b.method, headers:b.headers, body:b.payload())
        XCTAssertEqual(req.httpBody, Data([0,255,16]))
        XCTAssertEqual(req.value(forHTTPHeaderField:"Authorization"), "Bearer " + pin)
        XCTAssertEqual(req.value(forHTTPHeaderField:"Idempotency-Key"), "request")
        XCTAssertNil(req.value(forHTTPHeaderField:"Origin"))
        XCTAssertThrowsError(try BridgeRequest.parse(#"{"id":1,"method":"GET","path":"/api/tasks","headers":{},"body":"bad"}"#))
    }

    func testEvents() {
        var parser = ServerEvent()
        for line in ["retry: 5000", "id: 7-9", "event: changed", "data: {}"] { XCTAssertNil(parser.consume(line)) }
        let event = parser.consume("")
        XCTAssertEqual(event?.id, "7-9")
        XCTAssertEqual(event?.name, "changed")
        XCTAssertNil(parser.consume(""))
    }
}

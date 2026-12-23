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

    func testStreamingBoundariesAndReconnect() throws {
        for eol in ["\n", "\r\n", "\r"] {
            let lines = ["retry: 3000", "", ": ping", "", "id: 7-9", "event: hello", "data: {}", "",
                         "event: notify", "data: 中文", "data: 第二行", "", "id: 12", "event: changed",
                         "data: {}", "", "event: partial", "data: incomplete"]
            var decoder = EventStreamDecoder()
            let events = try lines.joined(separator: eol).utf8.compactMap { try decoder.consume($0) }
            XCTAssertEqual(events.map { $0.name }, ["hello", "notify", "changed"])
            XCTAssertEqual(events.map { $0.id }, ["7-9", "", "12"])
            XCTAssertEqual(events.map { $0.data }, ["{}", "中文\n第二行", "{}"])
        }
    }

    func testStreamOpensItsOwnPinnedConnection() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["MOBILE_TEST_PLATFORM"] == "ios",
                          "Requires the isolated Hub from scripts/mobile-test.sh")
        let origin = try XCTUnwrap(URL(string: "https://127.0.0.1:32160"))
        let probe = EndpointClient(origin: origin, pin: nil, token: nil)
        defer { probe.close() }
        let health = try await probe.send("/link/health", probe: true)
        XCTAssertEqual(health.status, 204)
        let expected = try XCTUnwrap(probe.pin)
        let other = (expected.hasPrefix("0") ? "1" : "0") + expected.dropFirst()

        // A fresh session cannot borrow the probe's HTTP connection. Only the
        // right server can reach the Hub's 401 response for this dummy device.
        for path in ["/api/events", "/api/device/stream"] {
            for key in [expected, other] {
                let client = EndpointClient(origin: origin, pin: key, token: "not-enrolled")
                defer { client.close() }
                do {
                    try await client.events(path, since: "1-2") { _ in XCTFail("Unexpected event") }
                    XCTFail("Unpaired stream opened")
                } catch let error as PhoneError {
                    XCTAssertEqual(error, key == expected ? .authorization : .identity, path)
                }
            }
        }
    }

    func testOversizedEventIsRejected() throws {
        var decoder = EventStreamDecoder()
        for _ in 0..<262144 { _ = try decoder.consume(97) }
        XCTAssertThrowsError(try decoder.consume(97))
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

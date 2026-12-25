import XCTest
@testable import LifeCore

final class HubBookTests: XCTestCase {
    private func hub(_ key: String, token: String) -> Hub {
        Hub(origin: URL(string: "https://10.0.0.1:32160")!, pin: String(repeating: key, count: 64),
            name: "Mac", token: String(repeating: token, count: 64))
    }

    func testLegacyPairSwitchAndReturn() throws {
        let a = hub("a", token: "c"), b = hub("b", token: "d")
        var book = try HubBook(data: JSONEncoder().encode(a), legacyRevision: 7)
        XCTAssertEqual(book.current, a)
        XCTAssertThrowsError(try book.select(b, fromSaved: true))
        try book.select(b, fromSaved: false)
        XCTAssertEqual(book.others, [a])
        XCTAssertEqual(book.draftGeneration, 8)
        book = try HubBook(data: JSONEncoder().encode(book), legacyRevision: 0)
        try book.select(a, fromSaved: true)
        XCTAssertEqual(book.current, a)
        XCTAssertEqual(book.draftGeneration, 7)
        XCTAssertEqual(book.others, [b])
        let replacement = hub("b", token: "e")
        XCTAssertThrowsError(try book.select(replacement, fromSaved: true))
        try book.select(replacement, fromSaved: false)
        XCTAssertEqual(book.draftGeneration, 9)
        book.forget(b)
        XCTAssertEqual(book.current, replacement)
        book.forget(replacement)
        XCTAssertNil(book.current)
        XCTAssertEqual(book.others, [a])
        try book.select(a, fromSaved: true)
        XCTAssertEqual(book.draftGeneration, 7)
        XCTAssertThrowsError(try book.select(b, fromSaved: true))
        XCTAssertThrowsError(try HubBook(data: Data("{}".utf8), legacyRevision: 0))
    }

    func testPairedSwitchAndRecovery() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard environment["MOBILE_TEST_PLATFORM"] == "ios", let directory = environment["MOKI_TEST_SWITCH_DIR"] else {
            throw XCTSkip("Requires two isolated Hubs from scripts/mobile-test.sh ios --swift-only")
        }
        func pair(_ code: String) async throws -> Hub {
            let enrollment = try Enrollment(invite: Invite(code), deviceName: "Swift test")
            _ = try await enrollment.begin()
            for _ in 0..<20 {
                try await Task.sleep(for: .milliseconds(150))
                if let hub = try await enrollment.poll() { return hub }
            }
            throw PhoneError.expired
        }
        let a = try await pair("ZZZZZ0000000"), b = try await pair("ZZZZZ1000000")
        XCTAssertNotEqual(a.pin, b.pin)
        XCTAssertEqual(b.name, "书房电脑")
        var book = try HubBook(data: JSONEncoder().encode(a), legacyRevision: 4)
        try book.select(b, fromSaved: false)
        let back = try await book.verifiedTarget(a)
        try book.select(back, fromSaved: true)
        XCTAssertEqual(book.draftGeneration, 4)

        let offline = URL(fileURLWithPath: directory).appendingPathComponent("offline")
        try Data().write(to: offline, options: .withoutOverwriting)
        do {
            _ = try await book.verifiedTarget(b)
            XCTFail("Cannot switch while target reports unavailable")
        } catch PhoneError.network {}
        XCTAssertEqual(book.current?.pin, a.pin)
        try FileManager.default.removeItem(at: offline)
        let retry = try await book.verifiedTarget(b)
        try book.select(retry, fromSaved: true)
        XCTAssertEqual(book.current?.pin, b.pin)
        XCTAssertEqual(book.draftGeneration, 5)
    }
}

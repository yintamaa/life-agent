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

    private func checkComputerChanges(on hub: Hub, marker: URL) async throws {
        struct Change: Decodable { let source: String }
        struct Computer: Decodable { let name: String; let online: Bool; let project_access: String? }
        let client = try HubClient(hub)
        let subscribed = expectation(description: "node change stream connected")
        let left = expectation(description: "selected computer offline")
        let returned = expectation(description: "original computer ready again")
        let stream = Task {
            var offline = false
            // An out-of-date cursor gives a first event after the subscription is live.
            try await client.events("/api/events", since: "-1") { event in
                guard event.name == "changed",
                      let change = try? JSONDecoder().decode(Change.self, from: Data(event.data.utf8)) else { return }
                if change.source.isEmpty { subscribed.fulfill(); return }
                guard change.source == "nodes", let reply = try? await client.send("/api/nodes"),
                      let list = try? JSONDecoder().decode([Computer].self, from: reply.data),
                      let node = list.first(where: { $0.name == "studio" }) else { return }
                if !node.online && !offline { offline = true; left.fulfill() }
                if offline && node.online && node.project_access == "ready" { returned.fulfill() }
            }
        }
        defer { stream.cancel(); client.close() }
        await fulfillment(of: [subscribed], timeout: 8)
        try Data().write(to: marker, options: .withoutOverwriting)
        await fulfillment(of: [left], timeout: 8)
        try FileManager.default.removeItem(at: marker)
        await fulfillment(of: [returned], timeout: 8)
    }

    private func checkProjectSelection(on hub: Hub) async throws {
        typealias Object = [String: Any]
        let client = try HubClient(hub)
        defer { client.close() }
        func post(_ path: String, _ payload: Object, status: Int = 200) async throws -> Object {
            let body = try JSONSerialization.data(withJSONObject: payload)
            let envelope: Object = ["id": 1, "path": "/api/" + path, "method": "POST",
                "headers": ["x-lifeagent-admin": "1", "content-type": "application/json"],
                "body": String(decoding: body, as: UTF8.self)]
            let message = try JSONSerialization.data(withJSONObject: envelope)
            let request = try BridgeRequest.parse(String(decoding: message, as: UTF8.self))
            let result = try await request.send(using: client)
            let reply = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(result.utf8)) as? Object)
            XCTAssertEqual(reply["status"] as? Int, status)
            guard status != 204 else { return [:] }
            let text = try XCTUnwrap(reply["body"] as? String)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? Object)
        }
        let nodes = try await client.send("/api/nodes")
        let list = try XCTUnwrap(JSONSerialization.jsonObject(with: nodes.data) as? [Object])
        let computer = try XCTUnwrap(list.first { $0["name"] as? String == "studio" })
        XCTAssertEqual(computer["project_access"] as? String, "ready")
        let roots = try await post("nodes/projects", ["node":"studio", "action":"browse"])
        let folders = try XCTUnwrap(roots["folders"] as? [Object])
        let root = try XCTUnwrap(folders.first { $0["name"] as? String == "Shared" }?["path"] as? String)
        let page = try await post("nodes/projects", ["node":"studio", "action":"browse", "path":root])
        let existing = try XCTUnwrap((page["folders"] as? [Object])?.first?["path"] as? String)
        _ = try await post("nodes/projects", ["node":"studio", "action":"create", "path":root, "name":"existing"], status:409)
        _ = try await post("nodes/projects", ["node":"studio", "action":"bind", "path":existing, "name":"existing"])
        let result = try await post("nodes/projects", ["node":"studio", "action":"create", "path":root, "name":"ios"])
        let info = try XCTUnwrap(result["info"] as? Object)
        let tools = try XCTUnwrap(info["tools"] as? [Object])
        let keys = try XCTUnwrap(tools.first { $0["name"] as? String == "t3" }?["keys"] as? [String:String])
        let key = try XCTUnwrap(keys["ios"])
        _ = try await post("nodes/tools", ["node":"studio", "action":"enable", "workspace":"ios", "runtime":"t3", "key":key])
        let task = try await post("tasks", ["node":"studio", "workspace":"ios", "runtime":"t3", "instruction":"hello",
            "workspace_target":["path":root + "/ios", "worktree":false] as Object], status:201)
        let id = try XCTUnwrap(task["id"] as? String)
        for turn in 1...2 {
            if turn == 2 { _ = try await post("tasks/" + id + "/input", ["text":"again"], status:204) }
            for _ in 0..<30 {
                let reply = try await client.send("/api/tasks/" + id)
                let row = try XCTUnwrap(JSONSerialization.jsonObject(with: reply.data) as? Object)
                if row["status"] as? String == "idle", row["result"] as? String == (turn == 1 ? "ok" : "continued") {
                    XCTAssertEqual(row["workspace"] as? String, "ios")
                    XCTAssertEqual(row["node"] as? String, "studio")
                    break
                }
                try await Task.sleep(for: .milliseconds(100))
            }
            let final = try await client.send("/api/tasks/" + id)
            let row = try XCTUnwrap(JSONSerialization.jsonObject(with: final.data) as? Object)
            XCTAssertEqual(row["status"] as? String, "idle")
            XCTAssertEqual(row["result"] as? String, turn == 1 ? "ok" : "continued")
        }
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
        let marker = URL(fileURLWithPath: directory).appendingPathComponent("offline.node")
        try await checkComputerChanges(on: XCTUnwrap(book.current), marker: marker)
        try await checkProjectSelection(on: XCTUnwrap(book.current))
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

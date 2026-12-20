import Foundation
import XCTest
@testable import LifeCore

final class ApprovalTests: XCTestCase {
    private func reply(_ status: Int, _ text: String) -> Reply {
        Reply(status: status, data: Data(text.utf8), headers: [:])
    }

    func testReceiptMustMatchDecisionAndRequest() throws {
        let allowed = reply(200, #"{"id":"first","status":"allowed"}"#)
        let denied = reply(200, #"{"id":"first","status":"denied"}"#)
        XCTAssertEqual(try approvalReceipt(allowed, id: "first", allow: true), "已批准本次操作")
        XCTAssertEqual(try approvalReceipt(denied, id: "first", allow: false), "已拒绝本次操作")
        XCTAssertThrowsError(try approvalReceipt(denied, id: "first", allow: true))
        XCTAssertThrowsError(try approvalReceipt(allowed, id: "second", allow: true))
        XCTAssertThrowsError(try approvalReceipt(reply(204, ""), id: "first", allow: false))
    }

    func testConcurrentDecisionIsNeverReportedAsLocalSuccess() throws {
        for state in ["allowed", "denied", "expired"] {
            let conflict = reply(409, #"{"approval":{"id":"first","status":"\#(state)"}}"#)
            XCTAssertTrue(try approvalReceipt(conflict, id: "first", allow: true).contains("本次决定未写入"))
            XCTAssertThrowsError(try approvalReceipt(conflict, id: "second", allow: true))
        }
        let incomplete = reply(409, #"{"approval":{"id":"first","status":"pending"}}"#)
        XCTAssertThrowsError(try approvalReceipt(incomplete, id: "first", allow: false))
    }

    func testMissingAndTruncatedInputCannotBeApproved() {
        func item(_ tool: String, _ input: String) -> PendingApproval {
            PendingApproval(id: "request", task_id: "task", task_title: nil, tool: tool, input: input,
                            reason: "", status: "pending", expires_at: "2030-01-01T00:00:00.123Z")
        }
        XCTAssertFalse(item("Bash", "git").reviewable)
        XCTAssertFalse(item("Bash", "git diff …").reviewable)
        XCTAssertFalse(item("Grep", #"{"pattern":"value","path":" "}"#).reviewable)
        XCTAssertFalse(item("WebSearch", #"{"query":" "}"#).reviewable)
        XCTAssertTrue(item("Bash", "git diff").reviewable)
        XCTAssertTrue(item("Grep", #"{"pattern":"value"}"#).reviewable)
        XCTAssertNotNil(item("Grep", "").expires)
    }
}

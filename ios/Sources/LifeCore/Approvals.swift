import Foundation

public struct PendingApproval: Identifiable, Decodable, Sendable {
    public let id: String
    public let task_id: String
    public let task_title: String?
    public let tool: String
    public let input: String
    public let reason: String
    public let status: String
    public let expires_at: String

    public var task: String {
        guard let title = task_title, !title.isEmpty else { return "任务 " + task_id }
        return title
    }

    public var expires: Date? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: expires_at) ?? ISO8601DateFormatter().date(from: expires_at)
    }

    // Only offer review of complete, recognizable inputs. This does not
    // authorize execution. A person must confirm each individual decision.
    public var reviewable: Bool {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text != id, text != task_id, !text.hasSuffix("…") else { return false }
        if tool == "Bash" {
            let words = text.split(maxSplits: 1, whereSeparator: { $0.isWhitespace })
            guard words.count == 2 else { return false }
            let heads = "git go cargo make gradle ./gradlew npm pnpm yarn npx tsc pytest jest vitest python python3 node sh bash /bin/bash zsh cd ls cat head tail wc rg grep find sed echo printf touch mkdir cp mv rm"
            if words[0] == "[" {
                return text.range(of: #"^\[\s+-[a-zA-Z]\s+\S.*?\s+\](?:$|\s*(?:&&|\|\||;)\s*\S)"#, options: .regularExpression) != nil
            }
            return heads.split(separator: " ").contains(words[0])
        }
        guard let args = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return false }
        func has(_ field: String) -> Bool {
            guard let value = args[field] as? String else { return false }
            return !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if tool == "WebSearch" { return has("query") }
        return ["Grep", "Glob"].contains(tool) && has("pattern") && (args["path"] == nil || has("path"))
    }
}

public extension HubClient {
    func pendingApprovals() async throws -> [PendingApproval] {
        let rows = try await send("/api/approvals?pending=1").decode([PendingApproval].self)
        return rows.filter { $0.status == "pending" }
    }

    func decide(_ item: PendingApproval, allow: Bool, commandChecked: Bool) async throws -> String {
        guard item.status == "pending", !item.id.isEmpty, item.id.range(of: #"^[a-zA-Z0-9_:-]+$"#, options: .regularExpression) != nil,
              let expires = item.expires, expires > Date(),
              !allow || (item.reviewable && (item.tool != "Bash" || commandChecked)) else { throw PhoneError.restricted }
        let body = try JSONEncoder().encode(["allow": allow])
        let reply = try await send("/api/approvals/" + item.id, method: "POST",
                                   headers: ["Content-Type": "application/json"], body: body)
        return try approvalReceipt(reply, id: item.id, allow: allow)
    }
}

func approvalReceipt(_ reply: Reply, id: String, allow: Bool) throws -> String {
    struct Record: Decodable { let id: String; let status: String }
    struct Conflict: Decodable { let approval: Record }
    let decoder = JSONDecoder()
    if reply.status == 409, let prior = try? decoder.decode(Conflict.self, from: reply.data).approval, prior.id == id,
       let label = ["allowed": "已批准", "denied": "已拒绝", "expired": "已过期"][prior.status] {
        return "其他设备已处理或请求已过期。工作台记录为" + label + "，本次决定未写入。"
    }
    guard reply.ok, let row = try? decoder.decode(Record.self, from: reply.data), row.id == id,
          row.status == (allow ? "allowed" : "denied") else { throw PhoneError.malformed }
    return allow ? "已批准本次操作" : "已拒绝本次操作"
}

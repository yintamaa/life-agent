import Foundation
import Security

public struct DeviceInfo: Decodable, Sendable {
    public let user: String
    public let manage: Bool?
    public let stream: Bool?
    public let ingest: Bool?
}

public extension HubClient {
    func verify() async throws -> DeviceInfo {
        let info = try await send("/api/device/info").decode(DeviceInfo.self)
        // Older Hubs used "android" for every paired phone.
        guard info.user == "ios" || info.user == "android" else { throw PhoneError.authorization }
        return info
    }
}

public actor Enrollment {
    private struct Request: Encodable {
        let Op: String
        let Code: String
        let ID: String
        let Key: String
        let Name: String
    }
    private struct Result: Decodable {
        let State: String
        let Key: String?
        let Name: String?
    }
    private let invite: Invite
    private let client: HubClient
    private let secret: String
    private let id: String
    private let deviceName: String
    private var key = ""
    private var name = ""
    private var cancelled = false

    public init(invite: Invite, deviceName: String) throws {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw PhoneError.storage }
        secret = bytes.map { String(format: "%02x", $0) }.joined()
        id = digest(Data(secret.utf8))
        self.invite = invite
        self.deviceName = String(deviceName.prefix(24))
        client = HubClient(invite)
    }

    private func exchange(_ op: String) async throws -> Result {
        let payload = Request(Op: op, Code: invite.code, ID: id, Key: key, Name: deviceName)
        let response = try await client.send("/link/phone", method: "POST", headers: ["Content-Type": "application/json"],
                                             body: JSONEncoder().encode(payload))
        switch response.status {
        case 403: throw PhoneError.expired
        case 429: throw PhoneError.rateLimit
        default: return try response.decode(Result.self)
        }
    }

    public func begin() async throws -> (digits: String, name: String) {
        guard !cancelled, key.isEmpty else { throw PhoneError.cancelled }
        let reply = try await exchange("pair")
        guard reply.State == "pending", let nonce = reply.Key, !nonce.isEmpty, let pin = await client.pin else { throw PhoneError.malformed }
        key = nonce
        name = String((reply.Name ?? "").prefix(80))
        if cancelled { await cancel(); throw PhoneError.cancelled }
        return (Invite.digits(pin: pin, id: id, key: key), name)
    }

    public func poll() async throws -> Hub? {
        guard !cancelled, !key.isEmpty, let pin = await client.pin else { throw PhoneError.cancelled }
        let reply = try await exchange("check")
        if reply.State == "pending" { return nil }
        guard reply.State == "approved", !cancelled else { throw PhoneError.cancelled }
        try Task.checkCancellation()
        let hub = Hub(origin: invite.origin, pin: pin, name: name, token: secret, routes: invite.routes)
        client.close()
        let verified = try HubClient(hub)
        defer { verified.close() }
        _ = try await verified.verify()
        guard !cancelled else { throw PhoneError.cancelled }
        return await verified.currentHub ?? hub
    }

    public func cancel() async {
        cancelled = true
        if !key.isEmpty {
            _ = try? await exchange("cancel")
            key = ""
        }
        client.close()
    }
}

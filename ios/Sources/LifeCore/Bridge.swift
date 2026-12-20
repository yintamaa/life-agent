import Foundation

// A WebView never receives the bearer credential. Limit the untrusted
// envelope to workbench methods and the same header allowlist as Android.
public struct BridgeRequest: Decodable {
    public let id: Int
    public let path: String
    public let method: String
    public let headers: [String: String]
    let body: String?
    let binary: Bool?

    public static func parse(_ message: String) throws -> Self {
        guard message.utf8.count <= 48 << 20,
              let request = try? JSONDecoder().decode(Self.self, from: Data(message.utf8)),
              request.id > 0, request.path.hasPrefix("/api/"),
              !request.path.contains("#"), !request.path.contains("\\"),
              ["GET", "POST", "PUT", "DELETE"].contains(request.method),
              request.method != "GET" || request.body == nil else { throw PhoneError.restricted }
        return request
    }

    public func payload() throws -> Data? {
        guard let body else { return nil }
        if binary == true {
            guard let data = Data(base64Encoded: body) else { throw PhoneError.malformed }
            return data
        }
        return Data(body.utf8)
    }

    public func send(using client: HubClient) async throws -> String {
        let reply = try await client.send(path, method: method, headers: headers, body: payload())
        let result: [String: Any] = ["id": id, "status": reply.status, "body": String(decoding: reply.data, as: UTF8.self)]
        return String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self)
    }
}

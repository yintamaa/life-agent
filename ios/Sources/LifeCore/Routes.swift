import Foundation

// A route is a transport to the same pinned Hub. The relay URL is only a
// WebSocket rendezvous and must never become a workbench HTTP origin.
public enum Link: String, CaseIterable, Sendable {
    case lan = "局域网", tailscale = "Tailscale", relay = "公网中继"
}

public struct Routes: Codable, Sendable, Equatable {
    let lan: String
    let tailscale: String
    let relay: String
    enum CodingKeys: String, CodingKey {
        case lan = "LAN", tailscale = "Tailscale", relay = "Relay"
    }

    init(lan: String = "", tailscale: String = "", relay: String = "") {
        self.lan = lan
        self.tailscale = tailscale
        self.relay = relay
    }

    init(origin: URL) {
        let value = origin.absoluteString
        switch Self.direct(value) {
        case .lan: self.init(lan: value)
        case .tailscale: self.init(tailscale: value)
        default: self.init()
        }
    }

    subscript(path: Link) -> String {
        switch path {
        case .lan: return lan
        case .tailscale: return tailscale
        case .relay: return relay
        }
    }

    static func direct(_ address: String) -> Link? {
        guard let origin = URL(string: address), let host = origin.host, let port = origin.port,
              (32160...32191).contains(port), address == "https://\(host):\(port)" else { return nil }
        #if DEBUG && (targetEnvironment(simulator) || os(macOS))
        if host == "127.0.0.1", port == 32160, ProcessInfo.processInfo.environment["LIFEAGENT_SIMULATOR_TEST"] == "1" {
            return .lan
        }
        #endif
        let octets = host.components(separatedBy: ".").compactMap(UInt8.init)
        guard octets.count == 4, octets.map(String.init).joined(separator: ".") == host else { return nil }
        if octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) ||
            (octets[0] == 172 && (16...31).contains(octets[1])) { return .lan }
        if octets[0] == 100 && (64...127).contains(octets[1]) { return .tailscale }
        return nil
    }

    static func relayRoot(_ value: String) -> URL? {
        guard value.utf8.count <= 512, value.utf8.allSatisfy({ $0 > 32 && $0 < 127 }),
              !value.contains("\\"), let parts = URLComponents(string: value),
              parts.scheme == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
              (1...65535).contains(parts.port ?? 443) else { return nil }
        let root = value.hasSuffix("/") ? String(value.dropLast()) : value
        guard !root.hasSuffix(":"), let url = URL(string: root) else { return nil }
        return url
    }

    var valid: Bool {
        self != Routes() && (lan.isEmpty || Self.direct(lan) == .lan) &&
            (tailscale.isEmpty || Self.direct(tailscale) == .tailscale) &&
            (relay.isEmpty || Self.relayRoot(relay) != nil)
    }
}

public enum Reach: String, Sendable {
    case missing = "未配置", checking = "检测中", online = "可用", offline = "不可达"
    case identity = "身份不符", revoked = "授权失效"
}

public struct PathCheck: Sendable {
    public let path: Link
    public let state: Reach
    public var milliseconds = 0
    var learned: Routes?
}

public struct LinkReport: Sendable {
    public let checks: [PathCheck]
    public let at: Date?
    public var revoked: Bool { checks.contains { $0.state == .revoked } }
    public var active: Link? {
        if revoked { return nil }
        return Link.allCases.first { kind in checks.contains { $0.path == kind && $0.state == .online } }
    }
    static func waiting(_ routes: Routes) -> Self {
        Self(checks: Link.allCases.map { PathCheck(path: $0, state: routes[$0].isEmpty ? .missing : .checking) }, at: nil)
    }

    // One device credential covers every transport, including streams that
    // were opened before the last route change.
    public func authorizationLost() -> Self {
        Self(checks: checks.map {
            $0.state == .missing ? $0 : PathCheck(path: $0.path, state: .revoked)
        }, at: Date())
    }

    static func probe(_ routes: Routes, check: @Sendable @escaping (Link, String) async -> PathCheck) async -> Self {
        await withTaskGroup(of: PathCheck.self) { group in
            for path in Link.allCases where !routes[path].isEmpty {
                group.addTask { await check(path, routes[path]) }
            }
            var results = [Link: PathCheck]()
            for await result in group { results[result.path] = result }
            let report = Self(checks: Link.allCases.map { results[$0] ?? PathCheck(path: $0, state: .missing) }, at: Date())
            return report.revoked ? report.authorizationLost() : report
        }
    }
}

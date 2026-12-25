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
        if host == "127.0.0.1", (32160...32161).contains(port), ProcessInfo.processInfo.environment["LIFEAGENT_SIMULATOR_TEST"] == "1" {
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

    public static func relayRoot(_ value: String) -> URL? {
        guard value.utf8.count <= 512, value.utf8.allSatisfy({ $0 > 32 && $0 < 127 }),
              !value.contains("\\"), !value.contains("%"), let parts = URLComponents(string: value),
              parts.scheme == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
              (1...65535).contains(parts.port ?? 443) else { return nil }
        if !host.contains(":") {
            let name = host.hasSuffix(".") ? String(host.dropLast()) : host
            guard name.count <= 253, name.components(separatedBy: ".").allSatisfy({ label in
                (1...63).contains(label.count) && !label.hasPrefix("-") && !label.hasSuffix("-") &&
                    label.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
            }) else { return nil }
        }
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
    public internal(set) var preferTailscale = false
    public var hasTailscale: Bool { checks.contains { $0.path == .tailscale && $0.state != .missing } }
    public var revoked: Bool { checks.contains { $0.state == .revoked } }
    public var active: Link? {
        if revoked { return nil }
        if preferTailscale && checks.contains(where: { $0.path == .tailscale && $0.state == .online }) {
            return .tailscale
        }
        return Link.allCases.first { kind in checks.contains { $0.path == kind && $0.state == .online } }
    }
    public var guidance: String {
        if revoked { return "授权已失效，请重新配对。" }
        if checks.contains(where: { $0.state == .identity }) {
            return "有线路的电脑身份不符，已停止使用该线路。请在原电脑核对后再配对。"
        }
        if checks.contains(where: { $0.state == .checking }) { return "正在检测手机到电脑的连接。" }
        guard let active else {
            if hasTailscale {
                return "请确认电脑工作台已开启，两端已连接同一 Tailscale 网络，再点「立即检测」。也可以回到同一 Wi-Fi 重试。"
            }
            if !checks.contains(where: { $0.path == .lan && $0.state != .missing }) {
                return "请在电脑「设备配对」检查已启用的线路。恢复后点「立即检测」，或用新邀请重新配对。"
            }
            return "还没有 Tailscale 地址。请在电脑「设备配对」启用两种直连，回到同一 Wi-Fi 后点「立即检测」，或用新邀请重新配对。"
        }
        if preferTailscale && active == .tailscale {
            return "已通过 Tailscale 连到工作台。关闭优先选项可恢复局域网优先。"
        }
        if preferTailscale && hasTailscale {
            return "Tailscale 暂时连不上，已改用\(active.rawValue)。请检查两端的 Tailscale 后点「立即检测」。"
        }
        if active == .relay {
            if !checks.contains(where: { $0.path != .relay && $0.state != .missing }) {
                return "正在使用公网中继。要在家里优先直连，请在电脑「设备配对」启用直连，再点「立即检测」。"
            }
            return "正在使用公网中继。直连恢复后会优先尝试直连。"
        }
        if checks.contains(where: { $0.path == .relay && $0.state == .online }) {
            return "公网中继可用。直连中断时会自动尝试中继。"
        }
        if active == .tailscale { return "跨网使用时请保持两端的 Tailscale 在线。" }
        if checks.contains(where: { $0.path == .tailscale && $0.state == .online }) {
            return "局域网优先，Tailscale 已就绪。可切到手机流量后点「立即检测」。"
        }
        if checks.contains(where: { $0.path == .tailscale && $0.state == .offline }) {
            return "Tailscale 暂时连不上。确认两端已连接同一 Tailscale 网络，电脑允许接入后点「立即检测」。"
        }
        return "若要用 Tailscale，请在电脑「设备配对」启用两种直连。先在当前 Wi-Fi 点「立即检测」，再切到手机流量复查。"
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

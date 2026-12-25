import CryptoKit
import Foundation
import Security

public enum PhoneError: LocalizedError, Equatable {
    case invalidCode, identity, expired, rateLimit, cancelled, authorization, network, storage, malformed, restricted

    public var errorDescription: String? {
        switch self {
        case .invalidCode: return "请核对 12 位配对码、9 位匹配码或完整跨网邀请。"
        case .identity: return "无法核实工作台身份。请在自己的电脑上重新生成配对码。"
        case .expired: return "配对码错误或已过期，请在电脑重新生成。"
        case .rateLimit: return "尝试过于频繁，请稍后重试。"
        case .cancelled: return "配对已取消或等待超时，请重新发起。"
        case .authorization: return "这台手机的授权已失效。请在电脑工作台右上角打开「设备配对」，重新生成配对码或跨网邀请。"
        case .network: return "连不上电脑。请在电脑「设备配对」检查连接状态，保持工作台开启后重试。"
        case .storage: return "无法安全保存配对，请解锁手机后重试。"
        case .malformed: return "工作台返回了无法识别的响应，请检查电脑端版本。"
        case .restricted: return "已阻止工作台之外的请求。"
        }
    }
}

func digest(_ bytes: Data) -> String {
    SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
}

func isHexKey(_ value: String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

// Wire format defined by pkg/pairing. A typed code locates a listener.
// Scanned and pasted invitations carry the expected public-key digest.
public struct Invite: Equatable, Sendable {
    public let code: String
    public let origin: URL
    public let pin: String?
    private let advertised: Routes?
    public var routes: Routes { advertised ?? Routes(origin: origin) }
    var relayKey: String {
        if let pin { return pin }
        return code.count == 9 ? digest(Data(("life-agent:phone:" + code).utf8)) : ""
    }
    public static let relayPrefix = "life-agent:pair:3:"

    // Only a pinned, directed announcement can select this operation.
    // Pasted input, QR codes and LAN records never select it.
    public var personal: Bool { NearbyHub.validName(code) && pin != nil && Routes.direct(origin.absoluteString) == .tailscale }
    // This selects the prompt only. It never replaces check or verification.
    public enum Confirmation: Sendable { case digits, computer, verifying }
    public func confirmation(automatic: Bool?) -> Confirmation {
        guard personal else { return .digits }
        return automatic == true ? .verifying : .computer
    }
    public init?(personal row: NearbyHub) {
        guard row.personal, let pin = row.pin, isHexKey(pin) else { return nil }
        code = row.name
        origin = row.origin
        advertised = nil
        self.pin = pin
    }

    public static func matchCode(_ text: String) -> String? {
        let digits = text.trimmingCharacters(in: .whitespacesAndNewlines).filter { $0 != " " && $0 != "-" }
        return digits.utf8.count == 9 && digits.utf8.allSatisfy { (48...57).contains($0) } ? digits : nil
    }

    // A typed code is consumed at approval. Poll and cancel using the
    // identity verified by the first TLS exchange, even after reconnect.
    init(verified invite: Invite, pin: String) {
        code = invite.code
        origin = invite.origin
        advertised = invite.advertised
        self.pin = pin
    }
    private static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ".utf8)
    private static let networks: [(UInt64, UInt64)] = [
        (0x0a000000, 1 << 24), (0xc0a80000, 1 << 16), (0xac100000, 1 << 20), (0x64400000, 1 << 22)
    ]

    public init(_ text: String, qr: Bool = false, relay: String = "") throws {
        var raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.utf8.count <= 2048, raw.utf8.allSatisfy({ $0 < 128 }) else { throw PhoneError.invalidCode }
        let prefix = "life-agent:pair:2:"
        func decode(_ prefix: String) throws -> Data {
            var encoded = String(raw.dropFirst(prefix.count))
            guard encoded.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) ||
                (97...122).contains($0) || $0 == 45 || $0 == 95 }) else { throw PhoneError.invalidCode }
            encoded = encoded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            encoded += String(repeating: "=", count: (4 - encoded.count % 4) % 4)
            guard let bytes = Data(base64Encoded: encoded) else { throw PhoneError.invalidCode }
            return bytes
        }
        if raw.hasPrefix(Self.relayPrefix) {
            struct Envelope: Decodable { let Code, Pin, Node, Relay: String }
            let bytes = try decode(Self.relayPrefix)
            guard let item = try? JSONDecoder().decode(Envelope.self, from: bytes),
                  Self.matchCode(item.Code) == item.Code, isHexKey(item.Pin), isHexKey(item.Node),
                  let address = Routes.relayRoot(item.Relay) else { throw PhoneError.invalidCode }
            code = item.Code
            origin = address
            pin = item.Pin
            advertised = Routes(relay: address.absoluteString)
            return
        }
        if qr && raw.hasPrefix(prefix) {
            struct Header: Decodable { let Code, Pin: String }
            let bytes = try decode(prefix)
            guard let header = try? JSONDecoder().decode(Header.self, from: bytes), isHexKey(header.Pin),
                  let routes = try? JSONDecoder().decode(Routes.self, from: bytes), routes.valid,
                  header.Code.utf8.count <= 24, let typed = try? Invite(header.Code), typed.code.count == 12,
                  [routes.lan, routes.tailscale].contains(typed.origin.absoluteString) else { throw PhoneError.invalidCode }
            code = typed.code
            origin = typed.origin
            pin = header.Pin
            advertised = routes
            return
        }
        if !qr, let digits = Self.matchCode(raw) {
            guard let address = Routes.relayRoot(relay.trimmingCharacters(in: .whitespacesAndNewlines)) else {
                throw PhoneError.invalidCode
            }
            code = digits
            origin = address
            pin = nil
            advertised = Routes(relay: address.absoluteString)
            return
        }
        advertised = nil
        if qr {
            let pieces = raw.components(separatedBy: ":")
            guard pieces.count == 5, pieces.prefix(3).elementsEqual(["life-agent", "pair", "1"]),
                  isHexKey(pieces[4]) else { throw PhoneError.invalidCode }
            pin = pieces[4]
            raw = pieces[3]
        } else { pin = nil }
        code = raw.uppercased().filter { $0 != "-" && $0 != " " }
            .replacingOccurrences(of: "O", with: "0").replacingOccurrences(of: "I", with: "1")
            .replacingOccurrences(of: "L", with: "1")
        guard code.utf8.count == 12 else { throw PhoneError.invalidCode }
        var value: UInt64 = 0
        for byte in code.utf8 {
            guard let index = Self.alphabet.firstIndex(of: byte) else { throw PhoneError.invalidCode }
            value = value << 5 | UInt64(index)
        }
        guard value & 0x3fffffff < 1_000_000_000 else { throw PhoneError.invalidCode }
        let port = 32160 + Int((value >> 30) & 31)
        #if DEBUG && (targetEnvironment(simulator) || os(macOS))
        // Two reserved codes, outside every real invitation network,
        // exercise switching between independent loopback test Hubs.
        if ["ZZZZZ0000000", "ZZZZZ1000000"].contains(code),
           ProcessInfo.processInfo.environment["LIFEAGENT_SIMULATOR_TEST"] == "1" {
            origin = URL(string: "https://127.0.0.1:\(port)")!
            return
        }
        #endif
        var offset = value >> 35
        for (base, size) in Self.networks {
            if offset < size {
                let ip = [24, 16, 8, 0].map { String(((base + offset) >> $0) & 255) }.joined(separator: ".")
                guard let url = URL(string: "https://\(ip):\(port)") else { throw PhoneError.invalidCode }
                origin = url
                return
            }
            offset -= size
        }
        throw PhoneError.invalidCode
    }

    public static func digits(pin: String, id: String, key: String) -> String {
        let hash = digest(Data("life-agent-phone-v1\n\(pin)\n\(id)\n\(key)".utf8))
        let value = UInt32(hash.prefix(8), radix: 16)!
        return String(format: "%08u", value % 100_000_000)
    }
}

public struct Hub: Codable, Sendable, Equatable {
    public let origin: URL
    public let pin: String
    public let name: String
    let token: String

    public var routes: Routes?
    var initialRoutes: Routes { routes ?? Routes(origin: origin) }
    public var valid: Bool {
        isHexKey(token) && isHexKey(pin) && initialRoutes.valid &&
            [initialRoutes.lan, initialRoutes.tailscale, initialRoutes.relay].contains(origin.absoluteString)
    }
    public func sameAuthorization(as other: Hub) -> Bool { pin == other.pin && token == other.token }
}

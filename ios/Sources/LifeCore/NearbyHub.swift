import Foundation
import Darwin
import Combine

/// A transient hint. It never represents a trusted or saved workspace.
public struct NearbyHub: Identifiable, Sendable, Equatable {
    let name: String
    public let origin: URL
    public let path: Link
    public let display: String
    let pin: String?
    public var title: String { display.isEmpty ? "电脑 " + String(origin.absoluteString.dropFirst(8)) : display }
    public var noteKey: String { pin ?? name }
    public var personal: Bool { path == .tailscale && pin != nil }
    public static func clean(_ text: String) -> String {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.unicodeScalars.count <= 48, value.unicodeScalars.allSatisfy({
            switch $0.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator, .surrogate, .privateUse, .unassigned: return false
            default: return $0.value != 0xfffd
            }
        }) else { return "" }
        return value
    }
    public var label: String { String(name.dropFirst(5).prefix(6)).uppercased() }
    public var id: String { name + "@" + origin.absoluteString }
    static let service = "_moki-hub._tcp."
    static let port: UInt16 = 32159

    static func validName(_ name: String) -> Bool {
        name.hasPrefix("moki-") && name.utf8.count == 29 &&
            name.utf8.dropFirst(5).allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    init?(name: String, host: String, port: Int, path: Link, display: String = "", pin: String? = nil) {
        let address = "https://\(host):\(port)"
        guard Self.validName(name), path != .relay, Routes.direct(address) == path,
              let origin = URL(string: address) else { return nil }
        if let pin, path != .tailscale || !isHexKey(pin) { return nil }
        self.display = Self.clean(display)
        self.pin = pin
        self.name = name
        self.origin = origin
        self.path = path
    }

    public func accepts(_ invite: Invite) -> Bool {
        invite.code.count == 12 && invite.origin == origin
    }

    static func tail(_ bytes: Data, host: String) -> NearbyHub? {
        guard bytes.count <= 300, let str = String(data: bytes, encoding: .utf8) else { return nil }
        let fields = str.split(separator: " ", maxSplits: 4, omittingEmptySubsequences: false)
        let personal = fields.count == 5 && fields[0] == "MOKI2"
        guard personal || (fields.count == 3 && fields[0] == "MOKI1"),
              fields[2].utf8.count == 5, let port = Int(fields[2]) else { return nil }
        let display = personal ? String(fields[4]) : ""
        if personal && (display.isEmpty || clean(display) != display) { return nil }
        return NearbyHub(name: String(fields[1]), host: host, port: port, path: .tailscale,
                         display: display, pin: personal ? String(fields[3]) : nil)
    }
}

private func ipString(_ addr: in_addr) -> String {
    var ip = addr
    var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
    guard inet_ntop(AF_INET, &ip, &buf, socklen_t(buf.count)) != nil else { return "" }
    return String(cString: buf)
}

/// Bonjour events, socket delivery and view updates are confined to the main
/// queue. Stop on background, manual entry, camera handoff and enrollment.
public final class HubDiscovery: NSObject, ObservableObject, NetServiceBrowserDelegate, NetServiceDelegate {
    @Published public private(set) var rows: [NearbyHub] = []
    @Published public private(set) var hint = ""
    private var browser: NetServiceBrowser?
    private var services: [String: NetService] = [:]
    private var listener: DispatchSourceRead?
    private var lastSeen: [String: TimeInterval] = [:]
    private var timer: Timer?
    private var started: TimeInterval = 0

    public func start() {
        stop()
        started = ProcessInfo.processInfo.systemUptime
        hint = "正在查找可加入的 Hub…"
        let active = NetServiceBrowser()
        browser = active
        active.delegate = self
        active.searchForServices(ofType: NearbyHub.service, inDomain: "local.")
        // Let a previous read source finish closing its socket on refresh.
        DispatchQueue.main.async { [weak self, weak active] in
            guard let self, let active, self.browser === active else { return }
            self.listenForTail()
        }
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.expire() }
    }

    public func stop() {
        timer?.invalidate()
        timer = nil
        listener?.cancel()
        listener = nil
        browser?.delegate = nil
        browser?.stop()
        browser = nil
        for item in services.values { item.delegate = nil; item.stop() }
        services.removeAll()
        rows.removeAll()
        lastSeen.removeAll()
    }

    deinit { stop() }

    private func expire() {
        let now = ProcessInfo.processInfo.systemUptime
        if now - started >= 5 && hint.hasPrefix("正在") {
            hint = "暂未发现可加入的 Hub"
        }
        for (id, at) in lastSeen where now - at >= 10 {
            lastSeen[id] = nil
            rows.removeAll { $0.id == id }
        }
    }

    private func add(_ item: NearbyHub) {
        let now = ProcessInfo.processInfo.systemUptime
        if let index = rows.firstIndex(where: { $0.id == item.id }) {
            // MOKI1 neither erases a current pin nor renews its expiry.
            if rows[index].personal && !item.personal && now - (lastSeen[item.id] ?? 0) < 10 { return }
            if rows[index] != item { rows[index] = item }
        } else {
            guard rows.count < 32 else { return }
            rows.append(item)
            rows.sort { $0.id < $1.id }
        }
        if item.path == .tailscale { lastSeen[item.id] = now }
    }

    public func netServiceBrowser(_ sender: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        guard browser === sender, NearbyHub.validName(service.name), services.count < 32,
              services[service.name] == nil else { return }
        services[service.name] = service
        service.delegate = self
        service.resolve(withTimeout: 5)
    }

    public func netServiceBrowser(_ sender: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        guard browser === sender else { return }
        let item = services.removeValue(forKey: service.name)
        item?.delegate = nil
        item?.stop()
        rows.removeAll { $0.path == .lan && $0.name == service.name }
    }

    public func netServiceBrowser(_ sender: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
        guard browser === sender else { return }
        hint = "无法查找局域网设备。请在系统设置允许小刺访问本地网络后刷新，或直接输码。"
    }

    public func netServiceDidResolveAddress(_ sender: NetService) {
        guard services[sender.name] === sender else { return }
        let display = sender.txtRecordData().flatMap { NetService.dictionary(fromTXTRecord: $0)["name"] }
            .flatMap { String(data: $0, encoding: .utf8) } ?? ""
        for data in sender.addresses ?? [] where data.count >= MemoryLayout<sockaddr_in>.size {
            let addr = data.withUnsafeBytes { $0.loadUnaligned(as: sockaddr_in.self) }
            guard addr.sin_family == AF_INET else { continue }
            if let item = NearbyHub(name: sender.name, host: ipString(addr.sin_addr), port: sender.port, path: .lan, display: display) {
                add(item)
                return
            }
        }
    }

    // Receive only on a tunnel's shared IPv4 address. Never use a wildcard
    // listener, enumerate remote addresses or reply to an announcement.
    private func listenForTail() {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0 else { return }
        defer { freeifaddrs(head) }
        var p = head
        while let value = p?.pointee {
            p = value.ifa_next
            guard String(cString: value.ifa_name).hasPrefix("utun"),
                  let raw = value.ifa_addr, raw.pointee.sa_family == AF_INET else { continue }
            var addr = raw.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee }
            guard Routes.direct("https://\(ipString(addr.sin_addr)):32160") == .tailscale else { continue }
            addr.sin_port = NearbyHub.port.bigEndian
            let fd = socket(AF_INET, SOCK_DGRAM, 0)
            guard fd >= 0 else { return }
            let bound = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bound == 0 else { close(fd); continue }
            let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
            source.setCancelHandler { close(fd) }
            source.setEventHandler { [weak self] in
                var peer = sockaddr_in()
                var size = socklen_t(MemoryLayout<sockaddr_in>.size)
                var data = [UInt8](repeating: 0, count: 301)
                let length = withUnsafeMutablePointer(to: &peer) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        recvfrom(fd, &data, 301, MSG_DONTWAIT, $0, &size)
                    }
                }
                guard length > 0, length <= 300, let item = NearbyHub.tail(Data(data.prefix(length)), host: ipString(peer.sin_addr)) else { return }
                self?.add(item)
            }
            listener = source
            source.resume()
            return
        }
    }
}

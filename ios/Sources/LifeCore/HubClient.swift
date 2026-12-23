import Foundation

// Share a single round of asynchronous checks across all WebView resources,
// events and native actions. Only a read-only probe is raced across routes.
private actor Router {
    private let hub: Hub?
    private let invite: Invite?
    private var routes: Routes
    private var endpoints = [Link: EndpointClient]()
    private var report: LinkReport
    private var checking: Task<LinkReport, Never>?
    private var closed = false
    private var stale = true

    init(hub: Hub?, invite: Invite?, routes: Routes, direct: EndpointClient?) {
        self.hub = hub
        self.invite = invite
        self.routes = routes
        report = .waiting(routes)
        if let direct, let origin = hub?.origin ?? invite?.origin,
           let kind = Routes.direct(origin.absoluteString), routes[kind] == origin.absoluteString {
            endpoints[kind] = direct
        }
    }

    var active: Link? { report.active }
    var pin: String? { if let path = report.active { return endpoints[path]?.pin }; return nil }
    var currentHub: Hub? {
        guard let hub, let first = [routes.lan, routes.tailscale, routes.relay].first(where: { !$0.isEmpty }),
              let origin = URL(string: first) else { return nil }
        return Hub(origin: origin, pin: hub.pin, name: hub.name, token: hub.token, routes: routes)
    }

    private func endpoint(_ kind: Link) async throws -> EndpointClient {
        guard !closed, !routes[kind].isEmpty else { throw PhoneError.network }
        if let cached = endpoints[kind] { return cached }
        let pin = hub?.pin ?? invite?.pin
        let value: EndpointClient
        if kind == .relay {
            let bridge = try RelayBridge(address: routes.relay, route: hub?.pin ?? invite?.relayKey ?? "")
            let origin = try await bridge.start()
            value = EndpointClient(origin: origin, pin: pin, token: hub?.token, bridge: bridge)
        } else {
            guard let origin = URL(string: routes[kind]), Routes.direct(routes[kind]) == kind else { throw PhoneError.identity }
            value = EndpointClient(origin: origin, pin: pin, token: hub?.token)
        }
        guard !closed else { value.close(); throw PhoneError.cancelled }
        endpoints[kind] = value
        return value
    }

    private func probe(_ kind: Link) async -> PathCheck {
        let start = ProcessInfo.processInfo.systemUptime
        func online(_ learned: Routes? = nil) -> PathCheck {
            let ms = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
            return PathCheck(path: kind, state: .online, milliseconds: max(1, ms), learned: learned)
        }
        do {
            let client = try await endpoint(kind)
            if hub == nil {
                if try await client.send("/link/health", probe: true).status == 204 { return online() }
            } else {
                let result = try await client.send("/link/routes", probe: true)
                if let learned = try? result.decode(Routes.self), learned.valid { return online(learned) }
                if result.ok || result.status == 404 {
                    // The authenticated device endpoint is also available on v1 Hubs.
                    let info = try await client.send("/api/device/info", probe: true).decode(DeviceInfo.self)
                    if info.user == "ios" || info.user == "android" { return online() }
                }
            }
        } catch PhoneError.authorization { return PathCheck(path: kind, state: .revoked) }
        catch PhoneError.identity { return PathCheck(path: kind, state: .identity) }
        catch { }
        return PathCheck(path: kind, state: .offline)
    }

    // Scope the choice to this paired client, never to a new invitation.
    func preferTailscale(_ enabled: Bool) -> LinkReport {
        if hub != nil && !closed && !report.revoked { report.preferTailscale = enabled }
        return report
    }

    private func cycle() async -> LinkReport {
        var next = await LinkReport.probe(routes) { kind, _ in await self.probe(kind) }
        next.preferTailscale = report.preferTailscale
        if !closed, !next.revoked, let learned = next.checks.first(where: { $0.path == next.active })?.learned,
           learned != routes {
            for kind in Link.allCases where routes[kind] != learned[kind] {
                // Let outstanding requests release the old client themselves.
                endpoints.removeValue(forKey: kind)
            }
            routes = learned
            next = await LinkReport.probe(routes) { kind, _ in await self.probe(kind) }
        }
        if !closed && !report.revoked {
            // The preference may have changed while learning new routes.
            next.preferTailscale = report.preferTailscale
            report = next
            stale = false
        }
        checking = nil
        return report
    }

    func refresh(force: Bool) async -> LinkReport {
        if closed || report.revoked { return report }
        if !force && !stale, let at = report.at, Date().timeIntervalSince(at) < (report.active == nil ? 1.5 : 25) {
            return report
        }
        if let checking { return await checking.value }
        let task = Task { await self.cycle() }
        checking = task
        return await task.value
    }

    func selected() async throws -> EndpointClient {
        guard !closed else { throw PhoneError.cancelled }
        if invite != nil {
            // Typed codes have one bootstrap address. Never fan out or replay
            // a pairing POST. All checks and cancellation use that same key.
            if let path = report.active { return try await endpoint(path) }
            let only = Link.allCases.filter { !routes[$0].isEmpty }
            if only.count == 1, let path = only.first {
                let selected = try await endpoint(path)
                report = LinkReport(checks: [PathCheck(path: path, state: .online)], at: Date())
                return selected
            }
        }
        let status = await refresh(force: false)
        try Task.checkCancellation()
        if status.revoked { throw PhoneError.authorization }
        guard let selected = status.active else {
            if status.checks.contains(where: { $0.state == .identity }) { throw PhoneError.identity }
            throw PhoneError.network
        }
        return try await endpoint(selected)
    }

    func failed(_ endpoint: EndpointClient, _ error: Error) {
        guard !closed else { return }
        if error as? PhoneError == .authorization {
            report = report.authorizationLost()
        }
        guard let path = report.active, endpoints[path] === endpoint else { return }
        stale = true
    }

    func close() {
        closed = true
        checking?.cancel()
        for value in endpoints.values { value.close() }
        endpoints.removeAll()
    }
}

public final class HubClient: Sendable {
    private let router: Router
    private let direct: EndpointClient?
    public let initialReport: LinkReport
    var active: Link? { get async { await router.active } }
    var pin: String? { get async { await router.pin } }
    public var currentHub: Hub? { get async { await router.currentHub } }

    public convenience init(_ hub: Hub) throws {
        guard hub.valid else { throw PhoneError.identity }
        self.init(origin: hub.origin, routes: hub.initialRoutes, hub: hub, invite: nil)
    }

    convenience init(_ invite: Invite) {
        self.init(origin: invite.origin, routes: invite.routes, hub: nil, invite: invite)
    }

    private init(origin: URL, routes: Routes, hub: Hub?, invite: Invite?) {
        if let kind = Routes.direct(origin.absoluteString), routes[kind] == origin.absoluteString {
            direct = EndpointClient(origin: origin, pin: hub?.pin ?? invite?.pin, token: hub?.token)
        } else {
            direct = nil
        }
        initialReport = .waiting(routes)
        router = Router(hub: hub, invite: invite, routes: routes, direct: direct)
    }

    func request(_ path: String, method: String, headers: [String: String], body: Data?) throws -> URLRequest {
        guard let direct else { throw PhoneError.restricted }
        return try direct.request(path, method: method, headers: headers, body: body)
    }

    public func close() { Task { [router] in await router.close() } }
    public func refresh(force: Bool = true) async -> LinkReport { await router.refresh(force: force) }
    public func preferTailscale(_ enabled: Bool) async -> LinkReport { await router.preferTailscale(enabled) }

    public func send(_ path: String, method: String = "GET", headers: [String: String] = [:],
                     body: Data? = nil) async throws -> Reply {
        let client = try await router.selected()
        do { return try await client.send(path, method: method, headers: headers, body: body) }
        catch { if !Task.isCancelled { await router.failed(client, error) }; throw error }
    }

    public func events(_ path: String, since: String, receive: (ServerEvent) async -> Void) async throws {
        let client = try await router.selected()
        do { try await client.events(path, since: since, receive: receive) }
        catch { if !Task.isCancelled { await router.failed(client, error) }; throw error }
    }
}

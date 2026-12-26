import LifeCore
import Network
import SwiftUI
import WebKit

// An isolated scheme per pinned Hub keeps navigation, origin storage and
// requests separate. WKWebView never sees the Keychain credential or a
// server-trust exception, including on subresource loads and redirects.
@MainActor
final class WorkbenchSession: NSObject, ObservableObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    static let scheme = "lifehub"
    private static let bridgeScript = """
    (() => {
      const port = {
        ios: true, onmessage: null,
        postMessage(message) {
          const {id} = JSON.parse(message);
          window.webkit.messageHandlers.lifeAgent.postMessage(message)
            .then(data => port.onmessage?.({data}))
            .catch(() => port.onmessage?.({data: JSON.stringify({id, error: '工作台连接中断，请核对操作结果。'})}));
        }
      };
      Object.defineProperty(window, 'LifeAgentPair', {value: port});
    })();
    """
    private let host: String
    let client: HubClient
    private weak var web: WKWebView?
    private var loads: [ObjectIdentifier: Task<Void, Never>] = [:]
    private var requests: [UUID: Task<Void, Never>] = [:]
    private var heartbeat: Task<Void, Never>?
    private var monitor: NWPathMonitor?
    private var savedHub: Hub
    @Published var paths: LinkReport
    @Published var checking = false
    private var changes: Task<Void, Never>?
    private var notifications: Task<Void, Never>?
    private var version = ""
    private var lastNotice = ""
    private var active = true
    @Published var error: PhoneError?
    // While a failed document is being replaced, leave its native
    // recovery controls where the user last saw them.
    @Published private(set) var retryIssue: PhoneError?
    @Published var openWorkspaces = false
    @Published var openSettings = false
    @Published var openApprovals = false
    @Published var confirmReload = false
    @Published var menuReady = false
    @Published var appearance: ColorScheme?
    @Published var loading = true
    @Published var manage = false
    @Published var stream = false
    @Published var receiver: Bool?
    @Published var banner: String?
    @Published var reconnecting = false
    @Published var workspaceOffline = false
    @Published var testTarget: String?

    private let revision: Int

    init(hub: Hub, revision: Int, client: HubClient) {
        self.revision = revision
        self.client = client
        paths = client.initialReport
        savedHub = hub
        host = "hub-" + String(hub.pin.prefix(48))
    }

    func createView() -> WKWebView {
        let config = WKWebViewConfiguration()
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.2"
        config.applicationNameForUserAgent = "LifeAgentIOS/\(version) LifeAgentSettings/1 LifeAgentMenu/1 LifeAgentSwitch/1 LifeAgentRecovery/1 LifeAgentDraft/\(revision)"
        config.setURLSchemeHandler(self, forURLScheme: Self.scheme)
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "lifeAgent")
        config.userContentController.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: config)
        web = view
        view.navigationDelegate = self
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.allowsBackForwardNavigationGestures = true
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .interactive
        load()
        return view
    }

    func load() {
        guard let web, let url = URL(string: "\(Self.scheme)://\(host)/") else { return }
        loading = true
        menuReady = false
        workspaceOffline = false
        retryIssue = error
        error = nil
        if sameOrigin(web.url) { web.reload() }
        else { web.load(URLRequest(url: url)) }
        start()
    }

    private func sameOrigin(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == Self.scheme && url.host == host && url.port == nil && url.user == nil && url.password == nil
    }

    func pause() {
        active = false
        heartbeat?.cancel()
        heartbeat = nil
        monitor?.cancel()
        monitor = nil
        stopStreams()
    }

    private func stopStreams() {
        changes?.cancel()
        changes = nil
        notifications?.cancel()
        notifications = nil
        testTarget = nil
    }

    func close() {
        pause()
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "lifeAgent", contentWorld: .page)
        web?.stopLoading()
        for job in loads.values { job.cancel() }
        loads.removeAll()
        for job in requests.values { job.cancel() }
        requests.removeAll()
        client.close()
    }

    func start() {
        guard web != nil, error != .authorization else { return }
        active = true
        if heartbeat == nil {
            heartbeat = Task { [weak self] in
                while !Task.isCancelled {
                    await self?.checkPaths()
                    do { try await Task.sleep(for: .seconds(20)) } catch { return }
                }
            }
            let network = NWPathMonitor()
            monitor = network
            network.pathUpdateHandler = { [weak self] _ in
                Task { @MainActor in await self?.checkPaths() }
            }
            network.start(queue: DispatchQueue(label: "lifeagent.phone.network"))
        }
        guard changes == nil, error == nil else { return }
        changes = Task { [weak self] in await self?.watch(device: false) }
    }

    func preferTailscale(_ enabled: Bool) async {
        guard active, error != .authorization else { return }
        let next = await client.preferTailscale(enabled)
        guard active, !Task.isCancelled else { return }
        let previous = paths.active
        paths = next
        if next.revoked { stopIfInvalid(PhoneError.authorization); return }
        if previous != next.active && error == nil {
            stopStreams()
            start()
        }
        await checkPaths()
    }

    func checkPaths() async {
        guard active, !checking, error != .authorization else { return }
        checking = true
        defer { checking = false }
        let next = await client.refresh()
        guard active, !Task.isCancelled else { return }
        let previous = paths.active
        paths = next
        if next.revoked { stopIfInvalid(PhoneError.authorization); return }
        if let updated = await client.currentHub, updated != savedHub {
            do {
                try HubStore.updateRoutes(updated)
                savedHub = updated
            } catch { banner = "连接已恢复，未能保存新地址。请解锁手机后重试。" }
        }
        guard active, !Task.isCancelled else { return }
        if next.active != nil && (error == .network || error == .identity) {
            load()
        } else if previous != next.active && (previous != nil || reconnecting) {
            // Switch only event subscriptions. In-flight user actions keep
            // their own connection, and WebKit retains the current draft.
            stopStreams()
            reconnecting = true
            start()
        }
    }

    private func changed() {
        web?.evaluateJavaScript("window.dispatchEvent(new Event('lifeagent:changed'));void 0")
    }

    func stopIfInvalid(_ reason: Error) {
        guard let failure = reason as? PhoneError, failure == .authorization || failure == .identity else { return }
        error = failure
        if failure == .authorization {
            paths = paths.authorizationLost()
            pause()
        } else { stopStreams() }
    }

    private func watch(device: Bool) async {
        var seconds = 1
        while active && !Task.isCancelled {
            do {
                if !device {
                    let status = try await client.verify()
                    try Task.checkCancellation()
                    manage = status.manage == true
                    stream = status.stream == true
                    receiver = status.ingest
                    reconnecting = false
                    changed()
                    if stream && notifications == nil {
                        notifications = Task { [weak self] in await self?.watch(device: true) }
                    }
                }
                try await client.events(device ? "/api/device/stream" : "/api/events", since: device ? lastNotice : version) { [weak self] event in
                    guard let self, !Task.isCancelled else { return }
                    self.handle(event, device: device)
                }
            } catch {
                if Task.isCancelled { return }
                stopIfInvalid(error)
            }
            if !active || Task.isCancelled { return }
            if !device { reconnecting = true } else { testTarget = nil }
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            seconds = min(20, seconds * 2)
        }
    }

    private func handle(_ event: ServerEvent, device: Bool) {
        guard active else { return }
        if device {
            if !event.id.isEmpty { lastNotice = event.id }
            guard let body = try? JSONSerialization.jsonObject(with: Data(event.data.utf8)) as? [String: Any] else { return }
            if event.name == "hello" { testTarget = body["test_target"] as? String }
            if event.name == "notify" {
                banner = (body["title"] as? String) ?? "工作台有新消息"
                changed()
            }
        } else if event.name == "changed" {
            if !event.id.isEmpty { version = event.id }
            changed()
        }
    }

    func testReminder() async {
        guard let testTarget else { return }
        do {
            let payload = try JSONEncoder().encode(["Target": testTarget])
            let result = try await client.send("/api/device/test", method: "POST", headers: ["Content-Type": "application/json"], body: payload)
            if !result.ok { banner = "测试未确认，请稍后重试。" }
        } catch { stopIfInvalid(error); banner = "无法确认提醒，请检查连接。" }
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let request = urlSchemeTask.request
        guard let url = request.url, sameOrigin(url), request.httpMethod == "GET",
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            urlSchemeTask.didFailWithError(PhoneError.restricted)
            return
        }
        let id = ObjectIdentifier(urlSchemeTask)
        var requestPath = parts.percentEncodedPath + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
        #if MOBILE_INTEGRATION && targetEnvironment(simulator)
        if requestPath == "/", ProcessInfo.processInfo.environment["LIFEAGENT_SIMULATOR_TEST"] == "1",
           let scenario = ProcessInfo.processInfo.environment["LIFEAGENT_DOCUMENT_CASE"],
           ["slow", "failure"].contains(scenario) {
            requestPath += "?simulator_case=" + scenario
        }
        #endif
        let path = requestPath
        loads[id] = Task { [weak self, client] in
            defer { self?.loads[id] = nil }
            do {
                let result = try await client.send(path, headers: request.allHTTPHeaderFields ?? [:])
                guard let self, !Task.isCancelled, self.loads[id] != nil else { return }
                var headers = result.headers
                if parts.path == "/" {
                    guard result.ok else { throw PhoneError.network }
                    headers["Content-Security-Policy"] = "default-src 'none'; script-src lifehub:; style-src lifehub: 'unsafe-inline'; img-src lifehub: data: blob:; media-src lifehub: blob:; font-src lifehub: data:; connect-src lifehub:; manifest-src lifehub:; frame-src 'none'; base-uri 'none'; form-action 'none'"
                }
                guard let response = HTTPURLResponse(url: url, statusCode: result.status, httpVersion: "HTTP/1.1", headerFields: headers) else { throw PhoneError.malformed }
                urlSchemeTask.didReceive(response)
                guard self.loads[id] != nil else { return }
                urlSchemeTask.didReceive(result.data)
                if self.loads[id] != nil { urlSchemeTask.didFinish() }
            } catch {
                guard !Task.isCancelled, self?.loads[id] != nil else { return }
                self?.stopIfInvalid(error)
                if parts.path == "/" { self?.error = error as? PhoneError ?? .network }
                urlSchemeTask.didFailWithError(error)
            }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        loads.removeValue(forKey: ObjectIdentifier(urlSchemeTask))?.cancel()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.webView === web, sameOrigin(message.frameInfo.request.url),
              let body = message.body as? String else {
            replyHandler(nil, "invalid request")
            return
        }
        if [#"{"appearance":"dark"}"#, #"{"appearance":"light"}"#, #"{"appearance":"auto"}"#].contains(body) {
            menuReady = true
            appearance = body == #"{"appearance":"auto"}"# ? nil : (body == #"{"appearance":"dark"}"# ? .dark : .light)
            replyHandler("{}", nil)
            return
        }
        if body == #"{"workspace":"offline"}"# || body == #"{"workspace":"online"}"# {
            let offline = body == #"{"workspace":"offline"}"#
            if offline && !workspaceOffline { Task { await checkPaths() } }
            workspaceOffline = offline
            replyHandler("{}", nil)
            return
        }
        guard let request = try? BridgeRequest.parse(body) else {
            replyHandler(nil, "invalid request")
            return
        }
        let id = UUID()
        requests[id] = Task { [weak self, client] in
            defer { self?.requests[id] = nil }
            do {
                let reply = try await request.send(using: client)
                try Task.checkCancellation()
                replyHandler(reply, nil)
            } catch {
                self?.stopIfInvalid(error)
                replyHandler(nil, "request failed")
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if url?.scheme == "life-agent", navigationAction.navigationType == .linkActivated,
           navigationAction.sourceFrame.isMainFrame, navigationAction.targetFrame?.isMainFrame == true,
           sameOrigin(webView.url), error == nil {
            switch url?.absoluteString {
            case "life-agent://phone/workspaces": openWorkspaces = true
            case "life-agent://phone/settings": openSettings = true
            case "life-agent://phone/approvals": openApprovals = true
            case "life-agent://phone/reload": confirmReload = true
            default: break
            }
            decisionHandler(.cancel)
        } else if sameOrigin(url), url?.path == "/", navigationAction.targetFrame?.isMainFrame == true {
            decisionHandler(.allow)
        } else {
            if navigationAction.navigationType == .linkActivated, let url,
               ["https", "http"].contains(url.scheme ?? ""), url.user == nil && url.password == nil {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if sameOrigin(webView.url) { retryIssue = nil }
    }

    // Only supply this session's local display text to its own top-level
    // document. Use native arguments so a note can never become script.
    func showWorkspaceNote() {
        guard let web, sameOrigin(web.url) else { return }
        let note = NearbyHub.clean(WorkspaceNoteButton.saved[savedHub.pin] ?? "")
        web.callAsyncJavaScript("""
            if (location.protocol === scheme && location.host === host && window.LifeAgentPair) {
                window.LifeAgentWorkspaceNote = note;
                window.dispatchEvent(new Event("lifeagent:workspace-note"));
            }
        """, arguments: ["scheme": Self.scheme + ":", "host": host, "note": note], in: nil, in: .page, completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === web, sameOrigin(webView.url) else { return }
        retryIssue = nil
        loading = false
        showWorkspaceNote()
        changed()
        // didFinish also fires when the JS bundle fails. Recover explicitly
        // rather than leaving an empty, apparently connected workbench.
        Task { [weak self, weak webView] in
            try? await Task.sleep(for: .seconds(4))
            guard let self, let webView, webView === self.web, self.error == nil, !self.loading,
                  !webView.isLoading, self.sameOrigin(webView.url) else { return }
            let ready = try? await webView.evaluateJavaScript("!!document.querySelector('#root > *')")
            if ready as? Bool == false, self.error == nil, !self.loading {
                self.error = .malformed
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled && self.error == nil { self.error = .network }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        self.webView(webView, didFailProvisionalNavigation: navigation, withError: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { error = .network }
}

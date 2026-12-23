import CryptoKit
import Foundation
import Security

// The LAN listener presents one self-signed P-256 leaf with its private IP
// in subjectAltName. Evaluate TLS policy against that leaf only, then match
// the SHA-256 digest of its SubjectPublicKeyInfo, as Android and Go do.
final class HubTrust: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let origin: URL
    private let lock = NSLock()
    private var expected: String?
    private var rejected = false
    var pin: String? { lock.withLock { expected } }
    var failed: Bool { lock.withLock { rejected } }

    init(origin: URL, pin: String?) {
        self.origin = origin
        expected = pin
    }

    func accept(_ trust: SecTrust, host: String, port: Int) -> Bool {
        guard host == origin.host, port == origin.port,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              chain.count == 1, let leaf = chain.first,
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString)) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil),
              let publicKey = SecCertificateCopyKey(leaf),
              let bytes = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?,
              let key = try? P256.Signing.PublicKey(x963Representation: bytes) else { return false }
        let actual = digest(key.derRepresentation)
        return lock.withLock {
            if let expected { return actual == expected }
            expected = actual
            return true
        }
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust, accept(trust, host: space.host, port: space.port) else {
            lock.withLock { rejected = true }
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

public struct Reply: Sendable {
    public let status: Int
    public let data: Data
    public let headers: [String: String]
    public var ok: Bool { (200...299).contains(status) }
    public func decode<T: Decodable>(_ type: T.Type) throws -> T {
        guard ok, let result = try? JSONDecoder().decode(type, from: data) else { throw PhoneError.malformed }
        return result
    }
}

public struct ServerEvent: Sendable {
    public var name: String = ""
    public var id: String = ""
    public var data: String = ""
    public init() {}
    public mutating func consume(_ line: String) -> Self? {
        if line.isEmpty {
            defer { self = Self() }
            return name.isEmpty ? nil : self
        }
        if line.hasPrefix("event:") { name = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces) }
        if line.hasPrefix("id:") { id = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces) }
        if line.hasPrefix("data:") {
            if !data.isEmpty { data += "\n" }
            data += line.dropFirst(line.hasPrefix("data: ") ? 6 : 5)
        }
        return nil
    }
}

// URLSession.AsyncBytes.lines skips empty lines on Apple platforms. An
// empty line terminates an SSE event, so preserve it before decoding UTF-8.
// A CR, LF or CRLF counts as a single delimiter even across network reads.
struct EventStreamDecoder {
    private var event = ServerEvent()
    private var line: [UInt8] = []
    private var afterCR = false
    private var frameBytes = 0

    mutating func consume(_ byte: UInt8) throws -> ServerEvent? {
        if afterCR && byte == 10 { afterCR = false; return nil }
        afterCR = byte == 13
        frameBytes += 1
        guard frameBytes <= 262144 else { throw PhoneError.malformed }
        if byte != 10 && byte != 13 {
            line.append(byte)
            return nil
        }
        if line.isEmpty { frameBytes = 0 }
        defer { line.removeAll(keepingCapacity: true) }
        return event.consume(String(decoding: line, as: UTF8.self))
    }
}

final class EndpointClient: Sendable {
    private let bridge: RelayBridge?
    private let trust: HubTrust
    private let session: URLSession
    private let token: String?
    var pin: String? { trust.pin }

    init(origin: URL, pin: String?, token: String?, bridge: RelayBridge? = nil) {
        self.bridge = bridge
        trust = HubTrust(origin: origin, pin: pin)
        self.token = token
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        config.timeoutIntervalForRequest = token == nil ? 7 : 30
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: config, delegate: trust, delegateQueue: nil)
    }

    deinit { close() }
    func close() { session.invalidateAndCancel(); bridge?.close() }

    static let allowedHeaders: Set<String> = [
        "accept", "content-type", "range", "idempotency-key", "last-event-id",
        "x-lifeagent-admin", "x-lifeagent-fingerprint", "x-outside-lease"
    ]

    func request(_ path: String, method: String, headers: [String: String], body: Data?, probe: Bool = false) throws -> URLRequest {
        guard let parts = URLComponents(string: path), parts.scheme == nil, parts.host == nil,
              parts.fragment == nil, path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\"),
              !parts.path.contains("\\"), !parts.path.split(separator: "/").contains(".."),
              let url = URL(string: trust.origin.absoluteString + path),
              url.scheme == "https", url.host == trust.origin.host, url.port == trust.origin.port,
              url.user == nil, url.password == nil else { throw PhoneError.restricted }
        if probe {
            guard method == "GET", path == (token == nil ? "/link/health" : "/link/routes") || (token != nil && path == "/api/device/info")
                else { throw PhoneError.restricted }
        } else if token == nil {
            guard path == "/link/phone", method == "POST" else { throw PhoneError.restricted }
        } else {
            guard ["GET", "POST", "PUT", "DELETE"].contains(method),
                  (path.hasPrefix("/api/") && parts.path.hasPrefix("/api/")) ||
                  (method == "GET" && (parts.path == "/" || parts.path.hasPrefix("/assets/") ||
                    ["/icon-192.png", "/icon-512.png", "/apple-touch-icon.png", "/manifest.webmanifest"].contains(parts.path)))
            else { throw PhoneError.restricted }
        }
        var result = URLRequest(url: url)
        result.httpMethod = method
        result.httpBody = body
        if probe { result.timeoutInterval = 5 }
        result.setValue("LifeAgentIOS/0.2", forHTTPHeaderField: "User-Agent")
        if let token { result.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        for (key, value) in headers where Self.allowedHeaders.contains(key.lowercased()) {
            guard !value.contains("\n"), !value.contains("\r") else { throw PhoneError.restricted }
            result.setValue(value, forHTTPHeaderField: key)
        }
        return result
    }

    func send(_ path: String, method: String = "GET", headers: [String: String] = [:],
                     body: Data? = nil, probe: Bool = false) async throws -> Reply {
        let req = try request(path, method: method, headers: headers, body: body, probe: probe)
        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse, !(300...399).contains(http.statusCode) else {
                throw PhoneError.restricted
            }
            if http.statusCode == 401 { throw PhoneError.authorization }
            var fields: [String: String] = ["Cache-Control": "no-store"]
            for key in ["Content-Type", "Content-Range", "Content-Disposition", "Accept-Ranges", "Content-Security-Policy"] {
                fields[key] = http.value(forHTTPHeaderField: key)
            }
            return Reply(status: http.statusCode, data: data, headers: fields)
        } catch let error as PhoneError { throw error }
        catch {
            try Task.checkCancellation()
            throw trust.failed ? PhoneError.identity : PhoneError.network
        }
    }

    public func events(_ path: String, since: String, receive: (ServerEvent) async -> Void) async throws {
        guard path == "/api/events" || path == "/api/device/stream" else { throw PhoneError.restricted }
        var req = try request(path, method: "GET", headers: ["Accept": "text/event-stream"], body: nil)
        if !since.isEmpty { req.setValue(since, forHTTPHeaderField: "Last-Event-ID") }
        req.timeoutInterval = 90
        // AsyncBytes can open its own TLS connection after a route change.
        // Give that task the same pinned verifier even without a warm HTTP connection.
        let (stream, response): (URLSession.AsyncBytes, URLResponse)
        do {
            (stream, response) = try await session.bytes(for: req, delegate: trust)
        } catch {
            try Task.checkCancellation()
            throw trust.failed ? PhoneError.identity : PhoneError.network
        }
        guard let http = response as? HTTPURLResponse else { throw PhoneError.network }
        if http.statusCode == 401 { throw PhoneError.authorization }
        guard http.statusCode == 200, http.mimeType == "text/event-stream" else { throw PhoneError.network }
        var decoder = EventStreamDecoder()
        for try await byte in stream {
            try Task.checkCancellation()
            if let next = try decoder.consume(byte) { await receive(next) }
        }
    }
}

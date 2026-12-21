import Foundation
import Network

private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// The only public request is a WSS join. Use a loopback-only listener to let
// the native HTTPS stack authenticate the Hub and run TLS *inside* the socket.
// No headers, cookies, or tokens from the workbench are copied to the relay.
final class RelayBridge: @unchecked Sendable {
    private let queue = DispatchQueue(label: "lifeagent.phone.relay")
    private let listener: NWListener
    private let session: URLSession
    private let join: URLRequest
    // All mutable state and connection lifecycle callbacks run on queue.
    private var pipes: [ObjectIdentifier: (NWConnection, URLSessionWebSocketTask)] = [:]
    private var pending: CheckedContinuation<URL, Error>?
    private var closed = false

    init(address: String, route: String) throws {
        guard let root = Routes.relayRoot(address), isHexKey(route),
              var parts = URLComponents(url: root, resolvingAgainstBaseURL: false) else { throw PhoneError.restricted }
        parts.scheme = "wss"
        parts.path = "/link/join"
        guard let url = parts.url else { throw PhoneError.restricted }
        var request = URLRequest(url: url)
        request.setValue(route, forHTTPHeaderField: "X-Pair-Route")
        join = request
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 7
        session = URLSession(configuration: config, delegate: RejectRedirects(), delegateQueue: nil)
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: params)
    }

    func start() async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { [self] in
                guard !closed else { continuation.resume(throwing: PhoneError.network); return }
                pending = continuation
                listener.newConnectionHandler = { [weak self] connection in
                    guard let self, !self.closed, self.pipes.count < 12 else { connection.cancel(); return }
                    self.accept(connection)
                }
                listener.stateUpdateHandler = { [weak self] state in
                    guard let self else { return }
                    switch state {
                    case .ready:
                        if let port = self.listener.port,
                           let origin = URL(string: "https://127.0.0.1:\(port.rawValue)") {
                            self.pending?.resume(returning: origin)
                            self.pending = nil
                        } else { self.finish() }
                    case .failed, .cancelled: self.finish()
                    default: break
                    }
                }
                listener.start(queue: queue)
                queue.asyncAfter(deadline: .now() + 3) { [weak self] in
                    if self?.pending != nil { self?.finish() }
                }
            }
        }
    }

    private func accept(_ connection: NWConnection) {
        let socket = session.webSocketTask(with: join)
        socket.maximumMessageSize = 65536
        let id = ObjectIdentifier(connection)
        pipes[id] = (connection, socket)
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection else { return }
            switch state {
            case .ready:
                socket.resume()
                self.upload(connection, socket)
                self.download(connection, socket)
            case .failed, .cancelled: self.end(connection)
            default: break
            }
        }
        connection.start(queue: queue)
    }

    private func upload(_ connection: NWConnection, _ socket: URLSessionWebSocketTask) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 32768) { [weak self] data, _, done, error in
            guard let self else { connection.cancel(); return }
            guard let data, !data.isEmpty, error == nil else { self.end(connection); return }
            socket.send(.data(data)) { [weak self] error in
                self?.queue.async { [weak self] in
                    if error != nil || done { self?.end(connection) }
                    else { self?.upload(connection, socket) }
                }
            }
        }
    }

    private func download(_ connection: NWConnection, _ socket: URLSessionWebSocketTask) {
        socket.receive { [weak self] result in
            guard let self else { connection.cancel(); return }
            guard case .success(.data(let bytes)) = result, !bytes.isEmpty else {
                self.queue.async { self.end(connection) }
                return
            }
            connection.send(content: bytes, completion: .contentProcessed { [weak self] error in
                if error != nil { self?.end(connection) } else { self?.download(connection, socket) }
            })
        }
    }

    private func end(_ connection: NWConnection) {
        connection.cancel()
        pipes.removeValue(forKey: ObjectIdentifier(connection))?.1.cancel()
    }

    private func finish() {
        if closed { return }
        closed = true
        pending?.resume(throwing: PhoneError.network)
        pending = nil
        listener.cancel()
        session.invalidateAndCancel()
        for (connection, _) in pipes.values { connection.cancel() }
        pipes.removeAll()
    }

    func close() { queue.async { self.finish() } }
    deinit { listener.cancel(); session.invalidateAndCancel() }
}

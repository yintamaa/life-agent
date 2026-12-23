import Foundation

/// Compares the installed build with the application target's Release settings.
/// This reads version metadata only. It never opens an installer or runs project code.
public struct SourceVersion: Comparable, Sendable {
    public let version: String
    public let build: Int
    private let parts: [Int]

    public init(_ version: String, build: String) throws {
        let numbers = version.split(separator: ".", omittingEmptySubsequences: false).compactMap { Int($0) }
        guard numbers.count == 3, numbers.allSatisfy({ $0 >= 0 }),
              numbers.map(String.init).joined(separator: ".") == version,
              let code = Int(build), code > 0, String(code) == build else { throw URLError(.cannotParseResponse) }
        self.version = version
        self.build = code
        self.parts = numbers
    }

    public static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.parts == rhs.parts ? lhs.build < rhs.build : lhs.parts.lexicographicallyPrecedes(rhs.parts)
    }

    public static func release(in project: Data) throws -> Self {
        typealias Object = [String: Any]
        let plist = try PropertyListSerialization.propertyList(from: project, format: nil)
        guard let objects = (plist as? Object)?["objects"] as? [String: Object] else {
            throw URLError(.cannotParseResponse)
        }
        let apps = objects.values.filter { $0["productType"] as? String == "com.apple.product-type.application" }
        guard apps.count == 1, let ref = apps.first?["buildConfigurationList"] as? String,
              let ids = objects[ref]?["buildConfigurations"] as? [String] else { throw URLError(.cannotParseResponse) }
        let release = ids.compactMap { objects[$0] }.filter { $0["name"] as? String == "Release" }
        guard release.count == 1, let settings = release.first?["buildSettings"] as? Object,
              let version = settings["MARKETING_VERSION"] as? String,
              let build = settings["CURRENT_PROJECT_VERSION"] as? String else { throw URLError(.cannotParseResponse) }
        return try Self(version, build: build)
    }

    static func request(for project: URL) throws -> URLRequest {
        guard project.scheme == "https", project.user == nil, project.password == nil else { throw URLError(.badURL) }
        var request = URLRequest(url: project)
        if project.host == "api.github.com" {
            request.setValue("application/vnd.github.raw+json", forHTTPHeaderField: "Accept")
        }
        return request
    }

    public static func latest(project: URL) async throws -> Self {
        let request = try request(for: project)
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.timeoutIntervalForResource = 20
        let session = URLSession(configuration: config, delegate: RejectRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 256 * 1024 else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        return try release(in: data)
    }
}

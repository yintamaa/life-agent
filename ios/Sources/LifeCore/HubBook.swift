import Foundation

/// Store the selected connection and the other authorizations in one
/// Keychain value. Nothing in the list is exposed to a remote workbench.
public struct HubBook: Codable, Sendable {
    private struct Record: Codable, Sendable {
        var hub: Hub
        let revision: Int
    }
    private var active: Record?
    private var saved: [Record]
    private var serial: Int
    public var current: Hub? { active?.hub }
    public var draftGeneration: Int { active?.revision ?? serial }
    public var others: [Hub] { saved.map(\.hub) }

    public init(data: Data?, legacyRevision: Int) throws {
        let decoder = JSONDecoder()
        if let data, let book = try? decoder.decode(Self.self, from: data) {
            let records = book.saved + [book.active].compactMap { $0 }
            guard book.serial >= 0, records.allSatisfy({ $0.hub.valid && (0...book.serial).contains($0.revision) }),
                  Set(records.map { $0.hub.pin }).count == records.count else { throw PhoneError.storage }
            self = book
            return
        }
        saved = []
        serial = max(legacyRevision, 0)
        if let data {
            guard let hub = try? decoder.decode(Hub.self, from: data), hub.valid else { throw PhoneError.storage }
            active = Record(hub: hub, revision: serial)
        }
    }

    /// Validate a saved target on its own connection without disturbing
    /// the session in use. The caller commits only after a second state check.
    public func verifiedTarget(_ hub: Hub) async throws -> Hub {
        guard let record = saved.first(where: { $0.hub.sameAuthorization(as: hub) }) else { throw PhoneError.authorization }
        let client = try HubClient(record.hub)
        defer { client.close() }
        _ = try await client.verify()
        let next = await client.currentHub ?? record.hub
        try Task.checkCancellation()
        return next
    }

    public mutating func select(_ next: Hub, fromSaved: Bool) throws {
        guard next.valid else { throw PhoneError.identity }
        let other = saved.first { $0.hub.sameAuthorization(as: next) }
        if fromSaved && other == nil { throw PhoneError.authorization }
        let revision: Int
        if let other {
            revision = other.revision
        } else if let active, active.hub.sameAuthorization(as: next) {
            revision = active.revision
        } else {
            guard serial < Int.max else { throw PhoneError.storage }
            serial += 1
            revision = serial
        }
        saved.removeAll { $0.hub.pin == next.pin }
        if let active, active.hub.pin != next.pin { saved.insert(active, at: 0) }
        active = Record(hub: next, revision: revision)
    }

    public mutating func forget(_ hub: Hub) {
        if current?.sameAuthorization(as: hub) == true { active = nil }
        saved.removeAll { $0.hub.sameAuthorization(as: hub) }
    }
}

import LifeCore
import BackgroundTasks
import Security
import SwiftUI

enum HubStore {
    // Only a revision is exposed to the WebView, never Hub credentials.
    static var draftGeneration: Int { UserDefaults.standard.integer(forKey: "draftGeneration") }
    private static func rotateDrafts() {
        UserDefaults.standard.set(draftGeneration + 1, forKey: "draftGeneration")
    }
    private static let address: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: Bundle.main.bundleIdentifier ?? "io.github.yintamaa.lifeagent",
        kSecAttrAccount as String: "paired-hub-v1"
    ]

    static func load() throws -> Hub? {
        var query = address
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
              let hub = try? JSONDecoder().decode(Hub.self, from: data), hub.valid else { throw PhoneError.storage }
        return hub
    }

    static func save(_ hub: Hub) throws {
        try write(hub)
        rotateDrafts()
    }

    private static func write(_ hub: Hub) throws {
        guard hub.valid else { throw PhoneError.identity }
        let values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(hub),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var result = SecItemUpdate(address as CFDictionary, values as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(address.merging(values) { _, value in value } as CFDictionary, nil)
        }
        guard result == errSecSuccess else { throw PhoneError.storage }
    }

    // A late heartbeat must never bring a forgotten or replaced Hub back.
    @MainActor static func updateRoutes(_ value: Hub) throws {
        if let current = try load(), current.sameAuthorization(as: value), current != value {
            try write(value)
        }
    }

    static func forget() throws {
        let status = SecItemDelete(address as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw PhoneError.storage }
        rotateDrafts()
    }
}

@main
struct LifeAgentApp: App {
    private static let heartbeat = "io.github.yintamaa.lifeagent.heartbeat"
    @Environment(\.scenePhase) private var phase

    private static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: heartbeat)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    var body: some Scene {
        WindowGroup { RootView() }
            .onChange(of: phase) { value in
                if value == .background, (try? HubStore.load()) != nil { Self.schedule() }
            }
            .backgroundTask(.appRefresh(Self.heartbeat)) {
                // Keep the existing when-unlocked Keychain policy. The OS
                // may defer refresh, or the phone may be locked.
                let stored: Hub?
                do { stored = try HubStore.load() }
                catch { await MainActor.run { Self.schedule() }; return }
                guard let hub = stored, let client = try? HubClient(hub) else { return }
                await MainActor.run { Self.schedule() }
                defer { client.close() }
                let report = await client.refresh()
                if !Task.isCancelled, !report.revoked, let updated = await client.currentHub {
                    try? await HubStore.updateRoutes(updated)
                }
            }
    }
}

struct RootView: View {
    @State private var hub: Hub?
    @State private var loaded = false
    @State private var replacing = false
    @State private var error = ""
    @State private var generation = UUID()
    @Environment(\.scenePhase) private var phase

    private func reload() {
        do {
            hub = try HubStore.load()
            loaded = true
            error = ""
        } catch { self.error = PhoneError.storage.localizedDescription }
    }

    private func save(_ next: Hub) throws {
        try HubStore.save(next)
        hub = next
        generation = UUID()
        replacing = false
    }

    var body: some View {
        Group {
            if let hub {
                Workbench(hub: hub, replace: { replacing = true }, forget: {
                    do { try HubStore.forget(); self.hub = nil }
                    catch { self.error = PhoneError.storage.localizedDescription }
                })
                .id(generation)
                .fullScreenCover(isPresented: $replacing) {
                    WelcomeView(save: save, cancel: { replacing = false })
                }
            } else if loaded {
                WelcomeView(save: save, cancel: nil)
            } else {
                ProgressView("正在打开工作台…").onAppear(perform: reload)
            }
        }
        .onChange(of: phase) { if $0 == .active && !loaded { reload() } }
        .alert("配对存储不可用", isPresented: Binding(get: { !error.isEmpty }, set: { if !$0 { error = "" } })) {
            Button("重试", action: reload)
        } message: { Text(error) }
    }
}

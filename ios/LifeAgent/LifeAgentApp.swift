import LifeCore
import BackgroundTasks
import Security
import SwiftUI

enum HubStore {
    private static let address: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: Bundle.main.bundleIdentifier ?? "io.github.yintamaa.lifeagent",
        kSecAttrAccount as String: "paired-hub-v1"
    ]

    static func load() throws -> Hub? { try read().current }

    static func read() throws -> HubBook {
        var query = address
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecItemNotFound || (status == errSecSuccess && item is Data) else { throw PhoneError.storage }
        return try HubBook(data: item as? Data, legacyRevision: UserDefaults.standard.integer(forKey: "draftGeneration"))
    }

    private static func write(_ book: HubBook) throws {
        let values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(book),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var result = SecItemUpdate(address as CFDictionary, values as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(address.merging(values) { _, value in value } as CFDictionary, nil)
        }
        guard result == errSecSuccess else { throw PhoneError.storage }
    }

    @MainActor static func select(_ next: Hub, fromSaved: Bool, expected: Hub?) throws -> HubBook {
        var book = try read()
        guard expected.map({ book.current?.sameAuthorization(as: $0) == true }) ?? (book.current == nil) else {
            throw PhoneError.cancelled
        }
        try book.select(next, fromSaved: fromSaved)
        try write(book)
        return book
    }

    // A late heartbeat must never bring a forgotten or replaced Hub back.
    @MainActor static func updateRoutes(_ value: Hub) throws {
        var book = try read()
        if let current = book.current, current.sameAuthorization(as: value), current != value {
            try book.select(value, fromSaved: false)
            try write(book)
        }
    }

    @MainActor static func forget(_ value: Hub) throws -> HubBook {
        var book = try read()
        book.forget(value)
        try write(book)
        return book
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
    @State private var book: HubBook?
    @State private var replacing = false
    @State private var choosing = false
    @State private var error = ""
    @State private var generation = UUID()
    @Environment(\.scenePhase) private var phase

    private func reload() {
        do {
            book = try HubStore.read()
            error = ""
        } catch { self.error = PhoneError.storage.localizedDescription }
    }

    private func select(_ next: Hub, saved: Bool) throws {
        book = try HubStore.select(next, fromSaved: saved, expected: book?.current)
        generation = UUID()
        replacing = false
        choosing = false
    }

    private func save(_ next: Hub) throws { try select(next, saved: false) }

    private var picker: some View {
        WorkspaceList(book: $book, select: select, cancel: { choosing = false })
    }

    var body: some View {
        Group {
            if let hub = book?.current {
                Workbench(hub: hub, revision: book?.draftGeneration ?? 0, choose: { choosing = true },
                          replace: { replacing = true }, forget: {
                    do { book = try HubStore.forget(hub) }
                    catch { self.error = PhoneError.storage.localizedDescription }
                })
                .id(generation)
                .sheet(isPresented: $choosing) { picker }
                .fullScreenCover(isPresented: $replacing) {
                    WelcomeView(save: save, cancel: { replacing = false })
                }
            } else if let book {
                if book.others.isEmpty { WelcomeView(save: save, cancel: nil) }
                else { picker }
            } else {
                ProgressView("正在打开工作台…").onAppear(perform: reload)
            }
        }
        .onChange(of: phase) { if $0 == .active && book == nil { reload() } }
        .alert("配对存储不可用", isPresented: Binding(get: { !error.isEmpty }, set: { if !$0 { error = "" } })) {
            Button("重试", action: reload)
        } message: { Text(error) }
    }
}

private struct WorkspaceList: View {
    @Binding var book: HubBook?
    let select: (Hub, Bool) throws -> Void
    let cancel: () -> Void
    @State private var adding = false
    @State private var checking: Hub?
    @State private var pendingRemoval: Hub?
    @State private var error = ""
    @State private var job: Task<Void, Never>?
    @Environment(\.scenePhase) private var phase
    @State private var notes = WorkspaceNoteButton.saved

    private func title(_ hub: Hub) -> String {
        func name(_ value: Hub) -> String {
            let text = notes[value.pin] ?? NearbyHub.clean(value.name)
            return text.isEmpty ? "工作台 " + value.pin.prefix(6) : text
        }
        let all = (book?.others ?? []) + [book?.current].compactMap { $0 }
        return name(hub) + (all.contains { $0.pin != hub.pin && name($0) == name(hub) } ? " · " + hub.pin.prefix(8) : "")
    }

    private func stop() {
        job?.cancel()
        job = nil
        checking = nil
    }

    private func visit(_ hub: Hub) {
        guard checking == nil else { return }
        checking = hub
        error = ""
        job = Task { @MainActor in
            defer { if !Task.isCancelled { checking = nil; job = nil } }
            do {
                guard let book else { throw PhoneError.storage }
                let target = try await book.verifiedTarget(hub)
                try Task.checkCancellation()
                try select(target, true)
            } catch {
                guard !Task.isCancelled else { return }
                switch error as? PhoneError {
                case .network: self.error = "暂时连不上\(title(hub))，请点名称重试。"
                case .authorization: self.error = "授权已失效，请通过「添加工作台」重新配对。"
                default: self.error = error.localizedDescription
                }
            }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if let current = book?.current {
                    HStack { Text(title(current)); Spacer(); Label("当前", systemImage: "checkmark") }
                        .foregroundStyle(.secondary)
                    if checking == nil {
                        WorkspaceNoteButton(key: current.pin, temporary: false, notes: $notes, error: $error)
                    }
                }
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
                ForEach(book?.others ?? [], id: \.pin) { hub in
                    Button { visit(hub) } label: {
                        HStack { Text(title(hub)); Spacer(); if checking == hub { ProgressView() } }
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .disabled(checking != nil)
                    .swipeActions(allowsFullSwipe: false) {
                        Button("移除", role: .destructive) { pendingRemoval = hub }.disabled(checking != nil)
                    }
                }
                if checking != nil {
                    Button("取消", action: stop)
                } else {
                    Button { adding = true } label: { Label("添加工作台", systemImage: "plus") }
                }
            }
            .navigationTitle("切换工作台").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if book?.current != nil {
                    ToolbarItem(placement: .cancellationAction) { Button("保留当前连接") { stop(); cancel() } }
                }
            }
            .alert("移除所选工作台？", isPresented: Binding(get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } }),
                   presenting: pendingRemoval) { target in
                Button("取消", role: .cancel) {}
                Button("移除", role: .destructive) {
                    do { book = try HubStore.forget(target) }
                    catch { self.error = error.localizedDescription }
                }
            } message: { target in Text("仅从这台手机移除「\(title(target))」，再次使用需重新配对。") }
            .fullScreenCover(isPresented: $adding, onDismiss: { notes = WorkspaceNoteButton.saved }) {
                WelcomeView(save: { try select($0, false) }, cancel: { adding = false })
            }
        }
        .onDisappear { stop() }
        .onChange(of: phase) { if $0 == .background { stop() } }
    }
}

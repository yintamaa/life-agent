import LifeCore
import SwiftUI
import WebKit

struct Workbench: View {
    let hub: Hub
    let revision: Int
    let choose: () -> Void
    let replace: () -> Void
    let forget: () -> Void
    @State private var session: WorkbenchSession?
    @State private var failed = false

    var body: some View {
        Group {
            if let session {
                WorkbenchScreen(hub: hub, session: session, choose: choose, replace: replace, forget: forget)
            } else if failed {
                VStack {
                    Button("切换工作台", action: choose)
                    Button("重新配对", action: replace)
                    UpdateButton()
                }
            } else {
                ProgressView("正在连接电脑…")
            }
        }
        .onAppear {
            guard session == nil else { return }
            do { session = try WorkbenchSession(hub: hub, revision: revision, client: HubClient(hub)) }
            catch { failed = true }
        }
    }
}

private struct WorkbenchScreen: View {
    let hub: Hub
    @ObservedObject var session: WorkbenchSession
    let choose: () -> Void
    let replace: () -> Void
    let forget: () -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @State private var confirming = false
    @State private var chooseAfterDismiss = false
    @State private var replaceAfterDismiss = false

    private var disconnected: Bool {
        session.workspaceOffline || session.reconnecting ||
            (session.paths.at != nil && session.paths.active == nil)
    }

    private var recoveryActions: some View {
        HStack(spacing: 16) {
            Button { session.openSettings = true } label: {
                Text("手机设置").frame(minHeight: 44).contentShape(Rectangle())
            }
            Button(action: choose) {
                Text("切换工作台").frame(minHeight: 44).contentShape(Rectangle())
            }
        }
    }

    var body: some View {
        let displayedIssue = session.error ?? session.retryIssue
        VStack(spacing: 0) {
            // Keep the notification's close button anchored while the
            // loading row disappears or a connection check completes.
            if let banner = session.banner {
                HStack {
                    Text(banner).lineLimit(2).font(.subheadline)
                    Spacer()
                    Button { session.banner = nil } label: {
                        Text("关闭").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("workbench-notice-close")
                }.padding(.horizontal, 12).background(.thinMaterial)
            }
            // Native recovery must be available even before WebKit gets HTML.
            if displayedIssue == nil && (session.loading && !session.menuReady || disconnected) {
                let status = Text(disconnected ? "正在重连…" : "正在连接…").font(.subheadline)
                ViewThatFits(in: .horizontal) {
                    HStack {
                        status
                        Spacer()
                        recoveryActions
                    }
                    VStack(spacing: 0) {
                        status.padding(.top, 6)
                        recoveryActions
                    }
                }.padding(.horizontal, 12)
            } else if !session.menuReady && !session.loading && displayedIssue == nil {
                // Old Hubs have no device section in More.
                HStack {
                    Button("待我审批") { session.openApprovals = true }
                    Spacer()
                    Button("手机设置") { session.openSettings = true }
                    Spacer()
                    Button("刷新") { session.confirmReload = true }
                }.padding(.horizontal, 16).frame(minHeight: 44)
            }

            ZStack {
                WorkbenchWebView(session: session)
                    .opacity(displayedIssue == nil ? 1 : 0)
                    .allowsHitTesting(displayedIssue == nil)
                    .accessibilityHidden(displayedIssue != nil)
                if let issue = displayedIssue {
                    GeometryReader { proxy in
                        ScrollView {
                            VStack(spacing: 16) {
                                Image(systemName: "wifi.exclamationmark").font(.largeTitle)
                                Text(issue.localizedDescription).multilineTextAlignment(.center)
                                Button("查看连接状态") { session.openSettings = true }
                                if issue != .authorization && issue != .identity {
                                    Button(session.error == nil ? "正在重试…" : "重试") { session.load() }
                                        .buttonStyle(.borderedProminent).disabled(session.error == nil)
                                }
                                Button("切换工作台", action: choose).buttonStyle(.bordered)
                                if issue != .network { Button("重新配对", action: replace) }
                                UpdateButton()
                            }.padding(24).frame(maxWidth: .infinity, minHeight: proxy.size.height)
                        }
                    }
                } else if session.loading {
                    ProgressView("正在打开工作台…")
                }
            }
        }
        .background(Color(rgb: scheme == .dark ? 0x1C1916 : 0xFCFAF7).ignoresSafeArea())
        .preferredColorScheme(session.appearance)
        .onReceive(NotificationCenter.default.publisher(for: WorkspaceNoteButton.changed)) { _ in
            session.showWorkspaceNote()
        }
        .onChange(of: phase) { value in
            if value == .active { session.start() }
            if value == .background { session.pause() }
        }
        // A late failure must not dismiss the settings sheet under the user.
        .onChange(of: session.error) { if $0 != nil { session.openApprovals = false; session.confirmReload = false } }
        .alert("重新加载工作台？", isPresented: $session.confirmReload) {
            Button("取消", role: .cancel) {}
            Button("刷新") { session.load() }
        } message: { Text(session.menuReady ? "附件和未保存的设置可能丢失。" : "未发送的内容可能丢失。") }
        .onChange(of: session.openWorkspaces) { requested in
            if requested { session.openWorkspaces = false; choose() }
        }
        .sheet(isPresented: $session.openApprovals) {
            ApprovalsView(client: session.client, onFailure: session.stopIfInvalid)
        }
        .sheet(isPresented: $session.openSettings, onDismiss: {
            if chooseAfterDismiss { chooseAfterDismiss = false; choose() }
            else if replaceAfterDismiss {
                replaceAfterDismiss = false
                replace()
            }
        }) {
            NavigationStack {
                Form {
                    Section("当前工作台") {
                        Text(hub.name.isEmpty ? "小刺 Hub" : hub.name)
                        Text(session.manage ? "已获工作台管理权限" : "普通设备权限")
                        Button("切换工作台") { chooseAfterDismiss = true; session.openSettings = false }
                        Button("重新配对") { replaceAfterDismiss = true; session.openSettings = false }
                        UpdateButton()
                        Button("断开并移除本机配对", role: .destructive) { confirming = true }
                    }
                    Section {
                        ForEach(session.paths.checks, id: \.path) { check in
                            LabeledContent(check.path.rawValue) {
                                let state = check.path == session.paths.active ? "使用中" : check.state.rawValue
                                Text(state + (check.milliseconds > 0 ? " · \(check.milliseconds) ms" : ""))
                                    .monospacedDigit()
                            }
                        }
                        if let at = session.paths.at {
                            LabeledContent("上次检测") { Text(at, style: .time) }
                        }
                        if session.error == .authorization {
                            Text("授权已失效，请重新配对。")
                        } else {
                            Button(session.checking ? "检测中…" : "立即检测") { Task { await session.checkPaths() } }
                                .disabled(session.checking)
                            if session.paths.hasTailscale {
                                Toggle("本次优先用 Tailscale", isOn: Binding(
                                    get: { session.paths.preferTailscale },
                                    set: { enabled in Task { await session.preferTailscale(enabled) } }
                                ))
                            }
                        }
                    } header: { Text("连接状态") } footer: {
                        if !session.paths.revoked { Text(session.paths.guidance + " 进入后台后由系统安排检测。") }
                    }
                    Section("设备提醒") {
                        Text("App 打开时显示工作台提醒。需要后台推送时，请通过 Safari 将 HTTPS 工作台添加到主屏幕。")
                        if let banner = session.banner { Text(banner).font(.footnote) }
                        Button("仅测试本机提醒") { Task { await session.testReminder() } }
                            .disabled(session.testTarget == nil || !session.stream)
                    }
                    Section("消息来源") {
                        Text("可查看工作台已连接的消息。iOS 不允许读取其他 App 的通知和短信收件箱。")
                        if !session.reconnecting, let enabled = session.receiver {
                            Text(enabled ? "电脑已开启 Android 消息接收。" : "电脑未开启 Android 消息接收。查看会话动态无需开启。")
                        } else {
                            Text("暂时无法确认电脑接收状态。")
                        }
                    }
                }
                .navigationTitle("手机设置").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { session.openSettings = false } } }
                .alert("移除本机配对？", isPresented: $confirming) {
                    Button("取消", role: .cancel) {}
                    Button("移除", role: .destructive) { session.openSettings = false; forget() }
                } message: { Text("仅移除当前工作台在本机的连接信息。要撤销电脑端授权，请在电脑的「设备配对」移除此手机。") }
            }
        }
    }
}

private struct WorkbenchWebView: UIViewRepresentable {
    let session: WorkbenchSession
    func makeCoordinator() -> WorkbenchSession { session }
    func makeUIView(context: Context) -> WKWebView { session.createView() }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
    static func dismantleUIView(_ uiView: WKWebView, coordinator: WorkbenchSession) { coordinator.close() }
}

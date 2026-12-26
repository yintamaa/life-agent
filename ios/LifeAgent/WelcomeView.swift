import LifeCore
import SwiftUI

extension Color {
    init(rgb: Int) {
        self.init(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

struct WorkspaceNoteButton: View {
    static let changed = Notification.Name("workspaceNoteChanged")
    static var saved: [String: String] {
        UserDefaults.standard.dictionary(forKey: "local-hub-notes") as? [String: String] ?? [:]
    }
    let key: String
    let temporary: Bool
    @Binding var notes: [String: String]
    @Binding var error: String
    @State private var editing = false
    @State private var note = ""

    var body: some View {
        Button("本机备注") {
            note = notes[key] ?? ""
            editing = true
        }
        .frame(minHeight: 44)
        .alert("本机备注", isPresented: $editing) {
            TextField("本机备注", text: $note).autocorrectionDisabled()
            Button("取消", role: .cancel) {}
            Button("保存") {
                let name = NearbyHub.clean(note)
                if name.isEmpty && !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    error = "请使用 48 个字以内的单行备注。"
                } else {
                    var next = Self.saved
                    next[key] = name.isEmpty ? nil : name
                    UserDefaults.standard.set(next, forKey: "local-hub-notes")
                    notes = next
                    error = ""
                    NotificationCenter.default.post(name: Self.changed, object: nil)
                }
            }
        } message: {
            Text(temporary ? "仅保存在本机，临时标记变化后请重新备注。" : "仅保存在本机，留空可清除。")
        }
    }
}

struct WelcomeView: View {
    let save: (Hub) throws -> Void
    let cancel: (() -> Void)?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var phase
    @StateObject private var discovery = HubDiscovery()
    @State private var manual = false
    @State private var selected: NearbyHub?
    @State private var preferCode = false
    @State private var pairingStep: Invite.Confirmation?
    @State private var notes = WorkspaceNoteButton.saved
    @State private var entry = ""
    @State private var relay = ""
    @State private var custom = false
    @State private var retry: Invite?
    @State private var link: LifeCore.Link?
    @State private var deadline = Date()
    @State private var reconnecting = false
    @State private var manualHint = false
    private static let defaultRelay: String? = {
        guard let url = Bundle.main.url(forResource: "default-relay", withExtension: "txt"),
              let raw = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return Routes.relayRoot(raw.trimmingCharacters(in: .whitespacesAndNewlines))?.absoluteString
    }()
    private var address: String { custom ? relay : Self.defaultRelay ?? relay }
    @State private var scanning = false
    @State private var error = ""
    @State private var attempt: Enrollment?
    @State private var job: Task<Void, Never>?
    @State private var digits = ""
    @State private var name = ""
    @FocusState private var editing: Bool

    private var dark: Bool { scheme == .dark }
    private var paper: Color { Color(rgb: dark ? 0x211C23 : 0xFFF8EE) }
    private var ink: Color { Color(rgb: dark ? 0xFFF4DC : 0x42291F) }
    private var muted: Color { Color(rgb: dark ? 0xDFC4B5 : 0x795B49) }
    private var soft: Color { Color(rgb: dark ? 0x40343B : 0xF5E5D3) }

    var body: some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(spacing: 0) {
                    if !manual && attempt == nil && cancel == nil && error.isEmpty {
                        Image(dark ? "sunset_night" : "sunset").resizable().scaledToFill()
                            .frame(width: bounds.size.width, height: min(bounds.size.width * 5 / 8, bounds.size.height < 600 ? 130 : 188))
                            .clipped().accessibilityHidden(true)
                    }
                    Spacer(minLength: 12)
                    VStack(spacing: 10) {
                        if attempt != nil {
                            confirmation
                        } else if manual {
                            manualEntry
                        } else {
                            title(cancel == nil ? "你好，我是小刺" : "添加工作台", size: 28)
                            Text("选择要连接的电脑。同账号 Tailscale 设备可直接连接。").lineSpacing(3)
                            if cancel != nil { Text("成功后打开新工作台，原配对保留。").font(.footnote) }
                            feedback
                            if let retry { action("重试连接", primary: true) { start(retry) } }
                            VStack(spacing: 6) {
                                if discovery.rows.isEmpty { Text(discovery.hint).font(.footnote) }
                                ForEach(discovery.rows) { row in
                                    Button {
                                        selected = row
                                        preferCode = false
                                        entry = ""
                                        retry = nil
                                        error = ""
                                        manualHint = false
                                        manual = true
                                    } label: {
                                        VStack(spacing: 3) {
                                            Text(hubTitle(row)).font(.system(size: 17, weight: .semibold))
                                            Text(routeLabel(row)).font(.system(size: 14))
                                        }
                                        .padding(8).frame(maxWidth: .infinity, minHeight: 54)
                                        .foregroundStyle(ink).background(soft, in: RoundedRectangle(cornerRadius: 16))
                                    }.buttonStyle(.plain)
                                }
                                action("刷新附近的 Hub", plain: true) { discovery.start() }
                            }
                            .onAppear { if phase == .active { discovery.start() } }
                            .onDisappear { discovery.stop() }
                            .onChange(of: phase) { value in
                                if value == .active && !scanning { discovery.start() }
                                else if value == .background { discovery.stop() }
                            }
                            action("扫码连接", primary: retry == nil) { retry = nil; error = ""; scanning = true }
                            action("输入配对码或粘贴邀请") { retry = nil; error = ""; manualHint = false; manual = true }
                            Text("用手机流量时，连接两端的 Tailscale，或在电脑选「跨网连接」。").font(.footnote)
                            if let cancel { action("保留当前连接", plain: true, perform: cancel) }
                            UpdateButton().buttonStyle(.plain).foregroundStyle(ink)
                        }
                    }
                    .multilineTextAlignment(.center).foregroundStyle(muted)
                    .font(.system(size: 15)).padding(.horizontal, 24).padding(.vertical, 16)
                    .frame(maxWidth: 500)
                    Spacer(minLength: 12)
                }.frame(width: bounds.size.width).frame(minHeight: bounds.size.height)
            }.scrollDismissesKeyboard(.interactively)
        }
        .background(paper.ignoresSafeArea())
        .fullScreenCover(isPresented: $scanning) {
            CodeScanner { value in
                scanning = false
                if let value { submit(value, qr: true) }
                else { manualHint = true; manual = true }
            }
        }
        .onDisappear { if !scanning { stop() } }
    }

    private func hubTitle(_ row: NearbyHub) -> String { notes[row.noteKey] ?? row.title }

    private func routeLabel(_ row: NearbyHub) -> String {
        let duplicate = discovery.rows.contains { $0.id != row.id && hubTitle($0) == hubTitle(row) }
        let suffix = duplicate ? " · " + String(row.origin.absoluteString.dropFirst(8)) : ""
        return row.path.rawValue + (row.personal ? " · 免输码" : " · 配对") + suffix
    }

    @ViewBuilder private var manualEntry: some View {
        if let selected {
            title("连接 " + hubTitle(selected), size: 25)
            Text("\(selected.path.rawValue) · \(selected.origin.absoluteString.dropFirst(8)) · 标记 \(selected.label)").font(.footnote)
            if hubTitle(selected) != selected.title { Text(selected.title).font(.footnote) }
            WorkspaceNoteButton(key: selected.noteKey, temporary: !selected.personal, notes: $notes, error: $error)
                .buttonStyle(.plain).foregroundStyle(ink)
        } else {
            title("输入配对码", size: 25)
            Text("输入电脑显示的 12 位直连码或 9 位匹配码，也可以粘贴跨网邀请。")
        }
        if let selected, let invite = Invite(personal: selected), !preferCode {
            Text("同账号验证通过后就能连接，无需在电脑上操作。手机可查看消息和会话、派发任务并审批，不含管理权限。")
            if cancel != nil { Text("成功后打开新工作台，原配对保留。").font(.footnote) }
            feedback
            action("确认连接", primary: true) { start(invite) }
            action("改用配对码") { preferCode = true; error = "" }
        } else {
            codeEntry
        }
        action(selected == nil ? "返回" : "返回选择 Hub", plain: true) {
            if selected != nil { entry = "" }
            selected = nil
            manual = false
            error = ""
        }
    }

    @ViewBuilder private var codeEntry: some View {
        if let selected {
            Text("在这台电脑的「设备配对」中生成配对码，输入 \(selected.path.rawValue) 的 12 位直连码。")
        }
        if manualHint { Text("无需相机权限，直接输入电脑显示的配对码即可。").font(.footnote) }
        let envelope = selected == nil && entry.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(Invite.relayPrefix)
        let parsed = envelope ? (try? Invite(entry)) : nil
        HStack(spacing: 8) {
            if let parsed {
                let code = parsed.code
                let groups = [code.prefix(3), code.dropFirst(3).prefix(3), code.suffix(3)]
                Text(groups.joined(separator: " "))
                    .font(.system(size: 19, design: .monospaced)).foregroundStyle(ink)
                    .frame(maxWidth: .infinity, minHeight: 56).privacySensitive()
                    .accessibilityLabel(parsed.code.map(String.init).joined(separator: " "))
                Button("清除") { entry = ""; error = ""; editing = true }
                    .foregroundStyle(ink).frame(minWidth: 64, minHeight: 48)
                    .background(soft, in: RoundedRectangle(cornerRadius: 14)).accessibilityLabel("清除邀请")
            } else {
                TextField(selected == nil ? "配对码或邀请" : "12 位直连码", text: $entry)
                    .font(.system(size: 19, design: .monospaced))
                    .keyboardType(.asciiCapable).textInputAutocapitalization(.never)
                    .autocorrectionDisabled().focused($editing).foregroundStyle(ink).privacySensitive()
                    .submitLabel(.go).onSubmit { submit(entry) }
                    .padding(.horizontal, 10).frame(minHeight: 56).background(soft, in: RoundedRectangle(cornerRadius: 14))
                    .accessibilityLabel(selected == nil ? "12 位配对码或 9 位匹配码" : "12 位直连码").onAppear { editing = true }
                    .onChange(of: entry) { value in
                        error = ""
                        if value.count > 2049 { entry = String(value.prefix(2049)) }
                    }
                PasteButton(payloadType: String.self) { values in
                    guard values.count == 1, let value = values.first,
                          selected == nil ? ((try? Invite(value)) != nil || Invite.matchCode(value) != nil)
                              : (try? Invite(value))?.code.count == 12 else {
                        error = selected == nil ? "没有找到配对邀请。请在电脑上点「复制邀请」。" : "请复制这台电脑的 12 位直连码。"
                        return
                    }
                    entry = value.trimmingCharacters(in: .whitespacesAndNewlines)
                    error = ""
                }.labelStyle(.titleOnly).tint(ink).frame(minWidth: 48, minHeight: 48).accessibilityLabel(selected == nil ? "粘贴邀请" : "粘贴配对码")
            }
        }
        if selected == nil && Invite.matchCode(entry) != nil {
            if let root = Self.defaultRelay {
                if !custom { Text("默认中继 · " + String(root.dropFirst(8))).font(.footnote) }
                Toggle("使用自建中继", isOn: $custom).frame(minHeight: 44).onChange(of: custom) { _ in error = "" }
            }
            if custom || Self.defaultRelay == nil {
                Text(custom ? "填写电脑上的中继地址。无需注册密钥。" :
                    "此版本没有默认中继。可粘贴电脑复制的完整邀请，或在下方填写自建中继地址。").font(.footnote)
                TextField("中继 HTTPS 地址", text: $relay)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .foregroundStyle(ink).padding(.horizontal, 10).frame(minHeight: 54)
                    .background(soft, in: RoundedRectangle(cornerRadius: 14))
                    .submitLabel(.go).onSubmit { submit(entry) }.onChange(of: relay) { _ in error = "" }
            }
        } else if let parsed {
            Text("跨网邀请 · " + String(parsed.origin.absoluteString.dropFirst(8))).font(.footnote)
        } else if envelope {
            Text("邀请不完整，请重新复制。").font(.footnote)
        }
        feedback
        action("请求配对", primary: true) { submit(entry) }

    }

    @ViewBuilder private var feedback: some View {
        if !error.isEmpty { Text(error).foregroundStyle(.red).accessibilityLabel("配对失败，" + error) }
        Color.clear.frame(height: 4)
    }

    @ViewBuilder private var confirmation: some View {
        let loading = pairingStep == nil
        let verifying = pairingStep == .verifying
        title(loading ? "正在连接电脑…" : (verifying ? "正在连接工作台…" : "在电脑上确认"), size: 25)
        if loading { ProgressView() }
        else {
            Text([name, link?.rawValue ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.footnote)
            if verifying {
                ProgressView()
            } else if pairingStep == .computer {
                Text("无需输码。请到这台电脑的「设备配对」核对手机名称，点「允许配对」。")
            } else {
                Text("在自己的电脑上输入下方数字，点「允许配对」。")
                Text(String(digits.prefix(4)) + "  " + String(digits.suffix(4)))
                    .font(.system(size: 32, weight: .bold, design: .monospaced)).foregroundStyle(ink)
                    .accessibilityLabel(digits.map(String.init).joined(separator: " ")).privacySensitive()
            }
            HStack {
                Text("剩余")
                Text(timerInterval: deadline.addingTimeInterval(-120)...deadline, countsDown: true, showsHours: false)
                    .monospacedDigit().fixedSize()
            }.font(.footnote)
            Text(reconnecting ? "连接暂时中断，正在重连。无需重新扫码。" : (verifying ? "正在验证连接…" : "等待电脑允许配对")).font(.footnote)
        }
        action("取消配对", plain: true) { stop() }
    }

    private func title(_ text: String, size: CGFloat) -> some View {
        Text(text).font(.system(size: size, weight: .bold)).foregroundStyle(ink).accessibilityAddTraits(.isHeader)
    }

    private func action(_ text: String, primary: Bool = false, plain: Bool = false,
                        perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Text(text).font(.system(size: 16, weight: .medium))
                .frame(maxWidth: .infinity, minHeight: 54).foregroundStyle(primary ? paper : ink)
                .background(primary ? ink : plain ? .clear : soft, in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain)
    }

    private func stop() {
        job?.cancel()
        job = nil
        if let current = attempt { Task { await current.cancel() } }
        attempt = nil
        digits = ""
        pairingStep = nil
        name = ""
        link = nil
        reconnecting = false
    }

    private func submit(_ text: String, qr: Bool = false) {
        guard attempt == nil else { return }
        editing = false
        error = ""
        if let selected {
            guard let code = try? Invite(text), code.code.count == 12 else {
                error = "请输入所选电脑显示的 12 位直连码。"
                return
            }
            guard selected.accepts(code) else {
                error = "配对码与所选 Hub 或线路不符。请核对电脑和网络，或返回重选。"
                return
            }
            start(code)
            return
        }
        do { start(try Invite(text, qr: qr, relay: address)) }
        catch {
            let raw = text.filter { !$0.isWhitespace }
            if qr { self.error = "请扫描电脑工作台显示的配对码，下载页二维码只能用来安装。" }
            else if Invite.matchCode(text) != nil { self.error = "请粘贴完整跨网邀请，或核对中继的 HTTPS 根地址。" }
            else if raw.count == 8 && raw.allSatisfy(\.isNumber) {
                self.error = "8 位确认数字要在电脑上输入。请在这里填写电脑生成的配对码。"
            } else { self.error = error.localizedDescription }
        }
    }

    private func start(_ invite: Invite) {
        guard attempt == nil else { return }
        error = ""
        retry = nil
        do {
            let request = try Enrollment(invite: invite, deviceName: UIDevice.current.model)
            attempt = request
            job = Task { @MainActor in
                do {
                    let code = try await request.begin()
                    let seconds = await request.remaining
                    let route = await request.selected
                    let step = await request.confirmation
                    guard !Task.isCancelled, attempt === request else { return }
                    pairingStep = step
                    digits = code.digits
                    name = code.name
                    link = route
                    deadline = Date().addingTimeInterval(TimeInterval(seconds))
                    let clock = ContinuousClock()
                    let until = clock.now + .seconds(seconds)
                    var immediately = step == .verifying
                    while clock.now < until {
                        if !immediately { try await clock.sleep(until: min(until, clock.now + .milliseconds(1200))) }
                        immediately = false
                        try Task.checkCancellation()
                        let result: Hub?
                        do { result = try await request.poll() }
                        catch PhoneError.network {
                            guard !Task.isCancelled, attempt === request else { return }
                            reconnecting = true
                            continue
                        }
                        guard !Task.isCancelled, attempt === request else { return }
                        reconnecting = false
                        if let hub = result {
                            try save(hub)
                            attempt = nil
                            return
                        }
                    }
                    throw PhoneError.cancelled
                } catch {
                    guard !Task.isCancelled, attempt === request else { return }
                    let failure = error as? PhoneError ?? .network
                    if invite.personal && [PhoneError.network, .identity, .expired].contains(failure) {
                        self.error = "电脑未能核实同账号设备。请检查 Tailscale，重新选择或改用配对码。"
                    } else if failure == .network {
                        if !manual { retry = invite }
                        self.error = invite.code.count == 9 ?
                            "未连上电脑。请确认电脑的中继在线、邀请未过期，再试一次。" :
                            "未连上电脑。请连接同一网络，或在电脑选「跨网连接」重新扫码。"
                    } else { self.error = failure.localizedDescription }
                    stop()
                }
            }
        } catch { self.error = error.localizedDescription }
    }
}

/// Keep the welcome screen independent of the workbench and its credentials.
struct UpdateButton: View {
    @State private var showing = false
    private let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未知"
    private let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""

    var body: some View {
        Button { showing = true } label: {
            Text("检查更新 · " + version)
                .frame(minHeight: 44).contentShape(Rectangle())
        }
            .accessibilityLabel("检查更新")
            .accessibilityValue(version)
            .sheet(isPresented: $showing) {
                SourceUpdateView(version: version, build: build)
            }
    }
}

private struct SourceUpdateView: View {
    let version: String
    let build: String
    @Environment(\.dismiss) private var dismiss
    @State private var message = ""
    @State private var failed = false
    @State private var check = 0

    var body: some View {
        NavigationStack {
            GeometryReader { bounds in
                ScrollView {
                    VStack(spacing: 18) {
                        Text("小刺 Moki · " + version + " (" + build + ")").font(.title3.bold())
                        if message.isEmpty {
                            ProgressView("正在检查 iOS 源码版本…")
                        } else {
                            Text(message)
                        }
                        if failed {
                            Button("重试") { check += 1 }.buttonStyle(.borderedProminent)
                        }
                        Text("请在 Mac 上获取新版源码，使用原签名和应用标识，从 Xcode 重新安装到这台设备。")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    .multilineTextAlignment(.center).padding(24)
                    .frame(maxWidth: .infinity, minHeight: bounds.size.height)
                }
            }
            .navigationTitle("检查更新").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("关闭") { dismiss() } } }
            .task(id: check) {
                failed = false
                message = ""
                do {
                    let current = try SourceVersion(version, build: build)
                    let project = URL(string: "https://api.github.com/repositories/1462523931/contents/ios/LifeAgent.xcodeproj/project.pbxproj?ref=main")!
                    let latest = try await SourceVersion.latest(project: project)
                    try Task.checkCancellation()
                    if latest == current {
                        message = "当前版本号与主线源码一致。"
                    } else {
                        let label = latest.version + " (" + String(latest.build) + ")"
                        message = latest > current ? "发现新版源码 " + label : "主线源码版本为 " + label + "，当前版本更高。"
                    }
                } catch {
                    guard !Task.isCancelled else { return }
                    message = "无法获取源码版本。请检查网络后重试。"
                    failed = true
                }
            }
        }
    }
}

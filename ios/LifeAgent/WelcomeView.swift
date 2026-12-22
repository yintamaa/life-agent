import LifeCore
import SwiftUI

extension Color {
    init(rgb: Int) {
        self.init(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

struct WelcomeView: View {
    let save: (Hub) throws -> Void
    let cancel: (() -> Void)?
    @Environment(\.colorScheme) private var scheme
    @State private var manual = false
    @State private var entry = ""
    @State private var relay = ""
    private var needsRelay: Bool {
        let value = entry.replacingOccurrences(of: " ", with: "")
        return value.count == 9 && value.utf8.allSatisfy { (48...57).contains($0) }
    }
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
                    if !manual && attempt == nil {
                        Image(dark ? "sunset_night" : "sunset").resizable().scaledToFill()
                            .frame(width: bounds.size.width, height: min(bounds.size.width * 5 / 8, bounds.size.height < 600 ? 130 : 280))
                            .clipped().accessibilityHidden(true)
                    }
                    Spacer(minLength: 12)
                    VStack(spacing: 10) {
                        if attempt != nil {
                            confirmation
                        } else if manual {
                            title("输入 Hub 配对码", size: 25)
                            Text("输入电脑「设备配对」的 12 位配对码，或 9 位匹配码和中继地址。")
                            TextField("12 位配对码或 9 位匹配码", text: $entry)
                                .font(.system(size: 22, design: .monospaced))
                                .keyboardType(.asciiCapable).textInputAutocapitalization(.characters)
                                .autocorrectionDisabled().focused($editing).foregroundStyle(ink)
                                .submitLabel(.go).onSubmit { submit(entry) }
                                .frame(minHeight: 60).background(soft, in: RoundedRectangle(cornerRadius: 14))
                                .accessibilityLabel("12 位配对码或 9 位匹配码").onAppear { editing = true }
                            if needsRelay {
                                TextField("中继 HTTPS 地址", text: $relay)
                                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                                    .foregroundStyle(ink).padding(.horizontal, 10).frame(minHeight: 54)
                                    .background(soft, in: RoundedRectangle(cornerRadius: 14))
                                    .submitLabel(.go).onSubmit { submit(entry) }
                                Text("地址见电脑「设备配对」。无需填写注册密钥。").font(.footnote)
                            }
                            feedback
                            action("请求配对", primary: true) { submit(entry) }
                            action("返回", plain: true) { manual = false; error = "" }
                        } else {
                            title(cancel == nil ? "你好，我是小刺" : "重新配对", size: 28)
                            Text("在电脑打开「设备配对」生成配对码。\n自动尝试局域网、Tailscale 和已配置的公网中继。").lineSpacing(3)
                            if cancel != nil { Text("配对成功后切换工作台。").font(.footnote) }
                            feedback
                            action("扫码连接", primary: true) { error = ""; scanning = true }
                            action("输入 Hub 配对码") { error = ""; manual = true }
                            UpdateButton().buttonStyle(.plain).foregroundStyle(ink)
                            if let cancel { action("保留当前连接", plain: true, perform: cancel) }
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
                else { manual = true; error = "无需相机权限，直接输入电脑显示的配对码即可。" }
            }
        }
        .onDisappear { if !scanning { stop() } }
    }

    @ViewBuilder private var feedback: some View {
        if !error.isEmpty { Text(error).foregroundStyle(.red).accessibilityLabel("配对失败，" + error) }
        Color.clear.frame(height: 4)
    }

    @ViewBuilder private var confirmation: some View {
        title(digits.isEmpty ? "正在连接电脑…" : "在电脑上确认", size: 25)
        if digits.isEmpty { ProgressView() }
        else {
            Text("在电脑的配对请求里输入下方数字。只在自己的电脑上确认。")
            if !name.isEmpty { Text(name).font(.footnote) }
            Text(String(digits.prefix(4)) + "  " + String(digits.suffix(4)))
                .font(.system(size: 32, weight: .bold, design: .monospaced)).foregroundStyle(ink)
                .accessibilityLabel(digits.map(String.init).joined(separator: " ")).privacySensitive()
            Text("确认后自动进入工作台").font(.footnote)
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
        name = ""
    }

    private func submit(_ text: String, qr: Bool = false) {
        guard attempt == nil else { return }
        editing = false
        error = ""
        do {
            let request = try Enrollment(invite: Invite(text, qr: qr, relay: relay), deviceName: UIDevice.current.model)
            attempt = request
            job = Task { @MainActor in
                do {
                    let code = try await request.begin()
                    guard !Task.isCancelled, attempt === request else { return }
                    digits = code.digits
                    name = code.name
                    let clock = ContinuousClock()
                    let deadline = clock.now + .seconds(120)
                    while clock.now < deadline {
                        try await Task.sleep(for: .milliseconds(1200))
                        if let hub = try await request.poll() {
                            guard !Task.isCancelled, attempt === request else { return }
                            try save(hub)
                            attempt = nil
                            return
                        }
                    }
                    throw PhoneError.cancelled
                } catch {
                    guard !Task.isCancelled, attempt === request else { return }
                    self.error = (error as? PhoneError ?? .network).localizedDescription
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
                    let project = URL(string: "https://raw.githubusercontent.com/yintamaa/life-agent/main/ios/LifeAgent.xcodeproj/project.pbxproj")!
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

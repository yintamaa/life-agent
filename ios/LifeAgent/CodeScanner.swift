import AVFoundation
import SwiftUI

struct CodeScanner: View {
    let finish: (String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var permission = false
    @State private var completed = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if permission {
                Camera { code in complete(code) }.ignoresSafeArea()
                RoundedRectangle(cornerRadius: 22).stroke(.white, lineWidth: 3)
                    .aspectRatio(1, contentMode: .fit).padding(44).accessibilityHidden(true)
            }
            VStack {
                Button("取消") { completed = true; dismiss() }.padding().frame(maxWidth: .infinity, alignment: .leading)
                Spacer()
                Text("请扫描电脑工作台显示的配对码")
                Button("输入 Hub 配对码") { complete(nil) }.padding()
            }.foregroundStyle(.white).shadow(radius: 4)
        }
        .task {
            let allowed = await AVCaptureDevice.requestAccess(for: .video)
            guard !Task.isCancelled, !completed else { return }
            if allowed { permission = true } else { complete(nil) }
        }
    }

    private func complete(_ value: String?) {
        guard !completed else { return }
        completed = true
        finish(value)
    }
}

private struct Camera: UIViewControllerRepresentable {
    let receive: (String?) -> Void
    func makeUIViewController(context: Context) -> Controller {
        let controller = Controller()
        controller.receive = receive
        return controller
    }
    func updateUIViewController(_ uiViewController: Controller, context: Context) {}

    final class Controller: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var receive: ((String?) -> Void)?
        private let session = AVCaptureSession()
        private let queue = DispatchQueue(label: "life.camera")
        private lazy var preview = AVCaptureVideoPreviewLayer(session: session)

        override func viewDidLoad() {
            super.viewDidLoad()
            let output = AVCaptureMetadataOutput()
            guard let camera = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: camera),
                  session.canAddInput(input), session.canAddOutput(output) else {
                DispatchQueue.main.async { [weak self] in self?.receive?(nil) }
                return
            }
            session.addInput(input)
            session.addOutput(output)
            guard output.availableMetadataObjectTypes.contains(.qr) else {
                DispatchQueue.main.async { [weak self] in self?.receive?(nil) }
                return
            }
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]
            preview.videoGravity = .resizeAspectFill
            view.layer.addSublayer(preview)
            queue.async { [session] in session.startRunning() }
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            preview.frame = view.bounds
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            receive = nil
            queue.async { [session] in session.stopRunning() }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                            from connection: AVCaptureConnection) {
            guard let code = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
            receive?(code)
            receive = nil
        }
    }
}

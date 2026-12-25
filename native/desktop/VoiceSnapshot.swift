import AppKit
@preconcurrency import ScreenCaptureKit
import WebKit
import CoreImage

// User-selected window or display only. A snapshot is always one-shot.
// A separate, explicit call preview keeps just the most recent frame in memory
// while the visible voice view requests it. Neither path captures audio.
@MainActor
final class VoiceSnapshot: NSObject, SCContentSharingPickerObserver {
    private var preview = false
    private var stream: SCStream?
    private var lastFrame: String?
    private var lastRequest = Date.distantPast
    private let frames = DispatchQueue(label: "local.soulstack.voice.preview", qos: .userInitiated)
    var active: Bool { request != nil }
    private var reply: ((Any?, String?) -> Void)?
    private var request: String?
    private var timeout: Task<Void, Never>?
    private var capturing = false
    private let picker = SCContentSharingPicker.shared

    func begin(_ id: String, preview: Bool, replyHandler: @escaping (Any?, String?) -> Void) {
        guard request == nil else {
            replyHandler(nil, "请先完成当前窗口选择。")
            return
        }
        self.preview = preview
        request = id
        reply = replyHandler
        var options = SCContentSharingPickerConfiguration()
        options.allowedPickerModes = [.singleWindow, .singleDisplay]
        picker.defaultConfiguration = options
        picker.add(self)
        picker.isActive = true
        picker.present()
        timeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 90_000_000_000)
            if !Task.isCancelled { self?.cancel(id) }
        }
    }

    func frame(_ id: String) -> String? {
        guard request == id, stream != nil, preview, reply == nil else { return nil }
        lastRequest = Date()
        return lastFrame
    }

    private func accept(_ image: String, for source: SCStream) {
        guard stream === source, let id = request else { return }
        lastFrame = image
        guard let first = reply else { return }
        reply = nil
        lastRequest = Date()
        timeout?.cancel()
        // Release capture even if the renderer crashes or stops polling.
        timeout = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard !Task.isCancelled, let self, self.request == id else { return }
                if Date().timeIntervalSince(self.lastRequest) > 7 {
                    self.cancel(id)
                    return
                }
            }
        }
        first(image, nil)
    }

    func cancel(_ id: String? = nil) {
        guard let request, id == nil || id == request else { return }
        finish(nil, nil)
    }

    private func finish(_ data: String?, _ error: String?) {
        let previous = stream
        stream = nil
        lastFrame = nil
        preview = false
        previous?.stopCapture { _ in }
        let completion = reply
        timeout?.cancel()
        timeout = nil
        reply = nil
        request = nil
        capturing = false
        picker.remove(self)
        picker.isActive = false
        completion?(data, error)
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        Task { @MainActor in self.cancel() }
    }

    nonisolated func contentSharingPickerStartDidFailWithError(_ error: Error) {
        Task { @MainActor in
            if self.request != nil { self.finish(nil, "无法打开屏幕选择器，请改用本机图片。") }
        }
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        Task { @MainActor [self] in
            // A change via the system menu must be previewed again.
            if let stream, self.stream === stream { self.cancel(); return }
            guard stream == nil, let id = self.request, !self.capturing else { return }
            self.capturing = true
            let options = SCStreamConfiguration()
            let size = filter.contentRect.size
            guard size.width > 0, size.height > 0 else {
                self.finish(nil, "没有可用的画面。")
                return
            }
            let scale = min(CGFloat(filter.pointPixelScale), 1600 / max(size.width, size.height))
            options.width = max(2, Int(size.width * scale))
            options.height = max(2, Int(size.height * scale))
            options.capturesAudio = false
            options.showsCursor = false
            do {
                if self.preview {
                    options.minimumFrameInterval = CMTime(value: 1, timescale: 2)
                    options.queueDepth = 3
                    let session = SCStream(filter: filter, configuration: options, delegate: self)
                    try session.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.frames)
                    self.stream = session
                    self.timeout?.cancel()
                    self.timeout = Task { [weak self] in
                        try? await Task.sleep(nanoseconds: 12_000_000_000)
                        if !Task.isCancelled { self?.cancel(id) }
                    }
                    try await session.startCapture()
                    if self.request != id { try? await session.stopCapture() }
                    return
                }
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: options)
                guard id == self.request else { return }
                let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.87])
                self.finish(jpeg?.base64EncodedString(), jpeg == nil ? "画面处理失败。" : nil)
            } catch {
                if id == self.request { self.finish(nil, "无法读取选中的画面，请检查系统权限或选择本机图片。") }
            }
        }
    }
}

extension VoiceSnapshot: SCStreamDelegate, SCStreamOutput {
    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        Task { @MainActor in
            if self.stream === stream { self.finish(nil, "屏幕共享已结束。") }
        }
    }

    nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid,
              let info = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let code = info.first?[.status] as? Int, let status = SCFrameStatus(rawValue: code)
        else { return }
        switch status {
        case .idle, .started: return
        case .complete: break
        default:
            Task { @MainActor in
                if self.stream === stream { self.cancel() }
            }
            return
        }
        guard let pixels = sampleBuffer.imageBuffer else { return }
        let jpeg = autoreleasepool {
            NSBitmapImageRep(ciImage: CIImage(cvPixelBuffer: pixels))
                .representation(using: .jpeg, properties: [.compressionFactor: 0.84])
        }
        guard let jpeg else { return }
        let image = jpeg.base64EncodedString()
        Task { @MainActor in self.accept(image, for: stream) }
    }
}

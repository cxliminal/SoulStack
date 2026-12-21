import AppKit
import Foundation
import Speech

private struct Input: Decodable {
    let action: String
    let audioPath: String?
    let locale: String?
}

private struct Reply: Encodable {
    let status: String
    let detail: String
    let text: String?
    let onDevice: Bool
    let onDeviceAvailable: Bool

    init(_ status: String, _ detail: String, text: String? = nil, onDevice: Bool = false, onDeviceAvailable: Bool = false) {
        self.status = status
        self.detail = detail
        self.text = text
        self.onDevice = onDevice
        self.onDeviceAvailable = onDeviceAvailable
    }
}

@main
private final class VoiceAgent: NSObject, NSApplicationDelegate {
    static func main() {
        let app = NSApplication.shared
        let agent = VoiceAgent()
        app.delegate = agent
        withExtendedLifetime(agent) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor in
            let data = FileHandle.standardInput.readDataToEndOfFile()
            guard let input = try? JSONDecoder().decode(Input.self, from: data) else {
                writeAndExit(Reply("unavailable", "语音识别输入参数无效。"))
                return
            }
            let reply = await perform(input)
            writeAndExit(reply)
        }
    }

    @MainActor private func writeAndExit(_ reply: Reply) {
        if let encoded = try? JSONEncoder().encode(reply) {
            FileHandle.standardOutput.write(encoded)
        }
        NSApp.terminate(nil)
    }

    @MainActor private func perform(_ input: Input) async -> Reply {
        let localeId = (input.locale == "en-US") ? "en-US" : "zh-CN"
        let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId))
        let onDeviceAvail = recognizer?.supportsOnDeviceRecognition ?? false

        var auth = SFSpeechRecognizer.authorizationStatus()
        if input.action == "request" && auth == .notDetermined {
            // Bring helper forward briefly so the macOS TCC sheet is visible above Chrome.
            NSApp.activate(ignoringOtherApps: true)
            auth = await withCheckedContinuation { cont in
                SFSpeechRecognizer.requestAuthorization { status in
                    cont.resume(returning: status)
                }
            }
        }

        switch auth {
        case .notDetermined:
            return Reply("unknown", "尚未授权 Soul Stack 使用 macOS 语音识别。", onDeviceAvailable: onDeviceAvail)
        case .denied:
            return Reply("denied", "请在「系统设置 → 隐私与安全性 → 语音识别」中允许 Soul Stack 语音识别。", onDeviceAvailable: onDeviceAvail)
        case .restricted:
            return Reply("denied", "当前设备限制了语音识别功能。", onDeviceAvailable: onDeviceAvail)
        case .authorized:
            break
        @unknown default:
            return Reply("unavailable", "无法识别语音识别授权状态。", onDeviceAvailable: onDeviceAvail)
        }

        if input.action != "transcribe" {
            let detail = onDeviceAvail
                ? "已授权 macOS 语音识别，且当前语言支持完全离线识别。"
                : "已授权 macOS 语音识别（若需离线中文包，可在系统设置 → 键盘 → 听写中开启中文）。"
            return Reply("granted", detail, onDeviceAvailable: onDeviceAvail)
        }

        guard let recognizer, recognizer.isAvailable else {
            return Reply("unavailable", "本机 Apple 语音识别引擎当前不可用。", onDeviceAvailable: onDeviceAvail)
        }
        guard let rawPath = input.audioPath, !rawPath.isEmpty else {
            return Reply("unavailable", "缺少待识别的音频文件。", onDeviceAvailable: onDeviceAvail)
        }
        let audioURL = URL(fileURLWithPath: rawPath)
        let req = SFSpeechURLRecognitionRequest(url: audioURL)
        req.shouldReportPartialResults = false
        req.addsPunctuation = true
        let useOnDevice = onDeviceAvail
        if useOnDevice {
            req.requiresOnDeviceRecognition = true
        }

        return await withCheckedContinuation { cont in
            let lock = NSLock()
            var finished = false
            var task: SFSpeechRecognitionTask?

            let complete: (Reply) -> Void = { reply in
                lock.lock()
                if finished {
                    lock.unlock()
                    return
                }
                finished = true
                lock.unlock()
                cont.resume(returning: reply)
            }

            // 18-second internal watchdog so process never hangs until Node SIGKILL.
            DispatchQueue.main.asyncAfter(deadline: .now() + 18.0) {
                task?.cancel()
                complete(Reply("timeout", "本机语音识别超时，请缩短单句时长或重试。", onDevice: useOnDevice, onDeviceAvailable: onDeviceAvail))
            }

            task = recognizer.recognitionTask(with: req) { result, error in
                if let err = error as NSError? {
                    // Apple Speech reports code 1110 / 203 for silence / no speech detected -> return empty text cleanly.
                    if err.domain == "kAFAssistantErrorDomain" && (err.code == 1110 || err.code == 203 || err.code == 216) {
                        complete(Reply("ok", "未检测到清晰语音。", text: "", onDevice: useOnDevice, onDeviceAvailable: onDeviceAvail))
                        return
                    }
                    complete(Reply("unavailable", "语音识别失败：\(err.localizedDescription)", onDevice: useOnDevice, onDeviceAvailable: onDeviceAvail))
                    return
                }
                guard let result, result.isFinal else { return }
                let transcript = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                complete(Reply("ok", "识别完成", text: transcript, onDevice: useOnDevice, onDeviceAvailable: onDeviceAvail))
            }
        }
    }
}

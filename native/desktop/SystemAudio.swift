import AppKit
import CoreAudio
import WebKit

// Only carries the selected meeting's audio, never pixels. WebKit receives
// mono PCM in short packets. No files are created in the native layer.
private final class TapPackets: @unchecked Sendable {
    private var samples = Data()
    let packetBytes: Int
    let deliver: @Sendable (Data) -> Void

    init(rate: Double, deliver: @escaping @Sendable (Data) -> Void) {
        packetBytes = Int(rate * 0.06) * MemoryLayout<Float>.size
        self.deliver = deliver
    }

    func discard() { samples.removeAll(keepingCapacity: true) }

    // Called on the tap's serial I/O queue.
    func append(_ buffers: UnsafePointer<AudioBufferList>) {
        let buffer = buffers.pointee.mBuffers
        guard let pointer = buffer.mData, buffer.mNumberChannels == 1, buffer.mDataByteSize > 0 else { return }
        samples.append(pointer.assumingMemoryBound(to: UInt8.self), count: Int(buffer.mDataByteSize))
        if samples.count >= packetBytes {
            let batch = samples
            samples = Data()
            deliver(batch)
        }
    }
}

@MainActor
final class SystemAudio {
    private var tap: AudioObjectID = 0
    private var device: AudioDeviceID = 0
    private var procedure: AudioDeviceIOProcID?
    private var token: String?
    private var paused = false
    private var pending: TapPackets?
    private let queue = DispatchQueue(label: "local.soulstack.meeting.audio", qos: .userInitiated)
    var active: Bool { token != nil }

    func setPaused(_ value: Bool, id: String) throws {
        guard token == id, let procedure else { throw CaptureError.unavailable }
        guard paused != value else { return }
        if value {
            guard AudioDeviceStop(device, procedure) == noErr else {
                stop(id)
                throw CaptureError.unavailable
            }
            // Discard the partial packet as well as stopping capture.
            if let pending { queue.sync { pending.discard() } }
        } else if AudioDeviceStart(device, procedure) != noErr {
            stop(id)
            throw CaptureError.unavailable
        }
        paused = value
    }

    func stop(_ id: String? = nil) {
        if let id, token != id { return }
        token = nil
        if let procedure {
            if !paused { AudioDeviceStop(device, procedure) }
            AudioDeviceDestroyIOProcID(device, procedure)
            self.procedure = nil
        }
        paused = false
        pending = nil
        if device != 0 {
            AudioHardwareDestroyAggregateDevice(device)
            device = 0
        }
        if tap != 0 {
            AudioHardwareDestroyProcessTap(tap)
            tap = 0
        }
    }

    func start(_ id: String, in web: WKWebView) throws {
        guard !active else { throw CaptureError.busy }
        var ownID = AudioObjectID(0)
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
            mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var pid = getpid()
        _ = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address,
            UInt32(MemoryLayout<pid_t>.size), &pid, &size, &ownID)
        let description = CATapDescription(monoGlobalTapButExcludeProcesses: ownID == 0 ? [] : [ownID])
        description.name = "SoulStack 会议 · 系统声音"
        description.isPrivate = true
        description.muteBehavior = .unmuted
        description.uuid = UUID()
        guard AudioHardwareCreateProcessTap(description, &tap) == noErr else {
            throw CaptureError.unavailable
        }
        defer { if !active { stop() } }

        var format = AudioStreamBasicDescription()
        address.mSelector = kAudioTapPropertyFormat
        size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard AudioObjectGetPropertyData(tap, &address, 0, nil, &size, &format) == noErr,
            format.mFormatID == kAudioFormatLinearPCM, format.mBitsPerChannel == 32,
            format.mFormatFlags & kAudioFormatFlagIsFloat != 0, format.mChannelsPerFrame == 1,
            format.mSampleRate >= 8000 && format.mSampleRate <= 192000 else {
            throw CaptureError.format
        }
        let config: [String: Any] = [
            kAudioAggregateDeviceNameKey: "SoulStack 会议",
            kAudioAggregateDeviceUIDKey: "local.soulstack.tap." + id,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapUIDKey: description.uuid.uuidString,
                kAudioSubTapDriftCompensationKey: true
            ] as [String: Any]]
        ]
        guard AudioHardwareCreateAggregateDevice(config as CFDictionary, &device) == noErr else {
            throw CaptureError.unavailable
        }
        let rate = format.mSampleRate
        let packets = TapPackets(rate: rate) { [weak self, weak web] batch in
            DispatchQueue.main.async {
                guard let self, self.token == id, !self.paused, let web else { return }
                let script = """
                window.dispatchEvent(new CustomEvent("soulstack:meeting-audio",{detail:{id, pcm, rate}}))
                """
                web.callAsyncJavaScript(script, arguments: ["id":id, "pcm":batch.base64EncodedString(), "rate":rate],
                    in: nil, in: .page, completionHandler: nil)
            }
        }
        let status = AudioDeviceCreateIOProcIDWithBlock(&procedure, device, queue) { _, data, _, _, _ in
            packets.append(data)
        }
        guard status == noErr, let procedure, AudioDeviceStart(device, procedure) == noErr else {
            throw CaptureError.unavailable
        }
        pending = packets
        token = id
    }

    enum CaptureError: LocalizedError {
        case busy, unavailable, format
        var errorDescription: String? {
            switch self {
            case .busy: return "已有会议正在录制系统声音。"
            case .unavailable: return "无法获取系统声音。请检查 macOS 系统设置中的屏幕与系统音频录制权限，或改用麦克风。"
            case .format: return "当前输出设备的音频格式暂不支持，请切换至内置扬声器或耳机。"
            }
        }
    }
}

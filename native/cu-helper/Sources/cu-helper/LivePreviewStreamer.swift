import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct LivePreviewConfig: Equatable, Sendable {
    var enabled: Bool = false
    var intervalMs: Int = 180
    var maxWidth: Int = 560
    var jpegQuality: Double = 0.62

    static let minIntervalMs = 80
    static let maxIntervalMs = 1_000
    static let minMaxWidth = 160
    static let maxMaxWidth = 1_280
    static let minJpegQuality = 0.3
    static let maxJpegQuality = 0.9

    static func normalized(
        enabled: Bool,
        intervalMs: Int? = nil,
        maxWidth: Int? = nil,
        jpegQuality: Double? = nil
    ) -> LivePreviewConfig {
        let clampedInterval = min(
            maxIntervalMs,
            max(minIntervalMs, intervalMs ?? 180)
        )
        let clampedWidth = min(
            maxMaxWidth,
            max(minMaxWidth, maxWidth ?? 560)
        )
        let rawQuality = jpegQuality ?? 0.62
        let clampedQuality = rawQuality.isFinite
            ? min(maxJpegQuality, max(minJpegQuality, rawQuality))
            : 0.62
        return LivePreviewConfig(
            enabled: enabled,
            intervalMs: clampedInterval,
            maxWidth: clampedWidth,
            jpegQuality: clampedQuality
        )
    }
}

struct LivePreviewNormalizedCursor: Equatable, Sendable {
    let x: Double
    let y: Double
}

struct EncodedLivePreviewFrame: Equatable, Sendable {
    let base64: String
    let width: Int
    let height: Int
    let mimeType: String
}

enum LivePreviewEncoder {
    /// Downscale a BGRA `WindowCaptureStreamFrame` into a compact JPEG payload.
    /// Runs completely off the main actor; returns nil on malformed buffers.
    static func encodeJPEG(
        frame: WindowCaptureStreamFrame,
        maxWidth: Int,
        quality: Double
    ) -> EncodedLivePreviewFrame? {
        guard frame.width > 0,
              frame.height > 0,
              frame.bytesPerRow >= frame.width * 4,
              frame.bytes.count >= frame.bytesPerRow * frame.height else {
            return nil
        }

        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue
            | CGImageAlphaInfo.premultipliedFirst.rawValue

        guard let provider = CGDataProvider(data: frame.bytes as CFData),
              let sourceImage = CGImage(
                  width: frame.width,
                  height: frame.height,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: frame.bytesPerRow,
                  space: colorSpace,
                  bitmapInfo: CGBitmapInfo(rawValue: bitmapInfo),
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              ) else {
            return nil
        }

        let targetWidth: Int
        let targetHeight: Int
        if frame.width > maxWidth, maxWidth > 0 {
            let scale = Double(maxWidth) / Double(frame.width)
            targetWidth = max(1, maxWidth)
            targetHeight = max(1, Int((Double(frame.height) * scale).rounded()))
        } else {
            targetWidth = frame.width
            targetHeight = frame.height
        }

        let outputImage: CGImage
        if targetWidth != frame.width || targetHeight != frame.height {
            guard let ctx = CGContext(
                data: nil,
                width: targetWidth,
                height: targetHeight,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: colorSpace,
                bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue
                    | CGImageAlphaInfo.noneSkipFirst.rawValue
            ) else {
                return nil
            }
            ctx.interpolationQuality = .medium
            ctx.draw(sourceImage, in: CGRect(x: 0, y: 0, width: targetWidth, height: targetHeight))
            guard let scaled = ctx.makeImage() else { return nil }
            outputImage = scaled
        } else {
            outputImage = sourceImage
        }

        let mutableData = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(
            mutableData,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            return nil
        }
        let options: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: quality,
        ]
        CGImageDestinationAddImage(dest, outputImage, options as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }

        return EncodedLivePreviewFrame(
            base64: (mutableData as Data).base64EncodedString(),
            width: targetWidth,
            height: targetHeight,
            mimeType: "image/jpeg"
        )
    }

    /// Map a logical screen point into normalized `[0, 1]` target window coordinates.
    static func normalizeCursor(
        position: CGPoint,
        target: WindowCaptureStreamTarget
    ) -> LivePreviewNormalizedCursor? {
        guard target.pointWidth > 0,
              target.pointHeight > 0,
              position.x.isFinite,
              position.y.isFinite else {
            return nil
        }
        let relX = (Double(position.x) - target.originX) / target.pointWidth
        let relY = (Double(position.y) - target.originY) / target.pointHeight
        guard relX >= 0, relX <= 1, relY >= 0, relY <= 1 else {
            return nil
        }
        return LivePreviewNormalizedCursor(x: relX, y: relY)
    }
}

/// Throttled live-preview frame publisher owned by `Daemon`.
///
/// Piggybacks on the daemon's existing ScreenCaptureKit `WindowCaptureStream`
/// mailbox so enabling live preview never starts a second capture stream or
/// triggers additional TCC prompts. Completely inert when `config.enabled` is
/// `false`.
@MainActor
final class LivePreviewStreamer {
    typealias AppMetadataLookup = @MainActor (pid_t) -> (appName: String?, bundleId: String?)
    typealias FrameEncoder = @Sendable (WindowCaptureStreamFrame, Int, Double) async -> EncodedLivePreviewFrame?

    private let snapshotProvider: () -> WindowCapturePreviewSnapshot?
    private let cursorPositionProvider: () -> CGPoint?
    private let appMetadataLookup: AppMetadataLookup
    private let frameEncoder: FrameEncoder
    private var config = LivePreviewConfig()
    private var isTurnActive = false
    private var turnEpoch: UInt64 = 0
    private var activeEncodeEpoch: UInt64?
    private var emitter: ((Data) -> Void)?
    private var loopTask: Task<Void, Never>?
    private var lastSentGeneration: UInt64?
    private var lastSentSequence: UInt64?
    private var lastSentCursor: LivePreviewNormalizedCursor?
    private var emittedAnyFrameInTurn = false

    init(
        snapshotProvider: @escaping () -> WindowCapturePreviewSnapshot?,
        cursorPositionProvider: @escaping () -> CGPoint?,
        appMetadataLookup: @escaping AppMetadataLookup = { pid in
            let app = NSRunningApplication(processIdentifier: pid)
            return (app?.localizedName, app?.bundleIdentifier)
        },
        frameEncoder: @escaping FrameEncoder = { frame, maxWidth, quality in
            await Task.detached(priority: .utility) {
                LivePreviewEncoder.encodeJPEG(
                    frame: frame,
                    maxWidth: maxWidth,
                    quality: quality
                )
            }.value
        }
    ) {
        self.snapshotProvider = snapshotProvider
        self.cursorPositionProvider = cursorPositionProvider
        self.appMetadataLookup = appMetadataLookup
        self.frameEncoder = frameEncoder
    }

    var isEnabled: Bool { config.enabled }

    func configure(
        _ next: LivePreviewConfig,
        emitter: @escaping (Data) -> Void
    ) {
        let wasEnabled = config.enabled
        config = next
        self.emitter = next.enabled ? emitter : nil
        if !next.enabled {
            turnEpoch &+= 1
            activeEncodeEpoch = nil
            stopLoop()
            resetDedupState()
            if wasEnabled && emittedAnyFrameInTurn {
                emittedAnyFrameInTurn = false
                if let line = encodeStoppedEvent() {
                    emitter(line)
                }
            }
            return
        }
        if isTurnActive {
            restartLoopIfNeeded()
        }
    }

    func beginTurn(emitter: @escaping (Data) -> Void) {
        turnEpoch &+= 1
        activeEncodeEpoch = nil
        isTurnActive = true
        self.emitter = config.enabled ? emitter : nil
        if config.enabled {
            restartLoopIfNeeded()
        }
    }

    func endTurn() {
        turnEpoch &+= 1
        activeEncodeEpoch = nil
        isTurnActive = false
        stopLoop()
        resetDedupState()
        let shouldEmitStopped = config.enabled && emittedAnyFrameInTurn
        emittedAnyFrameInTurn = false
        if shouldEmitStopped, let emitter, let line = encodeStoppedEvent() {
            emitter(line)
        }
    }

    func stop() {
        turnEpoch &+= 1
        activeEncodeEpoch = nil
        isTurnActive = false
        config.enabled = false
        emitter = nil
        emittedAnyFrameInTurn = false
        stopLoop()
        resetDedupState()
    }

    /// Exposed for deterministic tests: runs one poll/dedup/encode cycle.
    func pollOnce() async {
        guard config.enabled, isTurnActive, activeEncodeEpoch != turnEpoch else { return }
        guard let snapshot = snapshotProvider() else { return }

        let normalizedCursor: LivePreviewNormalizedCursor?
        if let cursorPos = cursorPositionProvider() {
            normalizedCursor = LivePreviewEncoder.normalizeCursor(
                position: cursorPos,
                target: snapshot.target
            )
        } else {
            normalizedCursor = nil
        }

        let sameFrame = lastSentGeneration == snapshot.generation
            && lastSentSequence == snapshot.frame.sequence
        let cursorMoved = hasMaterialCursorChange(from: lastSentCursor, to: normalizedCursor)
        if sameFrame && !cursorMoved {
            return
        }

        let meta = appMetadataLookup(snapshot.target.key.pid)
        let maxWidth = config.maxWidth
        let quality = config.jpegQuality
        let frame = snapshot.frame
        let windowID = snapshot.target.key.windowID
        let generation = snapshot.generation
        let sequence = frame.sequence
        let capturedEpoch = turnEpoch

        activeEncodeEpoch = capturedEpoch
        defer {
            if activeEncodeEpoch == capturedEpoch {
                activeEncodeEpoch = nil
            }
        }

        let encoded = await frameEncoder(frame, maxWidth, quality)

        guard config.enabled,
              isTurnActive,
              turnEpoch == capturedEpoch,
              !Task.isCancelled,
              let encoded,
              let emitter else {
            return
        }

        lastSentGeneration = generation
        lastSentSequence = sequence
        lastSentCursor = normalizedCursor
        emittedAnyFrameInTurn = true

        if let line = encodeFrameEvent(
            encoded: encoded,
            sequence: sequence,
            appName: meta.appName,
            bundleId: meta.bundleId,
            windowID: windowID,
            cursor: normalizedCursor
        ) {
            emitter(line)
        }
    }

    private func restartLoopIfNeeded() {
        stopLoop()
        guard config.enabled, isTurnActive else { return }
        let sleepNs = UInt64(config.intervalMs) * 1_000_000
        loopTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self, self.config.enabled, self.isTurnActive else { break }
                await self.pollOnce()
                try? await Task.sleep(nanoseconds: sleepNs)
            }
        }
    }

    private func stopLoop() {
        loopTask?.cancel()
        loopTask = nil
    }

    private func resetDedupState() {
        lastSentGeneration = nil
        lastSentSequence = nil
        lastSentCursor = nil
    }

    private func hasMaterialCursorChange(
        from old: LivePreviewNormalizedCursor?,
        to new: LivePreviewNormalizedCursor?
    ) -> Bool {
        switch (old, new) {
        case (nil, nil):
            return false
        case let (a?, b?):
            return abs(a.x - b.x) >= 0.015 || abs(a.y - b.y) >= 0.015
        default:
            return true
        }
    }

    private func encodeFrameEvent(
        encoded: EncodedLivePreviewFrame,
        sequence: UInt64,
        appName: String?,
        bundleId: String?,
        windowID: CGWindowID,
        cursor: LivePreviewNormalizedCursor?
    ) -> Data? {
        var obj: [String: JSONValue] = [
            "event": .string("preview_frame"),
            "data": .string(encoded.base64),
            "mimeType": .string(encoded.mimeType),
            "width": .int(encoded.width),
            "height": .int(encoded.height),
            "sequence": .int(Int(clamping: sequence)),
            "windowId": .int(Int(windowID)),
        ]
        if let appName, !appName.isEmpty {
            obj["appName"] = .string(appName)
        }
        if let bundleId, !bundleId.isEmpty {
            obj["bundleId"] = .string(bundleId)
        }
        if let cursor {
            obj["cursor"] = .object([
                "x": .double(cursor.x),
                "y": .double(cursor.y),
            ])
        }
        return encodeEventLine(.object(obj))
    }

    private func encodeStoppedEvent() -> Data? {
        encodeEventLine(.object([
            "event": .string("preview_stopped"),
        ]))
    }

    private func encodeEventLine(_ value: JSONValue) -> Data? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = []
        guard var data = try? encoder.encode(value) else { return nil }
        data.append(0x0A)
        return data
    }
}

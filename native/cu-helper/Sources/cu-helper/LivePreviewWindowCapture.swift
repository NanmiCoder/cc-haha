import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
@preconcurrency import ScreenCaptureKit

/// Samples an 8x8 BGRA pixel grid to reject completely transparent/blank frames
/// (`alphaSum == 0`) and sudden >98% alpha drops caused by transient compositor
/// glitches. Caps consecutive drop rejections at 2 so legitimate transitions
/// refresh the baseline and never wedge the preview stream.
final class LivePreviewAlphaGuard: @unchecked Sendable {
    private static let maxConsecutiveDropRejections = 2
    private let lock = NSLock()
    private var previousAlphaSum: Int?
    private var consecutiveDropRejections = 0

    func reset() {
        lock.lock()
        previousAlphaSum = nil
        consecutiveDropRejections = 0
        lock.unlock()
    }

    func shouldAccept(alphaSum: Int) -> Bool {
        guard alphaSum > 0 else { return false }
        lock.lock()
        defer { lock.unlock() }
        if let prev = previousAlphaSum,
           prev > 0,
           Double(alphaSum) < Double(prev) * 0.02 {
            if consecutiveDropRejections < Self.maxConsecutiveDropRejections {
                consecutiveDropRejections += 1
                return false
            }
        }
        consecutiveDropRejections = 0
        previousAlphaSum = alphaSum
        return true
    }

    static func sampleAlphaSum(frame: WindowCaptureStreamFrame) -> Int {
        guard frame.width > 0,
              frame.height > 0,
              frame.bytesPerRow >= frame.width * 4,
              frame.bytes.count >= frame.bytesPerRow * frame.height else {
            return 0
        }
        return frame.bytes.withUnsafeBytes { raw in
            guard let baseAddress = raw.baseAddress else { return 0 }
            let ptr = baseAddress.assumingMemoryBound(to: UInt8.self)
            let sampleCols = min(8, frame.width)
            let sampleRows = min(8, frame.height)
            var sum = 0
            for rowStep in 0..<sampleRows {
                let y = sampleRows == 1 ? 0 : (rowStep * (frame.height - 1)) / (sampleRows - 1)
                let rowOffset = y * frame.bytesPerRow
                for colStep in 0..<sampleCols {
                    let x = sampleCols == 1 ? 0 : (colStep * (frame.width - 1)) / (sampleCols - 1)
                    sum += Int(ptr[rowOffset + x * 4 + 3])
                }
            }
            return sum
        }
    }
}

enum LivePreviewCaptureGeometry {
    /// Compute preview pixel dimensions scaled to fit `maxWidth` while keeping
    /// the target window's aspect ratio.
    static func previewPixelSize(
        pointSize: CGSize,
        backingScale: Double,
        maxWidth: Int
    ) -> (width: Int, height: Int) {
        let safeScale = backingScale.isFinite && backingScale > 0 ? backingScale : 2.0
        let nativeWidth = max(1.0, ceil(Double(pointSize.width) * safeScale))
        let nativeHeight = max(1.0, ceil(Double(pointSize.height) * safeScale))
        if maxWidth > 0, nativeWidth > Double(maxWidth) {
            let ratio = Double(maxWidth) / nativeWidth
            return (
                width: max(1, maxWidth),
                height: max(1, Int((nativeHeight * ratio).rounded()))
            )
        }
        return (
            width: max(1, Int(nativeWidth)),
            height: max(1, Int(nativeHeight))
        )
    }

    /// Configure a damage-driven preview-resolution `SCStream`:
    /// single-window desktop-independent capture (or merged display+popover
    /// crop), shadows excluded, child sharing pills excluded, GPU-scaled to
    /// preview dimensions at the configured cadence (~10fps).
    static func makeDesktopIndependentConfiguration(
        width: Int,
        height: Int,
        intervalMs: Int,
        sourceRect: CGRect? = nil
    ) -> SCStreamConfiguration {
        let config = SCStreamConfiguration()
        config.width = max(1, width)
        config.height = max(1, height)
        if let sourceRect {
            config.sourceRect = sourceRect
        }
        let clampedIntervalMs = max(80, min(1_000, intervalMs))
        config.minimumFrameInterval = CMTime(
            value: Int64(clampedIntervalMs),
            timescale: 1_000
        )
        config.queueDepth = 3
        config.showsCursor = false
        config.capturesAudio = false
        config.shouldBeOpaque = false
        config.scalesToFit = true
        config.preservesAspectRatio = true
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.colorSpaceName = CGColorSpace.sRGB
        config.captureResolution = .best
        config.ignoreShadowsSingleWindow = true
        config.ignoreShadowsDisplay = true
        if #available(macOS 14.2, *) {
            config.includeChildWindows = false
        }
        return config
    }

    /// Render a `CGImage` (for example from an on-demand seed capture) into a
    /// premultiplied-first 32-bit BGRA `WindowCaptureStreamFrame` matching the
    /// exact buffer layout produced by `SCStream`.
    static func makeBGRAFrame(
        from image: CGImage,
        sequence: UInt64,
        receivedUptime: TimeInterval = ProcessInfo.processInfo.systemUptime
    ) -> WindowCaptureStreamFrame? {
        let width = image.width
        let height = image.height
        guard width > 0, height > 0 else { return nil }
        let (bytesPerRow, rowOverflow) = width.multipliedReportingOverflow(by: 4)
        let (byteCount, totalOverflow) = bytesPerRow.multipliedReportingOverflow(by: height)
        guard !rowOverflow, !totalOverflow, byteCount > 0 else { return nil }

        var bytes = Data(count: byteCount)
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue
            | CGImageAlphaInfo.premultipliedFirst.rawValue

        let drew: Bool = bytes.withUnsafeMutableBytes { raw in
            guard let baseAddress = raw.baseAddress,
                  let ctx = CGContext(
                      data: baseAddress,
                      width: width,
                      height: height,
                      bitsPerComponent: 8,
                      bytesPerRow: bytesPerRow,
                      space: colorSpace,
                      bitmapInfo: bitmapInfo
                  ) else {
                return false
            }
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drew else { return nil }

        let frame = WindowCaptureStreamFrame(
            bytes: bytes,
            width: width,
            height: height,
            bytesPerRow: bytesPerRow,
            sequence: sequence,
            receivedUptime: receivedUptime
        )
        return LivePreviewEncoder.isBlankOrTransparent(frame: frame) ? nil : frame
    }
}

@MainActor
protocol LivePreviewWindowStreamSource: AnyObject {
    var targetKey: WindowCaptureStreamKey { get }
    var hasFailed: Bool { get }
    func start() async throws
    func latestFrame() -> WindowCaptureStreamFrame?
    func retire()
}

/// Latest-frame-wins lock-backed sample mailbox for dedicated preview streams.
///
/// Rejects completely transparent/blank frames and transient >98% alpha drops
/// (with automatic baseline recovery after 2 consecutive dark frames). Only
/// keeps the single freshest GPU-scaled preview buffer so slow consumers never
/// build up backlog.
final class LivePreviewStreamMailbox: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private let alphaGuard = LivePreviewAlphaGuard()
    private var accepting = true
    private var failed = false
    private var sequence: UInt64 = 0
    private var frame: WindowCaptureStreamFrame?

    var hasFailed: Bool {
        lock.lock()
        defer { lock.unlock() }
        return failed
    }

    func latestFrame() -> WindowCaptureStreamFrame? {
        lock.lock()
        defer { lock.unlock() }
        return accepting ? frame : nil
    }

    func invalidate() {
        lock.lock()
        accepting = false
        frame = nil
        lock.unlock()
        alphaGuard.reset()
    }

    func ingestCopiedFrame(
        bytes: Data,
        width: Int,
        height: Int,
        bytesPerRow: Int,
        receivedUptime: TimeInterval
    ) {
        let candidate = WindowCaptureStreamFrame(
            bytes: bytes,
            width: width,
            height: height,
            bytesPerRow: bytesPerRow,
            sequence: 0,
            receivedUptime: receivedUptime
        )
        let alphaSum = LivePreviewAlphaGuard.sampleAlphaSum(frame: candidate)
        guard alphaGuard.shouldAccept(alphaSum: alphaSum) else {
            return
        }
        lock.lock()
        guard accepting else {
            lock.unlock()
            return
        }
        sequence &+= 1
        frame = WindowCaptureStreamFrame(
            bytes: bytes,
            width: width,
            height: height,
            bytesPerRow: bytesPerRow,
            sequence: sequence,
            receivedUptime: receivedUptime
        )
        lock.unlock()
    }

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of outputType: SCStreamOutputType
    ) {
        guard outputType == .screen,
              sampleBuffer.isValid,
              sampleBuffer.dataReadiness == .ready,
              let status = Self.frameStatus(sampleBuffer) else {
            return
        }
        if WindowCaptureFrameStatusPolicy.marksFailure(status) {
            markFailed()
            return
        }
        guard WindowCaptureFrameStatusPolicy.accepts(status),
              let pixelBuffer = sampleBuffer.imageBuffer,
              CVPixelBufferGetPixelFormatType(pixelBuffer) == kCVPixelFormatType_32BGRA else {
            return
        }

        let receivedUptime = ProcessInfo.processInfo.systemUptime
        CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
        guard let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else { return }

        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        let (minimumBytesPerRow, rowOverflow) = width.multipliedReportingOverflow(by: 4)
        let (byteCount, overflow) = bytesPerRow.multipliedReportingOverflow(by: height)
        guard width > 0,
              height > 0,
              !rowOverflow,
              bytesPerRow >= minimumBytesPerRow,
              !overflow else {
            return
        }

        let copied = Data(bytes: baseAddress, count: byteCount)
        ingestCopiedFrame(
            bytes: copied,
            width: width,
            height: height,
            bytesPerRow: bytesPerRow,
            receivedUptime: receivedUptime
        )
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        markFailed()
    }

    private func markFailed() {
        lock.lock()
        if accepting {
            failed = true
            frame = nil
        }
        lock.unlock()
    }

    private static func frameStatus(_ sampleBuffer: CMSampleBuffer) -> SCFrameStatus? {
        guard
            let attachments = CMSampleBufferGetSampleAttachmentsArray(
                sampleBuffer,
                createIfNecessary: false
            ) as? [[SCStreamFrameInfo: Any]],
            let rawStatus = attachments.first?[.status] as? Int,
            let status = SCFrameStatus(rawValue: rawStatus)
        else {
            return nil
        }
        return status
    }
}

/// Dedicated ScreenCaptureKit preview stream:
/// - Uses `SCContentFilter(desktopIndependentWindow:)` for single-window capture
///   (works when covered, on another Space, behind fullscreen, or in Stage Manager).
/// - Merges associated same-app popovers/sheets/menus via
///   `SCContentFilter(display:includingWindows:)` + `sourceRect` when present.
/// - GPU-scales to preview resolution (~640px) and delivers damage-driven frames
///   only when pixels actually change (0fps when idle).
@MainActor
final class ScreenCaptureKitDesktopIndependentPreviewSource: LivePreviewWindowStreamSource {
    private static let sampleQueue = DispatchQueue(
        label: "dev.cchaha.cu-helper.live-preview.frames",
        qos: .utility
    )
    private static let startTimeout: TimeInterval = 2.5

    let targetKey: WindowCaptureStreamKey
    private let intervalMs: Int
    private let associatedWindowIDs: [CGWindowID]
    private let mailbox = LivePreviewStreamMailbox()
    private var stream: SCStream?
    private var retired = false

    init(
        target: WindowCaptureStreamTarget,
        intervalMs: Int,
        associatedWindowIDs: [CGWindowID] = []
    ) {
        self.targetKey = target.key
        self.intervalMs = intervalMs
        self.associatedWindowIDs = associatedWindowIDs
    }

    var hasFailed: Bool { mailbox.hasFailed }

    func latestFrame() -> WindowCaptureStreamFrame? {
        mailbox.latestFrame()
    }

    func start() async throws {
        guard !retired else {
            throw CUError("capture_failed", "Live preview stream was retired before it started")
        }

        let gate = LivePreviewStartGate()
        let startTask = Task { @MainActor in
            try await self.startCaptureWithoutTimeout()
        }
        Task { @MainActor in
            do {
                try await startTask.value
                gate.resolve(.success)
            } catch {
                gate.resolve(.failure(error.localizedDescription))
            }
        }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(
            deadline: .now() + Self.startTimeout
        ) {
            gate.resolve(.failure("Timed out starting the live preview stream"))
        }

        switch await gate.wait() {
        case .success:
            guard !retired else {
                throw CUError("capture_failed", "Live preview stream was retired while starting")
            }
        case .failure(let message):
            startTask.cancel()
            retire()
            throw CUError("capture_failed", message)
        }
    }

    private func startCaptureWithoutTimeout() async throws {
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(
                false,
                onScreenWindowsOnly: false
            )
        } catch {
            throw CUError(
                "capture_failed",
                "SCShareableContent failed for live preview: \(error.localizedDescription)"
            )
        }

        guard !retired,
              let primarySCWindow = content.windows.first(where: {
                  $0.windowID == targetKey.windowID
                      && $0.owningApplication?.processID == targetKey.pid
              }) else {
            throw CUError(
                "capture_failed",
                "Target window disappeared before live preview started"
            )
        }

        let filter: SCContentFilter
        let sourceRect: CGRect?
        if !associatedWindowIDs.isEmpty {
            let wanted = Set([targetKey.windowID] + associatedWindowIDs)
            let matched = content.windows.filter {
                wanted.contains($0.windowID) && $0.owningApplication?.processID == targetKey.pid
            }
            let plan = LivePreviewAssociatedWindowResolver.resolvePlan(
                primaryWindowID: targetKey.windowID,
                primaryBounds: primarySCWindow.frame,
                pid: targetKey.pid,
                windows: LivePreviewAssociatedWindowResolver.liveDescriptors(),
                displayFrames: content.displays.map(\.frame)
            )
            if case let .displayIncludingWindows(displayIndex, _, rect, _) = plan,
               displayIndex >= 0,
               displayIndex < content.displays.count,
               matched.count > 1 {
                filter = SCContentFilter(
                    display: content.displays[displayIndex],
                    including: matched
                )
                sourceRect = rect
            } else {
                filter = SCContentFilter(desktopIndependentWindow: primarySCWindow)
                sourceRect = nil
            }
        } else {
            filter = SCContentFilter(desktopIndependentWindow: primarySCWindow)
            sourceRect = nil
        }

        let configuration = LivePreviewCaptureGeometry.makeDesktopIndependentConfiguration(
            width: targetKey.pixelWidth,
            height: targetKey.pixelHeight,
            intervalMs: intervalMs,
            sourceRect: sourceRect
        )
        let stream = SCStream(
            filter: filter,
            configuration: configuration,
            delegate: mailbox
        )
        do {
            try stream.addStreamOutput(
                mailbox,
                type: .screen,
                sampleHandlerQueue: Self.sampleQueue
            )
        } catch {
            throw CUError(
                "capture_failed",
                "Adding live preview stream output failed: \(error.localizedDescription)"
            )
        }
        self.stream = stream
        try await stream.startCapture()
        // If retire() raced while startCapture() was suspended (e.g. startup
        // timeout), stop the now-running SCStream explicitly so macOS's Screen
        // Capture indicator never leaks.
        if retired {
            self.stream = nil
            try? await stream.stopCapture()
            throw CUError("capture_failed", "Live preview stream was retired while starting")
        }
    }

    func retire() {
        guard !retired else { return }
        retired = true
        mailbox.invalidate()
        guard let stream else { return }
        self.stream = nil
        Task { @MainActor in
            try? await stream.stopCapture()
        }
    }
}

/// On-demand desktop-independent seed capture so static/idle windows display
/// immediately instead of waiting for the next UI repaint from `SCStream`.
enum LivePreviewSeedCapture {
    private static let timeout: TimeInterval = 2.0

    static func captureFrame(
        windowID: CGWindowID,
        pid: pid_t,
        width: Int,
        height: Int
    ) async -> WindowCaptureStreamFrame? {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                let semaphore = DispatchSemaphore(value: 0)
                let box = SeedFrameBox()

                let task = Task.detached(priority: .utility) {
                    let frame = await captureWithoutTimeout(
                        windowID: windowID,
                        pid: pid,
                        width: width,
                        height: height
                    )
                    box.set(frame)
                    semaphore.signal()
                }

                if semaphore.wait(timeout: .now() + timeout) == .timedOut {
                    task.cancel()
                    continuation.resume(returning: nil)
                } else {
                    continuation.resume(returning: box.get())
                }
            }
        }
    }

    private static func captureWithoutTimeout(
        windowID: CGWindowID,
        pid: pid_t,
        width: Int,
        height: Int
    ) async -> WindowCaptureStreamFrame? {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(
                false,
                onScreenWindowsOnly: false
            )
            guard let scWindow = content.windows.first(where: {
                $0.windowID == windowID
                    && $0.owningApplication?.processID == pid
            }) else {
                return nil
            }
            let filter = SCContentFilter(desktopIndependentWindow: scWindow)
            let config = LivePreviewCaptureGeometry.makeDesktopIndependentConfiguration(
                width: width,
                height: height,
                intervalMs: 100
            )
            let image = try await SCScreenshotManager.captureImage(
                contentFilter: filter,
                configuration: config
            )
            return LivePreviewCaptureGeometry.makeBGRAFrame(from: image, sequence: 0)
        } catch {
            return nil
        }
    }
}

/// Turn-scoped controller that owns the dedicated `desktopIndependentWindow` /
/// associated-window preview stream, AX geometry observer, and initial
/// static-window seed frame for `LivePreviewStreamer`.
///
/// Completely inert when live preview is disabled or no turn is active. Once a
/// healthy stream is running, steady-state AX/WindowServer geometry checks are
/// throttled (`reconcileIntervalSeconds = 1.5s`) while `AXObserver` events and
/// target changes trigger immediate reconciliation so `@MainActor` stays fast.
@MainActor
final class LivePreviewWindowCaptureController {
    struct StreamSignature: Equatable, Sendable {
        let key: WindowCaptureStreamKey
        let associatedWindowIDs: [CGWindowID]
        let intervalMs: Int
    }

    struct Runtime {
        var hasScreenRecordingPermission: @MainActor () -> Bool
        var currentProcessIdentity: @MainActor (pid_t) -> AXTreeProcessIdentity?
        var currentKeyWindowID: @MainActor (pid_t) -> CGWindowID?
        var bestWindow: @MainActor (pid_t, CGWindowID?) -> Capture.WindowCandidate?
        var windowDescriptors: @MainActor () -> [LivePreviewWindowDescriptor]
        var displayFrames: @MainActor () -> [CGRect]
        var isStageManagerEnabled: @MainActor () -> Bool
        var backingScale: @MainActor (CGRect) -> Double
        var makeStreamSource: @MainActor (
            WindowCaptureStreamTarget,
            Int,
            [CGWindowID]
        ) -> any LivePreviewWindowStreamSource
        var captureSeedFrame: @Sendable (CGWindowID, pid_t, Int, Int) async -> WindowCaptureStreamFrame?
        var observeGeometry: @MainActor (pid_t?, @escaping @MainActor () -> Void) -> Void
        var nowUptime: @MainActor () -> TimeInterval
        var retryCooldownSeconds: TimeInterval
        var seedRetryIntervalSeconds: TimeInterval
        var reconcileIntervalSeconds: TimeInterval

        @MainActor static func live() -> Runtime {
            var observer: LivePreviewWindowGeometryObserver?
            return Runtime(
                hasScreenRecordingPermission: { Capture.hasScreenRecordingPermission() },
                currentProcessIdentity: { AXTree.currentProcessIdentity(pid: $0) },
                currentKeyWindowID: { AXTree.currentKeyWindowID(pid: $0) },
                bestWindow: { pid, preferredWindowID in
                    Capture.bestWindow(forPid: pid, preferredWindowID: preferredWindowID)
                },
                windowDescriptors: { LivePreviewAssociatedWindowResolver.liveDescriptors() },
                displayFrames: {
                    Displays.list().map {
                        CGRect(
                            x: Double($0.originX),
                            y: Double($0.originY),
                            width: Double($0.width),
                            height: Double($0.height)
                        )
                    }
                },
                isStageManagerEnabled: { StageManagerDetector.isEnabled() },
                backingScale: { Capture.backingScaleFactor(forWindowFrame: $0) },
                makeStreamSource: { target, intervalMs, associatedWindowIDs in
                    ScreenCaptureKitDesktopIndependentPreviewSource(
                        target: target,
                        intervalMs: intervalMs,
                        associatedWindowIDs: associatedWindowIDs
                    )
                },
                captureSeedFrame: { windowID, pid, width, height in
                    await LivePreviewSeedCapture.captureFrame(
                        windowID: windowID,
                        pid: pid,
                        width: width,
                        height: height
                    )
                },
                observeGeometry: { pid, onChange in
                    if let pid {
                        if observer == nil {
                            observer = LivePreviewWindowGeometryObserver(onGeometryChange: onChange)
                        }
                        observer?.observe(pid: pid)
                    } else {
                        observer?.stop()
                    }
                },
                nowUptime: { ProcessInfo.processInfo.systemUptime },
                retryCooldownSeconds: 1.5,
                seedRetryIntervalSeconds: 0.5,
                reconcileIntervalSeconds: 1.5
            )
        }
    }

    private let runtime: Runtime
    private var generation: UInt64 = 0
    private var desiredTarget: ProvenProcessTarget?
    private var desiredPreferredWindowID: CGWindowID?
    private var activeGeneration: UInt64 = 0
    private var activeSignature: StreamSignature?
    private var activeTarget: WindowCaptureStreamTarget?
    private var activeSource: (any LivePreviewWindowStreamSource)?
    private var isStartingStream = false
    private var isSeeding = false
    private var geometryDirty = true
    private var lastReconcileUptime: TimeInterval?
    private var seedFrame: WindowCaptureStreamFrame?
    private var seedGeneration: UInt64 = 0
    private var lastSeedAttemptUptime: TimeInterval?
    private var lastFailedSignature: StreamSignature?
    private var lastFailureUptime: TimeInterval?
    var onGeometryChanged: (@MainActor () -> Void)?

    init(runtime: Runtime = .live()) {
        self.runtime = runtime
    }

    var currentTargetForTesting: ProvenProcessTarget? { desiredTarget }
    var activeWindowIDForTesting: CGWindowID? { activeTarget?.key.windowID }
    var activeAssociatedWindowIDsForTesting: [CGWindowID] { activeSignature?.associatedWindowIDs ?? [] }

    func markGeometryDirty() {
        geometryDirty = true
    }

    func setTarget(
        _ target: ProvenProcessTarget?,
        preferredWindowID: CGWindowID? = nil
    ) {
        guard let target else {
            stopCapture(clearDesiredTarget: true)
            return
        }
        let targetChanged = desiredTarget != target
        let preferredChanged = preferredWindowID != nil && preferredWindowID != desiredPreferredWindowID
        desiredTarget = target
        if let preferredWindowID {
            desiredPreferredWindowID = preferredWindowID
        } else if targetChanged {
            desiredPreferredWindowID = nil
        }
        if targetChanged || preferredChanged {
            geometryDirty = true
            lastFailedSignature = nil
            lastFailureUptime = nil
        }
    }

    func ensureCapture(config: LivePreviewConfig, forceReconcile: Bool = false) async {
        guard config.enabled,
              runtime.hasScreenRecordingPermission(),
              let desiredTarget else {
            return
        }

        let now = runtime.nowUptime()
        // Steady-state fast path: when our dedicated SCStream is healthy and no
        // AX geometry event or target change has occurred, avoid cross-process
        // AX / CGWindowList queries on @MainActor at 10Hz.
        if !forceReconcile,
           !geometryDirty,
           let activeSource,
           !activeSource.hasFailed,
           let activeTarget,
           let lastReconcileUptime,
           now - lastReconcileUptime < runtime.reconcileIntervalSeconds {
            if !isStartingStream,
               !isSeeding,
               activeSource.latestFrame() == nil,
               seedFrame == nil {
                let canRetrySeed = lastSeedAttemptUptime.map {
                    now - $0 >= runtime.seedRetryIntervalSeconds
                } ?? true
                if canRetrySeed {
                    await populateSeedFrame(for: activeTarget, expectedGeneration: activeGeneration)
                }
            }
            return
        }

        guard desiredTarget.validatedPid(
            currentIdentity: runtime.currentProcessIdentity(desiredTarget.pid)
        ) != nil else {
            stopCapture(clearDesiredTarget: false)
            return
        }

        geometryDirty = false
        lastReconcileUptime = now

        runtime.observeGeometry(desiredTarget.pid) { [weak self] in
            self?.geometryDirty = true
            self?.onGeometryChanged?()
        }

        let preferredWindowID = runtime.currentKeyWindowID(desiredTarget.pid)
            ?? desiredPreferredWindowID
        let candidate = runtime.bestWindow(desiredTarget.pid, preferredWindowID)
            ?? (preferredWindowID != nil ? runtime.bestWindow(desiredTarget.pid, nil) : nil)
        guard let candidate else {
            return
        }

        let plan = LivePreviewAssociatedWindowResolver.resolvePlan(
            primaryWindowID: candidate.windowID,
            primaryBounds: candidate.frame,
            pid: desiredTarget.pid,
            windows: runtime.windowDescriptors(),
            displayFrames: runtime.displayFrames(),
            stageManagerEnabled: runtime.isStageManagerEnabled()
        )
        let frame = plan.captureBounds
        guard frame.width > 1, frame.height > 1 else { return }

        let backingScale = runtime.backingScale(frame)
        let pixelSize = LivePreviewCaptureGeometry.previewPixelSize(
            pointSize: frame.size,
            backingScale: backingScale,
            maxWidth: config.maxWidth
        )
        let nextTarget = WindowCaptureStreamTarget(
            key: WindowCaptureStreamKey(
                pid: desiredTarget.pid,
                processIdentity: desiredTarget.identity,
                windowID: candidate.windowID,
                pixelWidth: pixelSize.width,
                pixelHeight: pixelSize.height
            ),
            originX: Double(frame.origin.x),
            originY: Double(frame.origin.y),
            pointWidth: Double(frame.width),
            pointHeight: Double(frame.height),
            pixelsPerPoint: Double(pixelSize.width) / Double(frame.width)
        )
        let nextSignature = StreamSignature(
            key: nextTarget.key,
            associatedWindowIDs: plan.associatedWindowIDs,
            intervalMs: config.intervalMs
        )

        // Single-window desktopIndependentWindow streams track moves automatically
        // without restarting; just refresh origin/bounds for cursor mapping.
        // Multi-window display crops depend on sourceRect, so restart when origin moves.
        let originChangedForDisplayCrop = !nextSignature.associatedWindowIDs.isEmpty
            && (activeTarget?.originX != nextTarget.originX || activeTarget?.originY != nextTarget.originY)
        if let activeSource,
           !activeSource.hasFailed,
           activeSignature == nextSignature,
           !originChangedForDisplayCrop {
            activeTarget = nextTarget
            if !isStartingStream,
               !isSeeding,
               activeSource.latestFrame() == nil,
               seedFrame == nil {
                let canRetrySeed = lastSeedAttemptUptime.map {
                    now - $0 >= runtime.seedRetryIntervalSeconds
                } ?? true
                if canRetrySeed {
                    await populateSeedFrame(for: nextTarget, expectedGeneration: activeGeneration)
                }
            }
            return
        }

        if lastFailedSignature == nextSignature,
           let lastFailureUptime,
           now - lastFailureUptime < runtime.retryCooldownSeconds {
            if activeSignature == nextSignature {
                activeTarget = nextTarget
            }
            return
        }

        // Tear down any previous stream before starting the replacement.
        retireActiveStreamOnly()
        generation &+= 1
        let opGeneration = generation
        activeGeneration = opGeneration
        activeSignature = nextSignature
        activeTarget = nextTarget
        seedFrame = nil
        seedGeneration = 0
        lastSeedAttemptUptime = now

        let source = runtime.makeStreamSource(
            nextTarget,
            config.intervalMs,
            nextSignature.associatedWindowIDs
        )
        activeSource = source
        isStartingStream = true
        defer {
            if activeSource === source {
                isStartingStream = false
            }
        }

        // Kick off an immediate seed capture in parallel with SCStream startup
        // so static, covered, other-Space, or Stage-Manager windows show pixels
        // immediately without waiting for the next UI repaint.
        let captureSeed = runtime.captureSeedFrame
        let seedTask = Task<WindowCaptureStreamFrame?, Never> {
            await captureSeed(
                nextTarget.key.windowID,
                nextTarget.key.pid,
                nextTarget.key.pixelWidth,
                nextTarget.key.pixelHeight
            )
        }

        do {
            try await source.start()
        } catch {
            if activeSource === source {
                activeSource = nil
                isStartingStream = false
            }
            source.retire()
            lastFailedSignature = nextSignature
            lastFailureUptime = runtime.nowUptime()
            if let seeded = await seedTask.value,
               generation == opGeneration,
               !LivePreviewEncoder.isBlankOrTransparent(frame: seeded) {
                seedFrame = seeded
                seedGeneration = opGeneration
            } else if generation == opGeneration {
                activeTarget = nil
                activeSignature = nil
            }
            return
        }

        guard generation == opGeneration, activeSource === source else {
            seedTask.cancel()
            source.retire()
            return
        }

        isStartingStream = false
        lastFailedSignature = nil
        lastFailureUptime = nil

        if source.latestFrame() != nil {
            seedTask.cancel()
            return
        }

        if let seeded = await seedTask.value,
           generation == opGeneration,
           source.latestFrame() == nil,
           !LivePreviewEncoder.isBlankOrTransparent(frame: seeded) {
            seedFrame = seeded
            seedGeneration = opGeneration
        }
    }

    func latestSnapshot() -> WindowCapturePreviewSnapshot? {
        guard let activeTarget else { return nil }
        if let activeSource,
           !activeSource.hasFailed,
           let liveFrame = activeSource.latestFrame() {
            return WindowCapturePreviewSnapshot(
                generation: activeGeneration,
                target: activeTarget,
                frame: liveFrame
            )
        }
        if let seedFrame, seedGeneration == activeGeneration {
            return WindowCapturePreviewSnapshot(
                generation: activeGeneration,
                target: activeTarget,
                frame: seedFrame
            )
        }
        return nil
    }

    func stopCapture(clearDesiredTarget: Bool) {
        generation &+= 1
        retireActiveStreamOnly()
        runtime.observeGeometry(nil) {}
        activeGeneration = 0
        activeSignature = nil
        activeTarget = nil
        isStartingStream = false
        isSeeding = false
        geometryDirty = true
        lastReconcileUptime = nil
        seedFrame = nil
        seedGeneration = 0
        lastSeedAttemptUptime = nil
        lastFailedSignature = nil
        lastFailureUptime = nil
        if clearDesiredTarget {
            desiredTarget = nil
            desiredPreferredWindowID = nil
        }
    }

    private func retireActiveStreamOnly() {
        isStartingStream = false
        if let existing = activeSource {
            activeSource = nil
            existing.retire()
        }
    }

    private func populateSeedFrame(
        for target: WindowCaptureStreamTarget,
        expectedGeneration: UInt64
    ) async {
        isSeeding = true
        lastSeedAttemptUptime = runtime.nowUptime()
        defer { isSeeding = false }
        let seeded = await runtime.captureSeedFrame(
            target.key.windowID,
            target.key.pid,
            target.key.pixelWidth,
            target.key.pixelHeight
        )
        guard generation == expectedGeneration,
              activeGeneration == expectedGeneration,
              activeSource?.latestFrame() == nil,
              let seeded,
              !LivePreviewEncoder.isBlankOrTransparent(frame: seeded) else {
            return
        }
        seedFrame = seeded
        seedGeneration = expectedGeneration
    }
}

private final class LivePreviewStartGate: @unchecked Sendable {
    enum Outcome: Sendable {
        case success
        case failure(String)
    }

    private let lock = NSLock()
    private var outcome: Outcome?
    private var continuation: CheckedContinuation<Outcome, Never>?

    func wait() async -> Outcome {
        await withCheckedContinuation { continuation in
            lock.lock()
            if let outcome {
                lock.unlock()
                continuation.resume(returning: outcome)
            } else {
                self.continuation = continuation
                lock.unlock()
            }
        }
    }

    func resolve(_ outcome: Outcome) {
        let continuation: CheckedContinuation<Outcome, Never>?
        lock.lock()
        guard self.outcome == nil else {
            lock.unlock()
            return
        }
        self.outcome = outcome
        continuation = self.continuation
        self.continuation = nil
        lock.unlock()
        continuation?.resume(returning: outcome)
    }
}

private final class SeedFrameBox: @unchecked Sendable {
    private let lock = NSLock()
    private var frame: WindowCaptureStreamFrame?

    func set(_ value: WindowCaptureStreamFrame?) {
        lock.lock()
        frame = value
        lock.unlock()
    }

    func get() -> WindowCaptureStreamFrame? {
        lock.lock()
        defer { lock.unlock() }
        return frame
    }
}

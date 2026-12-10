import CoreGraphics
import Foundation
import XCTest

@testable import cc_haha_computer_use

@MainActor
final class LivePreviewStreamerTests: XCTestCase {
    private func makeFrame(width: Int = 800, height: Int = 600, sequence: UInt64 = 1) -> WindowCaptureStreamFrame {
        let bytesPerRow = width * 4
        var bytes = Data(repeating: 0, count: bytesPerRow * height)
        bytes.withUnsafeMutableBytes { raw in
            guard let ptr = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            for i in stride(from: 0, to: bytesPerRow * height, by: 4) {
                ptr[i] = 220     // B
                ptr[i + 1] = 160 // G
                ptr[i + 2] = 60  // R
                ptr[i + 3] = 255 // A
            }
        }
        return WindowCaptureStreamFrame(
            bytes: bytes,
            width: width,
            height: height,
            bytesPerRow: bytesPerRow,
            sequence: sequence,
            receivedUptime: 10
        )
    }

    private func makeTarget(windowID: CGWindowID = 42) -> WindowCaptureStreamTarget {
        let key = WindowCaptureStreamKey(
            pid: 500,
            processIdentity: AXTreeProcessIdentity(
                bundleID: "com.apple.Notes",
                executablePath: "/System/Applications/Notes.app/Contents/MacOS/Notes",
                launchTime: 100
            ),
            windowID: windowID,
            pixelWidth: 800,
            pixelHeight: 600
        )
        return WindowCaptureStreamTarget(
            key: key,
            originX: 100,
            originY: 200,
            pointWidth: 400,
            pointHeight: 300,
            pixelsPerPoint: 2
        )
    }

    func testEncoderDownscalesBgraFrameToValidJpeg() throws {
        let frame = makeFrame(width: 1120, height: 700, sequence: 1)
        let encoded = LivePreviewEncoder.encodeJPEG(frame: frame, maxWidth: 560, quality: 0.65)
        let unwrapped = try XCTUnwrap(encoded)
        XCTAssertEqual(unwrapped.mimeType, "image/jpeg")
        XCTAssertEqual(unwrapped.width, 560)
        XCTAssertEqual(unwrapped.height, 350)
        let decoded = try XCTUnwrap(Data(base64Encoded: unwrapped.base64))
        // JPEG SOI marker: 0xFF 0xD8
        XCTAssertGreaterThan(decoded.count, 32)
        XCTAssertEqual(decoded[0], 0xFF)
        XCTAssertEqual(decoded[1], 0xD8)
    }

    func testCursorNormalizationMapsWindowPointsAndRejectsOutOfBounds() {
        let target = makeTarget()
        let inside = LivePreviewEncoder.normalizeCursor(
            position: CGPoint(x: 300, y: 350),
            target: target
        )
        XCTAssertEqual(inside?.x ?? -1, 0.5, accuracy: 0.001)
        XCTAssertEqual(inside?.y ?? -1, 0.5, accuracy: 0.001)

        let outside = LivePreviewEncoder.normalizeCursor(
            position: CGPoint(x: 90, y: 350),
            target: target
        )
        XCTAssertNil(outside)
    }

    func testStreamerDeduplicatesUnchangedFramesAndEmitsStoppedOnTurnEnd() async throws {
        var currentSnapshot: WindowCapturePreviewSnapshot? = WindowCapturePreviewSnapshot(
            generation: 1,
            target: makeTarget(windowID: 77),
            frame: makeFrame(width: 640, height: 400, sequence: 1)
        )
        var cursorPoint: CGPoint? = CGPoint(x: 200, y: 300)
        var emittedLines: [Data] = []

        let streamer = LivePreviewStreamer(
            snapshotProvider: { currentSnapshot },
            cursorPositionProvider: { cursorPoint },
            appMetadataLookup: { _ in ("Notes", "com.apple.Notes") }
        )

        // Disabled by default: polling must emit nothing.
        streamer.beginTurn { emittedLines.append($0) }
        await streamer.pollOnce()
        XCTAssertTrue(emittedLines.isEmpty)

        // Enable preview and poll: emits frame #1.
        streamer.configure(
            LivePreviewConfig.normalized(enabled: true, intervalMs: 500, maxWidth: 400, jpegQuality: 0.6)
        ) { emittedLines.append($0) }
        await streamer.pollOnce()
        XCTAssertEqual(emittedLines.count, 1)

        let firstJson = try XCTUnwrap(
            JSONSerialization.jsonObject(with: emittedLines[0]) as? [String: Any]
        )
        XCTAssertEqual(firstJson["event"] as? String, "preview_frame")
        XCTAssertEqual(firstJson["appName"] as? String, "Notes")
        XCTAssertEqual(firstJson["bundleId"] as? String, "com.apple.Notes")
        XCTAssertEqual(firstJson["width"] as? Int, 400)
        XCTAssertEqual(firstJson["height"] as? Int, 250)
        XCTAssertEqual(firstJson["sequence"] as? Int, 1)
        let cursorObj = try XCTUnwrap(firstJson["cursor"] as? [String: Double])
        XCTAssertEqual(cursorObj["x"] ?? -1, 0.25, accuracy: 0.001)
        XCTAssertEqual(cursorObj["y"] ?? -1, 1.0 / 3.0, accuracy: 0.001)

        // Same sequence + same cursor: deduplicated, emits nothing.
        await streamer.pollOnce()
        XCTAssertEqual(emittedLines.count, 1)

        // Advance sequence: emits frame #2.
        currentSnapshot = WindowCapturePreviewSnapshot(
            generation: 1,
            target: makeTarget(windowID: 77),
            frame: makeFrame(width: 640, height: 400, sequence: 2)
        )
        cursorPoint = CGPoint(x: 400, y: 450)
        await streamer.pollOnce()
        XCTAssertEqual(emittedLines.count, 2)

        // Turn end emits preview_stopped.
        streamer.endTurn()
        XCTAssertEqual(emittedLines.count, 3)
        let stoppedJson = try XCTUnwrap(
            JSONSerialization.jsonObject(with: emittedLines[2]) as? [String: Any]
        )
        XCTAssertEqual(stoppedJson["event"] as? String, "preview_stopped")
    }

    func testCrossTurnSuspendedEncodeIsDroppedAndDoesNotPolluteNewTurn() async throws {
        actor EncodeGate {
            private var callCount = 0
            private var firstContinuation: CheckedContinuation<EncodedLivePreviewFrame?, Never>?
            private var secondContinuation: CheckedContinuation<EncodedLivePreviewFrame?, Never>?

            func encode(
                frame: WindowCaptureStreamFrame,
                maxWidth: Int,
                quality: Double
            ) async -> EncodedLivePreviewFrame? {
                callCount += 1
                if callCount == 1 {
                    return await withCheckedContinuation { cont in
                        firstContinuation = cont
                    }
                }
                if callCount == 2 {
                    return await withCheckedContinuation { cont in
                        secondContinuation = cont
                    }
                }
                return LivePreviewEncoder.encodeJPEG(frame: frame, maxWidth: maxWidth, quality: quality)
            }

            func hasSuspendedFirstCall() -> Bool {
                firstContinuation != nil
            }

            func hasSuspendedSecondCall() -> Bool {
                secondContinuation != nil
            }

            func resumeFirstCall(with result: EncodedLivePreviewFrame?) {
                let cont = firstContinuation
                firstContinuation = nil
                cont?.resume(returning: result)
            }

            func resumeSecondCall(with result: EncodedLivePreviewFrame?) {
                let cont = secondContinuation
                secondContinuation = nil
                cont?.resume(returning: result)
            }
        }

        let gate = EncodeGate()
        let frame1 = makeFrame(width: 400, height: 240, sequence: 10)
        let frame2 = makeFrame(width: 400, height: 240, sequence: 10)
        var currentFrame = frame1
        var currentApp = "OldApp"
        var emittedLines: [Data] = []

        let streamer = LivePreviewStreamer(
            snapshotProvider: {
                WindowCapturePreviewSnapshot(
                    generation: 1,
                    target: self.makeTarget(windowID: 42),
                    frame: currentFrame
                )
            },
            cursorPositionProvider: { CGPoint(x: 150, y: 250) },
            appMetadataLookup: { _ in (currentApp, "com.example.\(currentApp)") },
            frameEncoder: { frame, maxWidth, quality in
                await gate.encode(frame: frame, maxWidth: maxWidth, quality: quality)
            }
        )

        let emit: (Data) -> Void = { emittedLines.append($0) }
        streamer.configure(LivePreviewConfig(enabled: true, intervalMs: 1_000, maxWidth: 400, jpegQuality: 0.6), emitter: emit)
        streamer.beginTurn(emitter: emit)

        // Wait until turn 1's initial poll suspends inside frameEncoder.
        for _ in 0..<50 {
            if await gate.hasSuspendedFirstCall() { break }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        let firstSuspended = await gate.hasSuspendedFirstCall()
        XCTAssertTrue(firstSuspended, "Turn 1 encode should be suspended")

        // Turn 1 ends and Turn 2 immediately begins with a different app and the same sequence number.
        streamer.endTurn()
        currentFrame = frame2
        currentApp = "NewApp"
        streamer.beginTurn(emitter: emit)

        // Wait until turn 2's initial poll suspends inside frameEncoder (proving activeEncodeEpoch didn't wedge turn 2).
        for _ in 0..<50 {
            if await gate.hasSuspendedSecondCall() { break }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        let secondSuspended = await gate.hasSuspendedSecondCall()
        XCTAssertTrue(secondSuspended, "Turn 2 encode should proceed immediately without being blocked by stale turn 1")

        // Resume turn 1's stale encode FIRST — it must be dropped and must NOT emit or pollute turn 2's dedup state.
        let staleEncoded = LivePreviewEncoder.encodeJPEG(frame: frame1, maxWidth: 400, quality: 0.6)
        await gate.resumeFirstCall(with: staleEncoded)
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertTrue(emittedLines.isEmpty, "Stale turn-1 frame must never emit into turn 2")

        // Now resume turn 2's encode — it must emit cleanly for NewApp.
        let freshEncoded = LivePreviewEncoder.encodeJPEG(frame: frame2, maxWidth: 400, quality: 0.6)
        await gate.resumeSecondCall(with: freshEncoded)
        for _ in 0..<50 {
            if !emittedLines.isEmpty { break }
            try await Task.sleep(nanoseconds: 5_000_000)
        }

        XCTAssertEqual(emittedLines.count, 1)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: emittedLines[0]) as? [String: Any])
        XCTAssertEqual(json["event"] as? String, "preview_frame")
        XCTAssertEqual(json["appName"] as? String, "NewApp")
        streamer.stop()
    }

    func testPolicyAndProtocolAllowPreviewConfigureAsConnectionScoped() {
        XCTAssertTrue(HelperClientPolicy.isDaemonCommandAllowed("preview_configure"))
        XCTAssertFalse(ComputerUseDaemonProtocol.isTurnScoped(command: "preview_configure"))

        let defaults = LivePreviewConfig.normalized(enabled: true)
        XCTAssertEqual(defaults.intervalMs, 150)
        XCTAssertEqual(defaults.maxWidth, 1_280)
        XCTAssertEqual(defaults.jpegQuality, 0.80, accuracy: 0.001)
    }

    func testEncoderAndMailboxRejectBlankTransparentFrames() {
        let blankBytes = Data(repeating: 0, count: 64 * 64 * 4)
        let blankFrame = WindowCaptureStreamFrame(
            bytes: blankBytes,
            width: 64,
            height: 64,
            bytesPerRow: 64 * 4,
            sequence: 1,
            receivedUptime: 10
        )
        XCTAssertTrue(LivePreviewEncoder.isBlankOrTransparent(frame: blankFrame))
        XCTAssertNil(LivePreviewEncoder.encodeJPEG(frame: blankFrame, maxWidth: 64, quality: 0.65))

        let valid = makeFrame(width: 64, height: 64, sequence: 1)
        XCTAssertFalse(LivePreviewEncoder.isBlankOrTransparent(frame: valid))

        let mailbox = LivePreviewStreamMailbox()
        mailbox.ingestCopiedFrame(
            bytes: blankBytes,
            width: 64,
            height: 64,
            bytesPerRow: 64 * 4,
            receivedUptime: 10
        )
        XCTAssertNil(mailbox.latestFrame(), "Blank frames must not enter an empty mailbox")

        mailbox.ingestCopiedFrame(
            bytes: valid.bytes,
            width: valid.width,
            height: valid.height,
            bytesPerRow: valid.bytesPerRow,
            receivedUptime: 11
        )
        XCTAssertEqual(mailbox.latestFrame()?.sequence, 1)

        // A later blank frame must never clobber the last valid frame.
        mailbox.ingestCopiedFrame(
            bytes: blankBytes,
            width: 64,
            height: 64,
            bytesPerRow: 64 * 4,
            receivedUptime: 12
        )
        XCTAssertEqual(mailbox.latestFrame()?.sequence, 1)
    }

    func testPreviewGeometryScalesRetinaWindowsAndUsesDesktopIndependentConfig() {
        let scaled = LivePreviewCaptureGeometry.previewPixelSize(
            pointSize: CGSize(width: 1057, height: 752),
            backingScale: 2.0,
            maxWidth: 640
        )
        XCTAssertEqual(scaled.width, 640)
        XCTAssertEqual(scaled.height, 455)

        let config = LivePreviewCaptureGeometry.makeDesktopIndependentConfiguration(
            width: scaled.width,
            height: scaled.height,
            intervalMs: 120
        )
        XCTAssertEqual(config.width, 640)
        XCTAssertEqual(config.height, 455)
        XCTAssertEqual(config.queueDepth, 3)
        XCTAssertFalse(config.showsCursor)
        XCTAssertFalse(config.capturesAudio)
        XCTAssertFalse(config.shouldBeOpaque)
        XCTAssertTrue(config.scalesToFit)
        XCTAssertTrue(config.preservesAspectRatio)
        XCTAssertTrue(config.ignoreShadowsSingleWindow)
        XCTAssertTrue(config.ignoreShadowsDisplay)
        if #available(macOS 14.2, *) {
            XCTAssertFalse(config.includeChildWindows)
        }
    }

    func testDedicatedCaptureSeedsStaticWindowTracksMoveSwitchesTargetAndRetiresOnEnd() async throws {
        @MainActor final class State {
            var windowFrameA = CGRect(x: 100, y: 100, width: 800, height: 500)
            var createdSources: [FakeLivePreviewWindowSource] = []
            var seedCalls = 0
            var cursorPoint: CGPoint? = CGPoint(x: 500, y: 350)
            var emittedLines: [Data] = []
            var geometryCallback: (@MainActor () -> Void)?
        }

        let state = State()
        let identityA = AXTreeProcessIdentity(
            bundleID: "com.netease.163music",
            executablePath: "/Applications/NeteaseMusic.app/Contents/MacOS/NeteaseMusic",
            launchTime: 100
        )
        let targetA = try XCTUnwrap(ProvenProcessTarget(pid: 3267, identity: identityA))
        let identityB = AXTreeProcessIdentity(
            bundleID: "com.apple.finder",
            executablePath: "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder",
            launchTime: 200
        )
        let targetB = try XCTUnwrap(ProvenProcessTarget(pid: 512, identity: identityB))
        let seedFrameData = makeFrame(width: 640, height: 400, sequence: 0)

        let runtime = LivePreviewWindowCaptureController.Runtime(
            hasScreenRecordingPermission: { true },
            currentProcessIdentity: { pid in
                pid == targetA.pid ? identityA : (pid == targetB.pid ? identityB : nil)
            },
            currentKeyWindowID: { pid in
                pid == targetA.pid ? 8623 : (pid == targetB.pid ? 9101 : nil)
            },
            bestWindow: { pid, _ in
                if pid == targetA.pid {
                    return Capture.WindowCandidate(windowID: 8623, frame: state.windowFrameA)
                }
                if pid == targetB.pid {
                    return Capture.WindowCandidate(
                        windowID: 9101,
                        frame: CGRect(x: 0, y: 0, width: 600, height: 400)
                    )
                }
                return nil
            },
            windowDescriptors: { [] },
            displayFrames: { [CGRect(x: 0, y: 0, width: 1920, height: 1080)] },
            isStageManagerEnabled: { false },
            backingScale: { _ in 2.0 },
            makeStreamSource: { target, _, _ in
                let source = FakeLivePreviewWindowSource(targetKey: target.key)
                state.createdSources.append(source)
                return source
            },
            captureSeedFrame: { _, _, _, _ in
                await MainActor.run { state.seedCalls += 1 }
                return seedFrameData
            },
            observeGeometry: { pid, onChange in
                if pid != nil {
                    state.geometryCallback = onChange
                }
            },
            nowUptime: { 10.0 },
            retryCooldownSeconds: 1.5,
            seedRetryIntervalSeconds: 0.5,
            reconcileIntervalSeconds: 1.5
        )

        let controller = LivePreviewWindowCaptureController(runtime: runtime)
        let streamer = LivePreviewStreamer(
            snapshotProvider: { nil },
            captureController: controller,
            cursorPositionProvider: { state.cursorPoint },
            appMetadataLookup: { pid in
                pid == targetA.pid
                    ? ("网易云音乐", "com.netease.163music")
                    : ("Finder", "com.apple.finder")
            }
        )

        let emit: (Data) -> Void = { state.emittedLines.append($0) }
        // Target arrives before preview_configure(true) — must be preserved.
        streamer.beginTurn(emitter: emit)
        streamer.setTarget(targetA, preferredWindowID: 8623)
        streamer.configure(
            LivePreviewConfig.normalized(enabled: true, intervalMs: 500, maxWidth: 640, jpegQuality: 0.68),
            emitter: emit
        )

        // Static window (live stream has no frame yet): seed capture immediately delivers frame #0.
        await streamer.pollOnce()
        XCTAssertEqual(state.createdSources.count, 1)
        XCTAssertEqual(state.seedCalls, 1)
        XCTAssertEqual(state.emittedLines.count, 1)
        let seededJson = try XCTUnwrap(JSONSerialization.jsonObject(with: state.emittedLines[0]) as? [String: Any])
        XCTAssertEqual(seededJson["appName"] as? String, "网易云音乐")
        XCTAssertEqual(seededJson["bundleId"] as? String, "com.netease.163music")
        XCTAssertEqual(seededJson["sequence"] as? Int, 0)
        let firstCursor = try XCTUnwrap(seededJson["cursor"] as? [String: Double])
        XCTAssertEqual(firstCursor["x"] ?? -1, 0.5, accuracy: 0.01)

        // Moving the window triggers AX geometry change -> reuses the
        // desktopIndependentWindow stream without restarting and updates
        // cursor normalization to the moved origin.
        state.windowFrameA = CGRect(x: 300, y: 100, width: 800, height: 500)
        state.cursorPoint = CGPoint(x: 500, y: 350)
        state.createdSources[0].frame = makeFrame(width: 640, height: 400, sequence: 1)
        controller.markGeometryDirty()
        await streamer.pollOnce()
        XCTAssertEqual(state.createdSources.count, 1, "Moving a window must reuse desktopIndependentWindow stream")
        XCTAssertEqual(state.createdSources[0].retireCount, 0)
        XCTAssertEqual(state.emittedLines.count, 2)
        let movedJson = try XCTUnwrap(JSONSerialization.jsonObject(with: state.emittedLines[1]) as? [String: Any])
        XCTAssertEqual(movedJson["sequence"] as? Int, 1)
        let movedCursor = try XCTUnwrap(movedJson["cursor"] as? [String: Double])
        XCTAssertEqual(movedCursor["x"] ?? -1, 0.25, accuracy: 0.01)

        // Switching target retires the old stream and captures the new app.
        streamer.setTarget(targetB, preferredWindowID: 9101)
        await streamer.pollOnce()
        XCTAssertEqual(state.createdSources.count, 2)
        XCTAssertEqual(state.createdSources[0].retireCount, 1)
        let switchedJson = try XCTUnwrap(JSONSerialization.jsonObject(with: state.emittedLines.last!) as? [String: Any])
        XCTAssertEqual(switchedJson["appName"] as? String, "Finder")
        XCTAssertEqual(switchedJson["bundleId"] as? String, "com.apple.finder")

        // Turn end retires the active stream immediately and emits preview_stopped.
        streamer.endTurn()
        XCTAssertEqual(state.createdSources[1].retireCount, 1)
        XCTAssertNil(controller.activeWindowIDForTesting)
        let stoppedJson = try XCTUnwrap(JSONSerialization.jsonObject(with: state.emittedLines.last!) as? [String: Any])
        XCTAssertEqual(stoppedJson["event"] as? String, "preview_stopped")
    }

    func testDedicatedCaptureRespectsPermissionGateAndKeepsSeedOnStreamStartFailure() async throws {
        @MainActor final class State {
            var permissionGranted = false
            var startAttempts = 0
            var now: TimeInterval = 100
        }

        let state = State()
        let identity = AXTreeProcessIdentity(
            bundleID: "com.example.App",
            executablePath: "/Applications/App.app/Contents/MacOS/App",
            launchTime: 42
        )
        let target = try XCTUnwrap(ProvenProcessTarget(pid: 900, identity: identity))
        let seedFrame = makeFrame(width: 400, height: 300, sequence: 0)

        let controller = LivePreviewWindowCaptureController(
            runtime: LivePreviewWindowCaptureController.Runtime(
                hasScreenRecordingPermission: { state.permissionGranted },
                currentProcessIdentity: { _ in identity },
                currentKeyWindowID: { _ in 55 },
                bestWindow: { _, _ in
                    Capture.WindowCandidate(windowID: 55, frame: CGRect(x: 0, y: 0, width: 400, height: 300))
                },
                windowDescriptors: { [] },
                displayFrames: { [CGRect(x: 0, y: 0, width: 1440, height: 900)] },
                isStageManagerEnabled: { false },
                backingScale: { _ in 1.0 },
                makeStreamSource: { target, _, _ in
                    state.startAttempts += 1
                    let source = FakeLivePreviewWindowSource(targetKey: target.key)
                    source.startError = CUError("capture_failed", "transient SCK failure")
                    return source
                },
                captureSeedFrame: { _, _, _, _ in seedFrame },
                observeGeometry: { _, _ in },
                nowUptime: { state.now },
                retryCooldownSeconds: 2.0,
                seedRetryIntervalSeconds: 0.5,
                reconcileIntervalSeconds: 1.5
            )
        )

        let config = LivePreviewConfig.normalized(enabled: true, intervalMs: 120, maxWidth: 640, jpegQuality: 0.68)
        controller.setTarget(target, preferredWindowID: 55)

        // Without permission: zero streams started, zero frames captured.
        await controller.ensureCapture(config: config)
        XCTAssertEqual(state.startAttempts, 0)
        XCTAssertNil(controller.latestSnapshot())

        // With permission: transient stream start failure still surfaces the valid seed frame
        // and respects retry cooldown before attempting another SCStream start.
        state.permissionGranted = true
        await controller.ensureCapture(config: config)
        XCTAssertEqual(state.startAttempts, 1)
        XCTAssertEqual(controller.latestSnapshot()?.frame.sequence, 0)

        state.now = 100.5
        await controller.ensureCapture(config: config)
        XCTAssertEqual(state.startAttempts, 1, "Retry cooldown must prevent thrashing SCStream")

        state.now = 103.0
        await controller.ensureCapture(config: config)
        XCTAssertEqual(state.startAttempts, 2, "Stream should retry after cooldown elapses")
        controller.stopCapture(clearDesiredTarget: true)
    }

    func testAlphaGuardRejectsZeroDropsTwoGlitchesAndRecoversBaselineOnThirdDarkFrame() {
        let guardChecker = LivePreviewAlphaGuard()
        XCTAssertFalse(guardChecker.shouldAccept(alphaSum: 0))
        // 64 opaque samples = 64 * 255 = 16320
        XCTAssertTrue(guardChecker.shouldAccept(alphaSum: 16_320))
        // Transient >98% drops rejected up to 2 consecutive frames
        XCTAssertFalse(guardChecker.shouldAccept(alphaSum: 100))
        XCTAssertFalse(guardChecker.shouldAccept(alphaSum: 100))
        // 3rd consecutive legitimate low-alpha frame accepted and refreshes baseline
        XCTAssertTrue(guardChecker.shouldAccept(alphaSum: 100))
        XCTAssertTrue(guardChecker.shouldAccept(alphaSum: 100))
        // All-zero blank frames remain rejected even after baseline refresh
        XCTAssertFalse(guardChecker.shouldAccept(alphaSum: 0))
    }

    func testAssociatedWindowResolverHandlesSinglePopoverUnionOffScreenAndStageManager() {
        let display = CGRect(x: 100, y: 0, width: 1440, height: 900)
        let primaryBounds = CGRect(x: 200, y: 120, width: 600, height: 400)
        let primary = LivePreviewWindowDescriptor(
            windowID: 10,
            ownerPid: 500,
            layer: 0,
            bounds: primaryBounds,
            alpha: 1.0,
            isOnScreen: true
        )
        let nearbyPopover = LivePreviewWindowDescriptor(
            windowID: 11,
            ownerPid: 500,
            layer: 3,
            bounds: CGRect(x: 760, y: 180, width: 160, height: 120),
            alpha: 1.0,
            isOnScreen: true
        )
        let otherAppPopup = LivePreviewWindowDescriptor(
            windowID: 12,
            ownerPid: 999,
            layer: 3,
            bounds: CGRect(x: 220, y: 140, width: 100, height: 100),
            alpha: 1.0,
            isOnScreen: true
        )

        // Single window without popovers -> desktopIndependent
        let singlePlan = LivePreviewAssociatedWindowResolver.resolvePlan(
            primaryWindowID: 10,
            primaryBounds: primaryBounds,
            pid: 500,
            windows: [primary, otherAppPopup],
            displayFrames: [display],
            stageManagerEnabled: false
        )
        XCTAssertEqual(singlePlan, .desktopIndependent(windowID: 10, bounds: primaryBounds))

        // Same-app nearby popover -> displayIncludingWindows with display-relative sourceRect
        let unionPlan = LivePreviewAssociatedWindowResolver.resolvePlan(
            primaryWindowID: 10,
            primaryBounds: primaryBounds,
            pid: 500,
            windows: [primary, nearbyPopover, otherAppPopup],
            displayFrames: [display],
            stageManagerEnabled: false
        )
        switch unionPlan {
        case let .displayIncludingWindows(displayIndex, windowIDs, sourceRect, unionBounds):
            XCTAssertEqual(displayIndex, 0)
            XCTAssertEqual(windowIDs, [10, 11])
            XCTAssertEqual(unionBounds, CGRect(x: 200, y: 120, width: 720, height: 400))
            // Display starts at x=100, so sourceRect.origin.x = 200 - 100 = 100
            XCTAssertEqual(sourceRect, CGRect(x: 100, y: 120, width: 720, height: 400))
        case .desktopIndependent:
            XCTFail("Expected displayIncludingWindows when same-app popover is open")
        }

        // Stage Manager enabled -> always desktopIndependent even if popover exists
        let stageManagerPlan = LivePreviewAssociatedWindowResolver.resolvePlan(
            primaryWindowID: 10,
            primaryBounds: primaryBounds,
            pid: 500,
            windows: [primary, nearbyPopover],
            displayFrames: [display],
            stageManagerEnabled: true
        )
        XCTAssertEqual(stageManagerPlan, .desktopIndependent(windowID: 10, bounds: primaryBounds))

        // Off-screen primary (other Space) -> always desktopIndependent
        let offScreenPlan = LivePreviewAssociatedWindowResolver.resolvePlan(
            primaryWindowID: 10,
            primaryBounds: primaryBounds,
            pid: 500,
            windows: [nearbyPopover],
            displayFrames: [display],
            stageManagerEnabled: false
        )
        XCTAssertEqual(offScreenPlan, .desktopIndependent(windowID: 10, bounds: primaryBounds))
    }

    func testDedicatedCaptureNeverFallsBackToRouterSnapshotProviderAndThrottlesSteadyStateAXPolls() async throws {
        @MainActor final class State {
            var now: TimeInterval = 10.0
            var keyWindowChecks = 0
            var windowDescriptorChecks = 0
            var source: FakeLivePreviewWindowSource?
            var observedPids: [pid_t?] = []
            var geometryCallback: (@MainActor () -> Void)?
            var emittedLines: [Data] = []
        }

        let state = State()
        let identity = AXTreeProcessIdentity(
            bundleID: "com.netease.163music",
            executablePath: "/Applications/NeteaseMusic.app/Contents/MacOS/NeteaseMusic",
            launchTime: 100
        )
        let target = try XCTUnwrap(ProvenProcessTarget(pid: 3267, identity: identity))
        let routerFallbackSnapshot = WindowCapturePreviewSnapshot(
            generation: 99,
            target: makeTarget(windowID: 9999),
            frame: makeFrame(width: 1280, height: 800, sequence: 77)
        )

        let controller = LivePreviewWindowCaptureController(
            runtime: LivePreviewWindowCaptureController.Runtime(
                hasScreenRecordingPermission: { true },
                currentProcessIdentity: { _ in identity },
                currentKeyWindowID: { _ in
                    state.keyWindowChecks += 1
                    return 8623
                },
                bestWindow: { _, _ in
                    Capture.WindowCandidate(windowID: 8623, frame: CGRect(x: 100, y: 100, width: 800, height: 500))
                },
                windowDescriptors: {
                    state.windowDescriptorChecks += 1
                    return []
                },
                displayFrames: { [CGRect(x: 0, y: 0, width: 1920, height: 1080)] },
                isStageManagerEnabled: { false },
                backingScale: { _ in 2.0 },
                makeStreamSource: { target, _, _ in
                    let src = FakeLivePreviewWindowSource(targetKey: target.key)
                    state.source = src
                    return src
                },
                captureSeedFrame: { _, _, _, _ in nil },
                observeGeometry: { pid, onChange in
                    state.observedPids.append(pid)
                    if pid != nil {
                        state.geometryCallback = onChange
                    }
                },
                nowUptime: { state.now },
                retryCooldownSeconds: 1.5,
                seedRetryIntervalSeconds: 0.5,
                reconcileIntervalSeconds: 1.5
            )
        )

        // Supply a NON-NIL router fallback snapshotProvider to prove dedicated
        // capture never leaks or double-encodes from router's WindowCaptureStream.
        let streamer = LivePreviewStreamer(
            snapshotProvider: { routerFallbackSnapshot },
            captureController: controller,
            cursorPositionProvider: { CGPoint(x: 500, y: 350) },
            appMetadataLookup: { _ in ("网易云音乐", "com.netease.163music") }
        )

        let emit: (Data) -> Void = { state.emittedLines.append($0) }
        streamer.configure(
            LivePreviewConfig.normalized(enabled: true, intervalMs: 500, maxWidth: 640, jpegQuality: 0.68),
            emitter: emit
        )
        streamer.beginTurn(emitter: emit)
        streamer.setTarget(target, preferredWindowID: 8623)

        // Initial poll reconciles once; no frame yet -> must NOT emit router's fallback frame.
        await streamer.pollOnce()
        XCTAssertTrue(state.emittedLines.isEmpty, "Dedicated capture must never fall back to router snapshotProvider")
        XCTAssertEqual(state.keyWindowChecks, 1)
        XCTAssertEqual(state.windowDescriptorChecks, 1)

        // Steady-state polls within reconcileIntervalSeconds (1.5s) must skip AX/WindowServer queries
        // while still delivering live frames from the active SCStream mailbox.
        state.now = 10.2
        state.source?.frame = makeFrame(width: 640, height: 400, sequence: 1)
        await streamer.pollOnce()
        XCTAssertEqual(state.keyWindowChecks, 1, "Steady-state poll must not query AX every 100ms")
        XCTAssertEqual(state.windowDescriptorChecks, 1)
        XCTAssertEqual(state.emittedLines.count, 1)
        let liveJson = try XCTUnwrap(JSONSerialization.jsonObject(with: state.emittedLines[0]) as? [String: Any])
        XCTAssertEqual(liveJson["windowId"] as? Int, 8623)
        XCTAssertEqual(liveJson["sequence"] as? Int, 1)

        // After reconcileIntervalSeconds elapses, fallback reconciliation runs once.
        state.now = 12.0
        await streamer.pollOnce()
        XCTAssertEqual(state.keyWindowChecks, 2)
        XCTAssertEqual(state.windowDescriptorChecks, 2)

        // Updating maxWidth mid-turn marks geometry dirty immediately (even within
        // reconcileIntervalSeconds) and recreates the capture stream at the new width.
        let previousSource = try XCTUnwrap(state.source)
        state.now = 12.1
        streamer.configure(
            LivePreviewConfig.normalized(enabled: true, intervalMs: 150, maxWidth: 1_280, jpegQuality: 0.80),
            emitter: emit
        )
        await streamer.pollOnce()
        XCTAssertEqual(previousSource.retireCount, 1)
        XCTAssertEqual(state.source?.targetKey.pixelWidth, 1_280)

        // AX geometry bursts while a cadence loop is running must mark dirty for
        // the next scheduled tick without bypassing `intervalMs` with an immediate
        // extra reconciliation storm.
        state.now = 12.2
        state.geometryCallback?()
        await Task.yield()
        XCTAssertEqual(state.keyWindowChecks, 3, "AX burst must wait for the running cadence tick")
        await streamer.pollOnce()
        XCTAssertEqual(state.keyWindowChecks, 4, "Next cadence tick reconciles the dirty geometry")

        // Ending turn stops geometry observer and emits preview_stopped.
        streamer.endTurn()
        XCTAssertNil(state.observedPids.last ?? 1)
        let stopped = try XCTUnwrap(JSONSerialization.jsonObject(with: state.emittedLines.last!) as? [String: Any])
        XCTAssertEqual(stopped["event"] as? String, "preview_stopped")
    }
}

@MainActor
private final class FakeLivePreviewWindowSource: LivePreviewWindowStreamSource {
    let targetKey: WindowCaptureStreamKey
    var hasFailed = false
    var frame: WindowCaptureStreamFrame?
    var startError: Error?
    private(set) var startCount = 0
    private(set) var retireCount = 0

    init(targetKey: WindowCaptureStreamKey) {
        self.targetKey = targetKey
    }

    func start() async throws {
        startCount += 1
        if let startError {
            throw startError
        }
    }

    func latestFrame() -> WindowCaptureStreamFrame? {
        hasFailed ? nil : frame
    }

    func retire() {
        retireCount += 1
    }
}

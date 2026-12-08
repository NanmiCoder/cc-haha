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
    }
}

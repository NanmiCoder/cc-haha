import ApplicationServices
import CoreGraphics
import Foundation

/// Read-only Stage Manager state probe (mirroring Codex `StageManager.isEnabled`).
enum StageManagerDetector {
    static func isEnabled() -> Bool {
        UserDefaults(suiteName: "com.apple.WindowManager")?.bool(forKey: "GloballyEnabled") ?? false
    }
}

/// Lightweight metadata describing one WindowServer window for associated
/// sheet/popover/menu resolution without requiring Screen Recording.
struct LivePreviewWindowDescriptor: Equatable, Sendable {
    let windowID: CGWindowID
    let ownerPid: pid_t
    let layer: Int
    let bounds: CGRect
    let alpha: Double
    let isOnScreen: Bool
}

/// Decides whether live preview should use a single-window
/// `SCContentFilter(desktopIndependentWindow:)` (best for occlusion, other
/// Spaces, fullscreen, Stage Manager, and zero-restart moves) or merge the
/// primary window with associated same-app popovers/sheets/menus via
/// `SCContentFilter(display:includingWindows:)` + `sourceRect` (matching Codex's
/// `RemoteHostedPIPWindowRenderer`).
enum LivePreviewCaptureFilterPlan: Equatable, Sendable {
    case desktopIndependent(windowID: CGWindowID, bounds: CGRect)
    case displayIncludingWindows(
        displayIndex: Int,
        windowIDs: [CGWindowID],
        sourceRect: CGRect,
        unionBounds: CGRect
    )

    var primaryWindowID: CGWindowID {
        switch self {
        case let .desktopIndependent(windowID, _):
            return windowID
        case let .displayIncludingWindows(_, windowIDs, _, _):
            return windowIDs.first ?? kCGNullWindowID
        }
    }

    var associatedWindowIDs: [CGWindowID] {
        switch self {
        case .desktopIndependent:
            return []
        case let .displayIncludingWindows(_, windowIDs, _, _):
            return Array(windowIDs.dropFirst())
        }
    }

    var captureBounds: CGRect {
        switch self {
        case let .desktopIndependent(_, bounds):
            return bounds
        case let .displayIncludingWindows(_, _, _, unionBounds):
            return unionBounds
        }
    }
}

enum LivePreviewAssociatedWindowResolver {
    /// Maximum distance (points) from the primary window for an ordinary
    /// floating child/popover to be merged into the PiP capture region.
    private static let associationProximityMargin: CGFloat = 240
    /// Exclude overlay/cursor/screensaver layers above standard popups/menus.
    private static let maxAssociatedWindowLayer = 101

    static func resolvePlan(
        primaryWindowID: CGWindowID,
        primaryBounds: CGRect,
        pid: pid_t,
        windows: [LivePreviewWindowDescriptor],
        displayFrames: [CGRect],
        stageManagerEnabled: Bool = StageManagerDetector.isEnabled()
    ) -> LivePreviewCaptureFilterPlan {
        if stageManagerEnabled {
            // In macOS Stage Manager, parked/strip windows are tilted/clipped in
            // display space. Always use desktopIndependentWindow so WindowServer
            // delivers a flat, unoccluded capture of the window.
            return .desktopIndependent(windowID: primaryWindowID, bounds: primaryBounds)
        }
        guard let primaryOnScreen = windows.first(where: {
            $0.windowID == primaryWindowID && $0.ownerPid == pid && $0.isOnScreen
        }) else {
            // Off-screen (another Space, fullscreen, Stage Manager strip):
            // always use desktopIndependentWindow so WindowServer keeps
            // delivering live frames.
            return .desktopIndependent(windowID: primaryWindowID, bounds: primaryBounds)
        }

        let effectivePrimaryBounds = primaryOnScreen.bounds.width > 1 && primaryOnScreen.bounds.height > 1
            ? primaryOnScreen.bounds
            : primaryBounds

        guard let hostingDisplayIndex = bestDisplayIndex(
            for: effectivePrimaryBounds,
            displayFrames: displayFrames
        ) else {
            return .desktopIndependent(windowID: primaryWindowID, bounds: effectivePrimaryBounds)
        }
        let hostingDisplay = displayFrames[hostingDisplayIndex]
        let expandedPrimary = effectivePrimaryBounds.insetBy(
            dx: -associationProximityMargin,
            dy: -associationProximityMargin
        )

        var associated: [LivePreviewWindowDescriptor] = []
        for candidate in windows {
            guard candidate.ownerPid == pid,
                  candidate.windowID != primaryWindowID,
                  candidate.isOnScreen,
                  candidate.alpha > 0.01,
                  candidate.bounds.width > 1,
                  candidate.bounds.height > 1,
                  candidate.layer > 0,
                  candidate.layer <= maxAssociatedWindowLayer else {
                continue
            }
            let displayIntersection = candidate.bounds.intersection(hostingDisplay)
            guard !displayIntersection.isNull, !displayIntersection.isEmpty else {
                continue
            }
            // Merge attached sheets, popovers, dropdown menus, and panels near
            // or overlapping the primary window.
            guard candidate.bounds.intersects(expandedPrimary) else {
                continue
            }
            associated.append(candidate)
        }

        guard !associated.isEmpty else {
            return .desktopIndependent(windowID: primaryWindowID, bounds: effectivePrimaryBounds)
        }

        var unionRect = effectivePrimaryBounds
        for child in associated {
            unionRect = unionRect.union(child.bounds)
        }
        let clipped = unionRect.intersection(hostingDisplay)
        guard !clipped.isNull, clipped.width > 1, clipped.height > 1 else {
            return .desktopIndependent(windowID: primaryWindowID, bounds: effectivePrimaryBounds)
        }
        let sourceRect = clipped.offsetBy(dx: -hostingDisplay.minX, dy: -hostingDisplay.minY)
        let orderedIDs = [primaryWindowID] + associated.map(\.windowID).sorted()
        return .displayIncludingWindows(
            displayIndex: hostingDisplayIndex,
            windowIDs: orderedIDs,
            sourceRect: sourceRect,
            unionBounds: clipped
        )
    }

    static func liveDescriptors() -> [LivePreviewWindowDescriptor] {
        guard let raw = CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements],
            kCGNullWindowID
        ) as? [[String: Any]] else {
            return []
        }
        return raw.compactMap { entry in
            guard let pid = (entry[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                  let wid = (entry[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
                  let layer = (entry[kCGWindowLayer as String] as? NSNumber)?.intValue,
                  let boundsDict = entry[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: boundsDict),
                  bounds.width > 1,
                  bounds.height > 1 else {
                return nil
            }
            let alpha = (entry[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1.0
            let isOnScreen = (entry[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? true
            return LivePreviewWindowDescriptor(
                windowID: wid,
                ownerPid: pid,
                layer: layer,
                bounds: bounds,
                alpha: alpha,
                isOnScreen: isOnScreen
            )
        }
    }

    private static func bestDisplayIndex(
        for windowFrame: CGRect,
        displayFrames: [CGRect]
    ) -> Int? {
        var bestIndex: Int?
        var bestArea: CGFloat = 0
        for (index, displayFrame) in displayFrames.enumerated() {
            let intersection = windowFrame.intersection(displayFrame)
            guard !intersection.isNull, !intersection.isEmpty else { continue }
            let area = intersection.width * intersection.height
            if area > bestArea {
                bestArea = area
                bestIndex = index
            }
        }
        return bestIndex
    }
}

/// AX event-driven window geometry observer modeled on Codex's
/// `RemoteHostedPIPWindowGeometryObserver`.
///
/// Subscribes to move, resize, focus/main window, and child window creation/
/// destruction notifications for the targeted PID on the main run loop so
/// live preview updates immediately without polling AX 8x/sec.
@MainActor
final class LivePreviewWindowGeometryObserver {
    private static let observedNotifications: [String] = [
        kAXWindowMovedNotification as String,
        kAXWindowResizedNotification as String,
        kAXFocusedWindowChangedNotification as String,
        kAXMainWindowChangedNotification as String,
        kAXWindowCreatedNotification as String,
        kAXUIElementDestroyedNotification as String,
    ]

    private let onGeometryChange: @MainActor () -> Void
    private var observedPid: pid_t?
    private nonisolated(unsafe) var axObserver: AXObserver?
    private var observedAppElement: AXUIElement?
    private nonisolated(unsafe) var pendingDebounce: DispatchWorkItem?
    private let debounceSeconds: TimeInterval

    init(
        debounceSeconds: TimeInterval = 0.035,
        onGeometryChange: @escaping @MainActor () -> Void
    ) {
        self.debounceSeconds = debounceSeconds
        self.onGeometryChange = onGeometryChange
    }

    func observe(pid: pid_t?) {
        guard pid != observedPid else { return }
        stop()
        guard let pid, pid > 0, AXIsProcessTrusted() else { return }

        var created: AXObserver?
        let status = AXObserverCreate(
            pid,
            livePreviewAXGeometryCallback,
            &created
        )
        guard status == .success, let observer = created else { return }

        let appElement = AXUIElementCreateApplication(pid)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        var registeredAny = false
        for notification in Self.observedNotifications {
            let err = AXObserverAddNotification(
                observer,
                appElement,
                notification as CFString,
                refcon
            )
            if err == .success || err == .notificationAlreadyRegistered {
                registeredAny = true
            }
        }
        guard registeredAny else { return }

        CFRunLoopAddSource(
            CFRunLoopGetMain(),
            AXObserverGetRunLoopSource(observer),
            .commonModes
        )
        observedPid = pid
        axObserver = observer
        observedAppElement = appElement
    }

    func stop() {
        pendingDebounce?.cancel()
        pendingDebounce = nil
        if let observer = axObserver {
            if let appElement = observedAppElement {
                for notification in Self.observedNotifications {
                    AXObserverRemoveNotification(observer, appElement, notification as CFString)
                }
            }
            CFRunLoopRemoveSource(
                CFRunLoopGetMain(),
                AXObserverGetRunLoopSource(observer),
                .commonModes
            )
        }
        axObserver = nil
        observedAppElement = nil
        observedPid = nil
    }

    fileprivate func scheduleNotification() {
        pendingDebounce?.cancel()
        let work = DispatchWorkItem { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.observedPid != nil else { return }
                self.onGeometryChange()
            }
        }
        pendingDebounce = work
        DispatchQueue.main.asyncAfter(deadline: .now() + debounceSeconds, execute: work)
    }

    deinit {
        pendingDebounce?.cancel()
        if let observer = axObserver {
            CFRunLoopRemoveSource(
                CFRunLoopGetMain(),
                AXObserverGetRunLoopSource(observer),
                .commonModes
            )
        }
    }
}

private func livePreviewAXGeometryCallback(
    _ observer: AXObserver,
    _ element: AXUIElement,
    _ notification: CFString,
    _ refcon: UnsafeMutableRawPointer?
) {
    guard let refcon else { return }
    let target = Unmanaged<LivePreviewWindowGeometryObserver>
        .fromOpaque(refcon)
        .takeUnretainedValue()
    Task { @MainActor in
        target.scheduleNotification()
    }
}

import AppKit
import WebKit

/// Track the physical touch only. WebKit still receives the original scroll
/// events so that tables, boards and editors keep their own scrolling.
final class WorkspaceWebView: WKWebView {
    var historySwipe: ((String, CGPoint) -> Void)?

    private struct Swipe {
        let origin: CGPoint
        var distance: CGFloat = 0
        var vertical: CGFloat = 0
        var armed = false
    }

    private var tracking: Swipe?

    // Fractions of the view map to CSS pixels even at a custom page zoom.
    private func startPoint(_ event: NSEvent) -> CGPoint {
        let p = convert(event.locationInWindow, from: nil)
        return CGPoint(x: p.x / bounds.width, y: (isFlipped ? p.y : bounds.height - p.y) / bounds.height)
    }

    private func finish(_ commit: Bool) {
        if let tracking, tracking.armed {
            historySwipe?(commit ? "commit" : "cancel", tracking.origin)
        }
        tracking = nil
    }

    private func direction(_ delta: CGFloat) -> String? {
        if delta > 0 && canGoBack { return "back" }
        if delta < 0 && canGoForward { return "forward" }
        return nil
    }

    // macOS can deliver a discrete swipe instead of a phased two-finger scroll.
    override func swipe(with event: NSEvent) {
        guard tracking == nil, !bounds.isEmpty, magnification == 1,
            abs(event.deltaX) > abs(event.deltaY), let action = direction(event.deltaX)
        else { return }
        let origin = startPoint(event)
        historySwipe?(action, origin)
        historySwipe?("commit", origin)
    }

    override func scrollWheel(with event: NSEvent) {
        super.scrollWheel(with: event)
        guard event.momentumPhase.isEmpty else { return }
        guard event.hasPreciseScrollingDeltas, !event.phase.isEmpty,
            event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty,
            !bounds.isEmpty, magnification == 1, !event.phase.contains(.cancelled)
        else {
            finish(false)
            return
        }
        if event.phase.contains(.began) {
            finish(false)
            guard NSEvent.isSwipeTrackingFromScrollEventsEnabled else { return }
            tracking = Swipe(origin: startPoint(event))
        }
        guard var current = tracking else { return }
        let previous = current.distance
        current.distance += event.scrollingDeltaX
        current.vertical += abs(event.scrollingDeltaY)
        let distance = abs(current.distance)
        // Reject vertical scrolling and a reversal through the starting point.
        if current.vertical > max(8, distance * 0.65) || (current.armed && previous * current.distance < 0) {
            finish(false)
            return
        }
        let threshold = min(120, max(72, bounds.width * 0.09))
        if distance >= threshold, let action = direction(current.distance) {
            if !current.armed { historySwipe?(action, current.origin) }
            current.armed = true
        } else if current.armed {
            historySwipe?("cancel", current.origin)
            current.armed = false
        }
        tracking = current
        if event.phase.contains(.ended) { finish(true) }
    }
}

#if os(iOS)
import UIKit

/// Watches the app's windows for taps and passes on where they were, never what
/// was there. It only listens: buttons and gestures work as before. The keyboard
/// has a window of its own, which is left out, so nothing typed is ever seen.
@MainActor
final class Taps: NSObject, UIGestureRecognizerDelegate {
    private static var shared: Taps?
    private let engine: Engine
    private let watched = NSHashTable<UIWindow>.weakObjects()

    static func observe(_ engine: Engine) {
        guard shared == nil else { return }
        let taps = Taps(engine)
        shared = taps
        NotificationCenter.default.addObserver(
            taps, selector: #selector(windowAppeared), name: UIWindow.didBecomeKeyNotification, object: nil)
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            scene.windows.filter(\.isKeyWindow).forEach(taps.watch)
        }
    }

    private init(_ engine: Engine) { self.engine = engine }

    @objc private func windowAppeared(_ note: Notification) {
        if let window = note.object as? UIWindow { watch(window) }
    }

    private func watch(_ window: UIWindow) {
        guard window.windowLevel == .normal, !watched.contains(window) else { return }
        watched.add(window)
        let recognizer = UITapGestureRecognizer(target: self, action: #selector(tapped))
        recognizer.cancelsTouchesInView = false
        recognizer.delaysTouchesEnded = false
        recognizer.delegate = self
        window.addGestureRecognizer(recognizer)
    }

    @objc private func tapped(_ recognizer: UITapGestureRecognizer) {
        guard let size = recognizer.view?.bounds.size, size.width > 0, size.height > 0 else { return }
        // A phone held sideways shows another layout than the picture of the screen.
        if UIDevice.current.userInterfaceIdiom == .phone, size.width > size.height { return }
        let point = recognizer.location(in: recognizer.view)
        engine.tap(x: point.x / size.width, y: point.y / size.height)
    }

    func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { true }
}
#endif

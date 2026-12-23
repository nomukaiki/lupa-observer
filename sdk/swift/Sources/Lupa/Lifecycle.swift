import Foundation
#if os(iOS) || os(tvOS) || os(visionOS)
import UIKit
#elseif os(watchOS)
import WatchKit
#elseif os(macOS)
import AppKit
#endif

/// Records `app_open` when the app comes to the front, and sends what is waiting when it leaves.
enum Lifecycle {
    static func observe(_ engine: Engine) {
        #if os(iOS) || os(tvOS) || os(visionOS)
        observe(engine, opened: UIApplication.didBecomeActiveNotification, closed: UIApplication.didEnterBackgroundNotification)
        #elseif os(watchOS)
        observe(engine, opened: WKApplication.didBecomeActiveNotification, closed: WKApplication.didEnterBackgroundNotification)
        #elseif os(macOS)
        // Switching windows is not leaving the app, so on a Mac it opens once per launch.
        observe(engine, opened: NSApplication.didBecomeActiveNotification, closed: NSApplication.willTerminateNotification)
        #endif
    }

    #if canImport(Darwin)
    private static func observe(_ engine: Engine, opened: Notification.Name, closed: Notification.Name) {
        // An iPhone app also becomes active after a phone call or Control Centre: count only a return from the background.
        let isOpen = Locked(false)
        let center = NotificationCenter.default
        center.addObserver(forName: opened, object: nil, queue: nil) { _ in
            let wasOpen = isOpen.withLock { open in
                defer { open = true }
                return open
            }
            if !wasOpen { engine.add(type: .track, name: "app_open") }
        }
        center.addObserver(forName: closed, object: nil, queue: nil) { _ in
            isOpen.withLock { $0 = false }
            #if os(macOS)
            // The process is ending. Events are on disk; the next launch sends them.
            engine.flush()
            #else
            flushInBackground(engine)
            #endif
        }
    }

    #if !os(macOS)
    /// Asks the system for a few seconds more, so the last events do not wait for the next launch.
    private static func flushInBackground(_ engine: Engine) {
        let done = DispatchSemaphore(value: 0)
        ProcessInfo.processInfo.performExpiringActivity(withReason: "Sending usage events") { expired in
            if expired {
                done.signal()
            } else {
                engine.flush { done.signal() }
                _ = done.wait(timeout: .now() + 15)
            }
        }
    }
    #endif
    #endif
}

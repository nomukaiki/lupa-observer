import Foundation

/// Sends an app's usage events to Lupa.
///
/// Start it once, early, and call the rest from anywhere and any thread:
///
///     Lupa.start(writeKey: "lw_...", endpoint: URL(string: "https://lupa.observer")!)
///     Lupa.screen("Trips")
///     Lupa.track("trip_added", ["from": "LST", "stops": 3])
///
/// Calls return at once: the work happens on a background queue. Events are kept
/// on disk until Lupa has them, so nothing is lost offline. Before `start`,
/// calls do nothing, which also keeps previews and tests quiet.
public enum Lupa {
    private static let current = Locked<Engine?>(nil)

    /// - Parameters:
    ///   - writeKey: Says which app the events belong to. Not a secret.
    ///   - endpoint: Where Lupa runs.
    ///   - requiresConsent: Store and send nothing until ``optIn()`` is called.
    ///   - recordsTaps: Record where on a screen people tap, for the heatmaps. Never what is
    ///     there or who tapped. Works on iPhone and iPad, on screens that have a name.
    public static func start(writeKey: String, endpoint: URL, requiresConsent: Bool = false, recordsTaps: Bool = false) {
        let engine: Engine? = current.withLock { current -> Engine? in
            guard current == nil else { return nil }
            let engine = Engine(
                writeKey: writeKey,
                requiresConsent: requiresConsent,
                context: .device,
                defaults: .standard,
                directory: storageDirectory,
                transport: httpTransport(to: endpoint)
            )
            current = engine
            return engine
        }
        guard let engine else { return }
        engine.start()
        Lifecycle.observe(engine)
        #if os(iOS)
        if recordsTaps { Task { @MainActor in Taps.observe(engine) } }
        #endif
    }

    /// Records something a person did, such as `"trip_added"`.
    ///
    /// Leave out anything that says who or where someone is: names, email
    /// addresses, coordinates, free text they typed.
    public static func track(_ name: String, _ properties: [String: any LupaValue] = [:]) {
        engine?.add(type: .track, name: name, properties: properties)
    }

    /// Records that a screen was shown. In SwiftUI, use `.lupaScreen("Trips")`.
    public static func screen(_ name: String, _ properties: [String: any LupaValue] = [:]) {
        engine?.screen(name, window: window, properties: properties)
    }

    static func appeared(_ name: String, id: UUID) { engine?.screen(name, id: id, window: window) }
    static func disappeared(id: UUID) { engine?.screenClosed(id: id) }

    /// Only where a screen has several layouts.
    private static var window: Size? {
        #if os(iOS)
        Size.frontWindow
        #else
        nil
        #endif
    }

    /// Ties this device to a signed-in person, so that their iPhone, Watch, Mac
    /// and web use count as one. Give an internal id, never an email address or a name.
    public static func identify(_ userID: String) {
        engine?.identify(userID)
    }

    /// Forgets the person and starts as a new one. Call it on sign-out.
    public static func reset() {
        engine?.reset()
    }

    /// Stops collecting, and deletes what is stored on this device. Remembered between launches.
    public static func optOut() {
        engine?.optOut()
    }

    /// Starts collecting, after ``optOut()`` or with `requiresConsent`.
    public static func optIn() {
        engine?.optIn()
    }

    /// Sends what is waiting now rather than within a few seconds.
    public static func flush() {
        engine?.flush()
    }

    /// Per app, because Mac apps outside the sandbox share one Application Support folder.
    private static var storageDirectory: URL {
        let files = FileManager.default
        let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? files.temporaryDirectory
        return support.appendingPathComponent("Lupa/\(Bundle.main.bundleIdentifier ?? "app")", isDirectory: true)
    }

    private static var engine: Engine? { current.withLock { $0 } }
}

/// What an event property can hold.
public protocol LupaValue: Encodable, Sendable {}
extension String: LupaValue {}
extension Int: LupaValue {}
extension Double: LupaValue {}
extension Bool: LupaValue {}

final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) { self.value = value }

    func withLock<Result>(_ body: (inout Value) -> Result) -> Result {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}

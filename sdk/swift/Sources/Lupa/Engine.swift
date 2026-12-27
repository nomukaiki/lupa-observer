import Foundation

/// Hands a request body to the server and reports the HTTP status, or nil when there was no answer.
typealias Transport = @Sendable (_ body: Data, _ completion: @escaping @Sendable (Int?) -> Void) -> Void

/// Everything behind the public calls. All state is touched only on `queue`,
/// which is what makes the unchecked Sendable true.
final class Engine: @unchecked Sendable {
    static let batchSize = 20
    static let maxPending = 1_000
    static let sessionLength: TimeInterval = 30 * 60

    private enum Key {
        static let anonymousID = "lupa.anonymous_id"
        static let userID = "lupa.user_id"
        static let session = "lupa.session"
        static let sessionLast = "lupa.session_last"
        static let consent = "lupa.consent"
    }

    private let queue = DispatchQueue(label: "observer.lupa.sdk", qos: .utility)
    private let writeKey: String
    private let requiresConsent: Bool
    private let context: Context
    private let defaults: UserDefaults
    private let file: EventFile
    private let transport: Transport
    private let flushInterval: TimeInterval
    private let now: @Sendable () -> Date

    /// Encoded events, oldest first. `file` holds the same.
    private var pending: [Data] = []
    /// How many events at the front of `pending` are on their way.
    private var inFlight = 0
    private var failures = 0
    private var timer: DispatchWorkItem?
    private var whenIdle: [@Sendable () -> Void] = []
    /// The screens showing now, the front one last. One recorded by name alone has no id.
    private var screens: [(id: UUID?, name: String)] = []

    init(
        writeKey: String,
        requiresConsent: Bool,
        context: Context,
        defaults: UserDefaults,
        directory: URL,
        flushInterval: TimeInterval = 5,
        now: @escaping @Sendable () -> Date = { Date() },
        transport: @escaping Transport
    ) {
        self.writeKey = writeKey
        self.requiresConsent = requiresConsent
        self.context = context
        self.defaults = defaults
        self.file = EventFile(directory: directory)
        self.flushInterval = flushInterval
        self.now = now
        self.transport = transport
    }

    /// Picks up what the last run could not send.
    func start() {
        queue.async { [self] in
            // Events tracked right after start() are behind this in the queue, so `pending` is empty here.
            pending = file.read()
            guard !pending.isEmpty else { return }
            // Without a damaged last line, which the next append would run into.
            file.write(pending)
            schedule(after: flushInterval)
        }
    }

    func add(type: Event.Kind, name: String, page: String? = nil, properties: [String: any LupaValue] = [:]) {
        let time = now()
        queue.async { [self] in append(type: type, name: name, page: page, properties: properties, time: time) }
    }

    /// Records a screen view and makes it the one that taps and events belong to.
    func screen(_ name: String, id: UUID? = nil, properties: [String: any LupaValue] = [:]) {
        let time = now()
        queue.async { [self] in
            screens.removeAll { $0.id == id }
            screens.append((id, name))
            append(type: .screen, name: "screen_view", page: name, properties: properties, time: time)
        }
    }

    func screenClosed(id: UUID) {
        queue.async { [self] in screens.removeAll { $0.id == id } }
    }

    /// Where on the front screen, from 0 to 1.
    func tap(x: Double, y: Double) {
        let time = now()
        queue.async { [self] in
            guard isEnabled, let page = screens.last?.name, (0...1).contains(x), (0...1).contains(y) else { return }
            enqueue(Tap(id: UUID().uuidString.lowercased(), timestamp: Self.timestamp(time), page: page, x: x, y: y))
        }
    }

    func identify(_ userID: String) {
        let time = now()
        queue.async { [self] in
            guard isEnabled, !userID.isEmpty else { return }
            // Apps call this on every launch; once per person is enough.
            guard defaults.string(forKey: Key.userID) != userID else { return }
            defaults.set(userID, forKey: Key.userID)
            append(type: .identify, name: "identify", page: nil, properties: [:], time: time)
        }
    }

    func reset() {
        queue.async { [self] in forgetPerson() }
    }

    func optOut() {
        queue.async { [self] in
            defaults.set(false, forKey: Key.consent)
            forgetPerson()
            // What is on its way cannot be called back; its answer finds nothing left to remove.
            pending = []
            inFlight = 0
            file.write([])
            timer?.cancel()
            timer = nil
        }
    }

    func optIn() {
        queue.async { [self] in defaults.set(true, forKey: Key.consent) }
    }

    /// Sends what is waiting. `completion` runs when nothing is left to do for now: all sent, or a send failed.
    func flush(completion: (@Sendable () -> Void)? = nil) {
        queue.async { [self] in
            if let completion { whenIdle.append(completion) }
            send()
        }
    }

    // MARK: - On the queue

    private var isEnabled: Bool {
        defaults.object(forKey: Key.consent) as? Bool ?? !requiresConsent
    }

    private func append(type: Event.Kind, name: String, page: String?, properties: [String: any LupaValue], time: Date) {
        guard isEnabled, !name.isEmpty else { return }
        let event = Event(
            id: UUID().uuidString.lowercased(),
            type: type,
            name: name,
            timestamp: Self.timestamp(time),
            anonymousID: anonymousID(),
            userID: defaults.string(forKey: Key.userID),
            sessionID: sessionID(at: time),
            page: page ?? screens.last?.name,
            properties: properties.mapValues(AnyValue.init)
        )
        enqueue(event)
    }

    private func enqueue(_ event: some Encodable) {
        guard let data = try? Self.encoder.encode(event) else { return }
        pending.append(data)
        if pending.count > Self.maxPending, inFlight == 0 {
            // Long offline: keep the newest. Drop a tenth, not one, so the file is not rewritten for each event.
            pending.removeFirst(Self.maxPending / 10)
            file.write(pending)
        } else {
            file.append(data)
        }
        if pending.count >= Self.batchSize, failures == 0 { send() } else { schedule(after: flushInterval) }
    }

    private func send() {
        guard inFlight == 0 else { return }
        timer?.cancel()
        timer = nil
        guard !pending.isEmpty else { return finishIdle() }
        let batch = Array(pending.prefix(Self.batchSize))
        guard let body = body(for: batch) else { return finishIdle() }
        inFlight = batch.count
        transport(body) { [self] status in
            queue.async { [self] in sent(batch: batch, status: status) }
        }
    }

    private func sent(batch: [Data], status: Int?) {
        // Opting out while this was on its way emptied the queue, perhaps for new events.
        guard inFlight == batch.count, pending.starts(with: batch) else { return finishIdle() }
        inFlight = 0
        guard Self.isSettled(status) else {
            failures += 1
            schedule(after: min(300, flushInterval * pow(2, Double(failures))) * Double.random(in: 0.5...1))
            return finishIdle()
        }
        failures = 0
        pending.removeFirst(batch.count)
        file.write(pending)
        send()
    }

    /// Stored, or refused in a way that sending again cannot change.
    static func isSettled(_ status: Int?) -> Bool {
        guard let status else { return false }
        return status < 500 && status != 408 && status != 429
    }

    private func schedule(after seconds: TimeInterval) {
        guard timer == nil, inFlight == 0 else { return }
        let item = DispatchWorkItem { [weak self] in self?.send() }
        timer = item
        queue.asyncAfter(deadline: .now() + seconds, execute: item)
    }

    private func finishIdle() {
        let callbacks = whenIdle
        whenIdle = []
        callbacks.forEach { $0() }
    }

    private func body(for batch: [Data]) -> Data? {
        struct Envelope: Encodable {
            let write_key: String
            let sent_at: String
            let context: Context
        }
        let envelope = Envelope(write_key: writeKey, sent_at: Self.timestamp(now()), context: context)
        guard var body = try? Self.encoder.encode(envelope) else { return nil }
        // The events are JSON already: put them in as they are.
        body.removeLast()
        body.append(contentsOf: Data(#","events":["#.utf8))
        body.append(contentsOf: batch.joined(separator: Data(",".utf8)))
        body.append(contentsOf: Data("]}".utf8))
        return body
    }

    private func anonymousID() -> String {
        if let id = defaults.string(forKey: Key.anonymousID) { return id }
        let id = UUID().uuidString.lowercased()
        defaults.set(id, forKey: Key.anonymousID)
        return id
    }

    /// A new session starts after half an hour without events.
    private func sessionID(at time: Date) -> String {
        let last = defaults.double(forKey: Key.sessionLast)
        defaults.set(time.timeIntervalSince1970, forKey: Key.sessionLast)
        if let id = defaults.string(forKey: Key.session), time.timeIntervalSince1970 - last < Self.sessionLength { return id }
        let id = UUID().uuidString.lowercased()
        defaults.set(id, forKey: Key.session)
        return id
    }

    private func forgetPerson() {
        for key in [Key.anonymousID, Key.userID, Key.session, Key.sessionLast] { defaults.removeObject(forKey: key) }
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.nonConformingFloatEncodingStrategy = .convertToString(positiveInfinity: "inf", negativeInfinity: "-inf", nan: "nan")
        return encoder
    }()

    private static func timestamp(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
}

/// The waiting events on disk, one JSON object per line, so adding one is a short append.
struct EventFile {
    private let directory: URL
    private var url: URL { directory.appendingPathComponent("events.jsonl") }

    init(directory: URL) { self.directory = directory }

    func read() -> [Data] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        // A line cut short by a crash is not JSON: leave it out rather than spoil a batch.
        return data.split(separator: UInt8(ascii: "\n")).map { Data($0) }.filter {
            (try? JSONSerialization.jsonObject(with: $0)) != nil
        }
    }

    func append(_ event: Data) {
        guard let handle = try? FileHandle(forWritingTo: url) else { return write([event]) }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: event + Data("\n".utf8))
    }

    func write(_ events: [Data]) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try? events.map { $0 + Data("\n".utf8) }.reduce(Data(), +).write(to: url, options: .atomic)
    }
}

import Foundation
import Testing
@testable import Lupa

/// A server that answers with the given statuses in turn, then 202. nil is no connection.
private final class FakeServer: Sendable {
    private let state = Locked<(answers: [Int?], bodies: [Data])>(([], []))

    init(_ answers: [Int?] = []) { state.withLock { $0.answers = answers } }

    var transport: Transport {
        { [state] body, completion in
            let answer = state.withLock { state -> Int? in
                state.bodies.append(body)
                return state.answers.isEmpty ? 202 : state.answers.removeFirst()
            }
            completion(answer)
        }
    }

    var batches: [[String: Any]] {
        state.withLock { $0.bodies }.map { try! JSONSerialization.jsonObject(with: $0) as! [String: Any] }
    }

    var events: [[String: Any]] { batches.flatMap { $0["events"] as! [[String: Any]] } }
    func values(_ key: String) -> [String?] { events.map { $0[key] as? String } }
}

/// One installation of an app: its files and settings outlive an engine, as they do a launch.
private final class Device {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let suite = "lupa-tests-\(UUID().uuidString)"
    let clock = Locked(Date(timeIntervalSince1970: 1_800_000_000))

    func launch(_ server: FakeServer, requiresConsent: Bool = false) -> Engine {
        let engine = Engine(
            writeKey: "lw_test",
            requiresConsent: requiresConsent,
            context: Context(platform: "ios", appVersion: "1.2", os: "iOS", osVersion: "18.1", device: "iPhone17,1", locale: "en-GB"),
            defaults: UserDefaults(suiteName: suite)!,
            directory: directory,
            flushInterval: 600, // Tests flush by hand.
            now: { [clock] in clock.withLock { $0 } },
            transport: server.transport
        )
        engine.start()
        return engine
    }

    deinit {
        try? FileManager.default.removeItem(at: directory)
        UserDefaults().removePersistentDomain(forName: suite)
    }
}

private extension Engine {
    func flushed() async {
        await withCheckedContinuation { done in flush { done.resume() } }
    }
}

@Test func sendsTheFormatTheCollectorReads() async throws {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server)
    engine.screen("Trips")
    engine.add(type: .track, name: "trip_added", properties: ["from": "LST", "stops": 3, "direct": true, "km": 1.5])
    await engine.flushed()

    let batch = try #require(server.batches.first)
    #expect(batch["write_key"] as? String == "lw_test")
    #expect(batch["sent_at"] as? String == "2027-01-15T08:00:00.000Z")
    let context = try #require(batch["context"] as? [String: String])
    #expect(context["platform"] == "ios")
    #expect(context["app_version"] == "1.2")
    #expect(context["sdk_name"] == "lupa-swift")

    #expect(server.values("type") == ["screen", "track"])
    #expect(server.values("page") == ["Trips", "Trips"])
    #expect(server.values("timestamp")[0] == "2027-01-15T08:00:00.000Z")
    let properties = try #require(server.events[1]["properties"] as? [String: Any])
    #expect(properties["from"] as? String == "LST")
    #expect(properties["stops"] as? Int == 3)
    #expect(properties["direct"] as? Bool == true)
    #expect(properties["km"] as? Double == 1.5)
}

@Test func eventsSurviveBeingOfflineAndARelaunch() async {
    let device = Device()
    let offline = FakeServer([nil])
    let first = device.launch(offline)
    first.add(type: .track, name: "one")
    first.add(type: .track, name: "two")
    await first.flushed()

    let online = FakeServer()
    let second = device.launch(online)
    second.add(type: .track, name: "three")
    await second.flushed()
    #expect(online.values("name") == ["one", "two", "three"])
    #expect(Array(online.values("id").prefix(2)) == offline.values("id"), "the same id lets the server drop a copy")

    let nothingLeft = FakeServer()
    await device.launch(nothingLeft).flushed()
    #expect(nothingLeft.batches.isEmpty)
}

@Test func aDamagedLineDoesNotSpoilTheRest() async throws {
    let server = FakeServer(), device = Device()
    try FileManager.default.createDirectory(at: device.directory, withIntermediateDirectories: true)
    try Data("{\"id\":\"a\",\"name\":\"kept\"}\n{\"id\":\"b\",\"na".utf8).write(to: device.directory.appendingPathComponent("events.jsonl"))
    await device.launch(server).flushed()
    #expect(server.values("name") == ["kept"])
}

@Test func sendsInOrderInBatches() async {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server)
    for i in 0..<45 { engine.add(type: .track, name: "event_\(i)") }
    await engine.flushed()
    #expect(server.values("name") == (0..<45).map { "event_\($0)" })
    #expect(server.batches.allSatisfy { ($0["events"] as! [Any]).count <= Engine.batchSize })
}

@Test func triesAgainOnlyWhenItCanHelp() {
    #expect([nil, 408, 429, 500, 503].allSatisfy { !Engine.isSettled($0) })
    #expect([202, 400, 401, 403, 413].allSatisfy { Engine.isSettled($0) })
}

@Test func identifyLastsUntilReset() async {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server)
    engine.add(type: .track, name: "before")
    engine.identify("user-7")
    engine.identify("user-7") // As on every launch.
    engine.add(type: .track, name: "in")
    engine.reset()
    engine.add(type: .track, name: "out")
    await engine.flushed()
    #expect(server.values("name") == ["before", "identify", "in", "out"])
    #expect(server.values("user_id") == [nil, "user-7", "user-7", nil])
    let ids = server.values("anonymous_id")
    #expect(ids[0] == ids[2])
    #expect(ids[2] != ids[3])
}

@Test func aSessionEndsAfterHalfAnHour() async {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server)
    for minutes in [0.0, 29, 29, 31] {
        device.clock.withLock { $0 += minutes * 60 }
        engine.add(type: .track, name: "tap")
    }
    await engine.flushed()
    let sessions = server.values("session_id")
    #expect(Set(sessions.prefix(3)).count == 1)
    #expect(sessions[3] != sessions[2])
}

@Test func optOutDeletesAndIsRemembered() async {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server)
    engine.add(type: .track, name: "waiting")
    engine.optOut()
    engine.add(type: .track, name: "refused")
    await engine.flushed()
    let relaunched = device.launch(server)
    relaunched.add(type: .track, name: "still refused")
    await relaunched.flushed()
    #expect(server.batches.isEmpty)

    relaunched.optIn()
    relaunched.add(type: .track, name: "welcome back")
    await relaunched.flushed()
    #expect(server.values("name") == ["welcome back"])
}

@Test func consentComesFirstWhenRequired() async {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server, requiresConsent: true)
    engine.add(type: .track, name: "early")
    engine.identify("user-7")
    engine.optIn()
    engine.add(type: .track, name: "allowed")
    await engine.flushed()
    #expect(server.values("name") == ["allowed"])
    #expect(server.values("user_id") == [nil])
}

@Test func aTapBelongsToTheFrontScreenAndToNobody() async throws {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server)
    let trips = UUID(), sheet = UUID()
    engine.tap(x: 0.1, y: 0.1) // No screen has a name yet.
    engine.screen("Trips", id: trips)
    engine.screen("Add trip", id: sheet)
    engine.tap(x: 0.5, y: 0.25)
    engine.screenClosed(id: sheet)
    engine.tap(x: 0.5, y: 0.75)
    engine.tap(x: 1.5, y: 0.5)
    await engine.flushed()

    let taps = server.events.filter { $0["type"] as? String == "tap" }
    #expect(taps.map { $0["page"] as? String } == ["Add trip", "Trips"])
    #expect(taps.map { $0["y"] as? Double } == [0.25, 0.75])
    #expect(try Set(#require(taps.first).keys) == ["id", "type", "timestamp", "page", "x", "y"])
}

@Test func tapsNeedConsentToo() async {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server, requiresConsent: true)
    engine.screen("Trips")
    engine.tap(x: 0.5, y: 0.5)
    await engine.flushed()
    #expect(server.batches.isEmpty)
}

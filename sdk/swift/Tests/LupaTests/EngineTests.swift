import Foundation
import Testing
@testable import Lupa

/// The fields of a protobuf message, by number. Enough to look at what was sent.
private func fields(_ data: Data) -> [(Int, Any)] {
    var rest = Array(data)[...]
    func varint() -> UInt64 {
        var value: UInt64 = 0, shift: UInt64 = 0
        while let byte = rest.popFirst() {
            value |= UInt64(byte & 127) << shift
            shift += 7
            if byte < 128 { break }
        }
        return value
    }
    var found: [(Int, Any)] = []
    while !rest.isEmpty {
        let tag = varint()
        switch tag & 7 {
        case 0: found.append((Int(tag >> 3), varint()))
        case 1:
            found.append((Int(tag >> 3), Double(bitPattern: rest.prefix(8).reversed().reduce(0) { $0 << 8 | UInt64($1) })))
            rest = rest.dropFirst(8)
        default:
            let length = Int(varint())
            found.append((Int(tag >> 3), Data(rest.prefix(length))))
            rest = rest.dropFirst(length)
        }
    }
    return found
}

private func readTime(_ data: Data) -> Date {
    let parts = Dictionary(uniqueKeysWithValues: fields(data).map { ($0.0, Double($0.1 as! UInt64)) })
    return Date(timeIntervalSince1970: (parts[1] ?? 0) + (parts[2] ?? 0) / 1e9)
}

/// Names the fields as proto/lupa/v1/collector.proto does.
private func read(_ data: Data, _ names: [Int: String]) -> [String: Any] {
    var result: [String: Any] = [:]
    for (number, value) in fields(data) {
        let name = names[number]!
        if name == "timestamp" || name == "sent_at" {
            result[name] = readTime(value as! Data)
        } else if name == "properties" {
            var properties: [String: Any] = [:]
            for (_, entry) in fields(value as! Data) {
                let pair = fields(entry as! Data)
                let (kind, inner) = fields(pair[1].1 as! Data)[0]
                properties[String(decoding: pair[0].1 as! Data, as: UTF8.self)] =
                    kind == 4 ? (inner as! UInt64 == 1) : kind == 3 ? String(decoding: inner as! Data, as: UTF8.self) : inner
            }
            result[name] = properties
        } else if let text = value as? Data {
            result[name] = String(decoding: text, as: UTF8.self)
        } else {
            result[name] = value
        }
    }
    return result
}

private let phone = Size(width: 393, height: 852)

private func readBatch(_ data: Data) -> [String: Any] {
    var batch: [String: Any] = [:], events: [[String: Any]] = [], taps: [[String: Any]] = []
    for (number, value) in fields(data) {
        let value = value as! Data
        switch number {
        case 1: batch["write_key"] = String(decoding: value, as: UTF8.self)
        case 2: batch["sent_at"] = readTime(value)
        case 3: batch["context"] = read(value, [1: "platform", 2: "app_version", 3: "os", 4: "os_version", 5: "device", 6: "locale", 7: "sdk_name", 8: "sdk_version"])
        case 4:
            var event = read(value, [1: "id", 2: "type", 3: "name", 4: "timestamp", 5: "anonymous_id", 6: "user_id", 7: "session_id", 8: "page", 11: "properties", 12: "window"])
            event["type"] = ["", "track", "page", "screen", "identify"][Int(event["type"] as? UInt64 ?? 0)]
            events.append(event)
        default:
            var tap = read(value, [1: "id", 2: "timestamp", 3: "page", 4: "x", 5: "y", 6: "window"])
            tap["type"] = "tap"
            taps.append(tap)
        }
    }
    batch["events"] = events
    batch["taps"] = taps
    return batch
}

/// A server that answers with the given statuses in turn, then 200. nil is no connection.
private final class FakeServer: Sendable {
    private let state = Locked<(answers: [Int?], bodies: [Data])>(([], []))

    init(_ answers: [Int?] = []) { state.withLock { $0.answers = answers } }

    var transport: Transport {
        { [state] body, completion in
            let answer = state.withLock { state -> Int? in
                state.bodies.append(body)
                return state.answers.isEmpty ? 200 : state.answers.removeFirst()
            }
            completion(answer)
        }
    }

    var batches: [[String: Any]] {
        state.withLock { $0.bodies }.map(readBatch)
    }

    var events: [[String: Any]] { batches.flatMap { $0["events"] as! [[String: Any]] + ($0["taps"] as! [[String: Any]]) } }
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
    #expect(batch["sent_at"] as? Date == Date(timeIntervalSince1970: 1_800_000_000))
    let context = try #require(batch["context"] as? [String: String])
    #expect(context["platform"] == "ios")
    #expect(context["app_version"] == "1.2")
    #expect(context["sdk_name"] == "lupa-swift")

    #expect(server.values("type") == ["screen", "track"])
    #expect(server.values("page") == ["Trips", "Trips"])
    #expect(server.events[0]["timestamp"] as? Date == Date(timeIntervalSince1970: 1_800_000_000))
    let properties = try #require(server.events[1]["properties"] as? [String: Any])
    #expect(properties["from"] as? String == "LST")
    #expect(properties["stops"] as? Double == 3)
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
    try Data("{\"id\":\"a\",\"type\":\"track\",\"name\":\"kept\"}\n{\"id\":\"b\",\"na".utf8).write(to: device.directory.appendingPathComponent("events.jsonl"))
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
    #expect([nil, 404, 405, 408, 429, 500, 503].allSatisfy { !Engine.isSettled($0) })
    #expect([200, 400, 401, 403, 413].allSatisfy { Engine.isSettled($0) })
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
    engine.tap(x: 0.1, y: 0.1, window: phone) // No screen has a name yet.
    engine.screen("Trips", id: trips, window: phone)
    engine.screen("Add trip", id: sheet, window: phone)
    engine.tap(x: 0.5, y: 0.25, window: phone)
    engine.screenClosed(id: sheet)
    engine.tap(x: 0.5, y: 0.75, window: phone)
    engine.tap(x: 1.5, y: 0.5, window: phone)
    await engine.flushed()

    let taps = server.events.filter { $0["type"] as? String == "tap" }
    #expect(taps.map { $0["page"] as? String } == ["Add trip", "Trips"])
    #expect(taps.map { $0["y"] as? Double } == [0.25, 0.75])
    #expect(try Set(#require(taps.first).keys) == ["id", "type", "timestamp", "page", "x", "y", "window"])
}

@Test func tapsNeedConsentToo() async {
    let server = FakeServer(), device = Device()
    let engine = device.launch(server, requiresConsent: true)
    engine.screen("Trips")
    engine.tap(x: 0.5, y: 0.5, window: phone)
    await engine.flushed()
    #expect(server.batches.isEmpty)
}

@Test func writesWhatTheContractSays() throws {
    let time = #""timestamp":"2027-01-15T08:00:00.250Z""#
    let events = [
        #"{"id":"e-1","type":"screen","name":"screen_view",\#(time),"anonymous_id":"anon","user_id":"user-7","session_id":"s","page":"Trips","window":{"width":393,"height":852},"properties":{}}"#,
        #"{"id":"e-2","type":"track","name":"trip_added",\#(time),"anonymous_id":"anon","session_id":"s","properties":{"stops":300,"from":"São Bento 🚆","km":1.5,"direct":true,"none":""}}"#,
        #"{"id":"t-1","type":"tap",\#(time),"page":"Trips","x":0,"y":0.75,"window":{"width":393,"height":852}}"#,
        #"{"id":"e-3","type":"identify","name":"identify",\#(time),"anonymous_id":"anon","user_id":"user-7","session_id":"s","properties":{}}"#,
    ]
    var context = Context(platform: "ios", appVersion: "1.2", os: "iOS", osVersion: "18.1", device: "iPhone17,1", locale: "en-GB")
    context.sdkVersion = "test"
    let batch = Wire.batch(writeKey: "lw_test", sentAt: Date(timeIntervalSince1970: 1_800_000_005), context: context, events: events.map { Data($0.utf8) })
    let written = batch.map { String(format: "%02x", $0) }.joined()

    // The service's tests read this file with the code generated from the contract.
    let file = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../proto/testdata/swift-batch.hex").standardized
    let expected = try String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
    #expect(written == expected)
}

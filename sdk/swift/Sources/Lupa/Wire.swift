import Foundation

/// Writes `proto/lupa/v1/collector.proto` by hand, so that apps get no protobuf
/// library with Lupa. The numbers are the fields' numbers there. A test compares
/// the result with a file that the service's tests read with generated code.
enum Wire {
    /// `events` are as they wait on disk: JSON, perhaps written by an older version of the app.
    static func batch(writeKey: String, sentAt: Date, context: Context, events: [Data]) -> Data {
        var batch = Message()
        batch.text(1, writeKey)
        batch.time(2, sentAt)
        batch.message(3) {
            $0.text(1, context.platform)
            $0.text(2, context.appVersion)
            $0.text(3, context.os)
            $0.text(4, context.osVersion)
            $0.text(5, context.device)
            $0.text(6, context.locale)
            $0.text(7, context.sdkName)
            $0.text(8, context.sdkVersion)
        }
        let decoder = JSONDecoder()
        for event in events.compactMap({ try? decoder.decode(Stored.self, from: $0) }) {
            if event.type == "tap" {
                batch.message(5) {
                    $0.text(1, event.id)
                    $0.time(2, event.timestamp.flatMap(date))
                    $0.text(3, event.page)
                    $0.double(4, event.x ?? 0)
                    $0.double(5, event.y ?? 0)
                    $0.size(6, event.window)
                }
            } else {
                batch.message(4) {
                    $0.text(1, event.id)
                    $0.number(2, ["track": 1, "screen": 3, "identify": 4][event.type] ?? 0)
                    $0.text(3, event.name)
                    $0.time(4, event.timestamp.flatMap(date))
                    $0.text(5, event.anonymousID)
                    $0.text(6, event.userID)
                    $0.text(7, event.sessionID)
                    $0.text(8, event.page)
                    $0.properties(11, event.properties ?? [:])
                    $0.size(12, event.window)
                }
            }
        }
        return batch.data
    }

    private static func date(_ text: String) -> Date? {
        try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    /// An event or a tap, read back from disk.
    private struct Stored: Decodable {
        let id: String
        let type: String
        let name: String?
        let timestamp: String?
        let anonymousID: String?
        let userID: String?
        let sessionID: String?
        let page: String?
        let properties: [String: StoredValue]?
        let x: Double?
        let y: Double?
        let window: Size?

        enum CodingKeys: String, CodingKey {
            case id, type, name, timestamp, page, properties, x, y, window
            case anonymousID = "anonymous_id"
            case userID = "user_id"
            case sessionID = "session_id"
        }
    }

    enum StoredValue: Decodable {
        case bool(Bool), number(Double), text(String)

        init(from decoder: any Decoder) throws {
            let value = try decoder.singleValueContainer()
            if let bool = try? value.decode(Bool.self) {
                self = .bool(bool)
            } else if let number = try? value.decode(Double.self) {
                self = .number(number)
            } else {
                self = .text(try value.decode(String.self))
            }
        }
    }

    /// The bytes of one protobuf message, field by field.
    struct Message {
        private(set) var data = Data()

        mutating func text(_ field: UInt64, _ value: String?) {
            if let value, !value.isEmpty { bytes(field, Data(value.utf8)) }
        }

        mutating func number(_ field: UInt64, _ value: UInt64) {
            varint(field << 3)
            varint(value)
        }

        mutating func double(_ field: UInt64, _ value: Double) {
            varint(field << 3 | 1)
            withUnsafeBytes(of: value.bitPattern.littleEndian) { data.append(contentsOf: $0) }
        }

        mutating func message(_ field: UInt64, _ write: (inout Message) -> Void) {
            var inner = Message()
            write(&inner)
            bytes(field, inner.data)
        }

        /// A google.protobuf.Timestamp. A clock before 1970 is left out, and the server leaves such an event out.
        mutating func time(_ field: UInt64, _ date: Date?) {
            guard let ms = date.map({ ($0.timeIntervalSince1970 * 1000).rounded() }), ms >= 0, ms < 1e15 else { return }
            let whole = UInt64(ms)
            message(field) {
                $0.number(1, whole / 1000)
                $0.number(2, whole % 1000 * 1_000_000)
            }
        }

        mutating func size(_ field: UInt64, _ size: Size?) {
            guard let size, size.width > 0, size.height > 0 else { return }
            message(field) {
                $0.number(1, UInt64(size.width))
                $0.number(2, UInt64(size.height))
            }
        }

        /// A google.protobuf.Struct.
        mutating func properties(_ field: UInt64, _ values: [String: StoredValue]) {
            message(field) { fields in
                for (key, value) in values.sorted(by: { $0.key < $1.key }) {
                    fields.message(1) { entry in
                        entry.text(1, key)
                        entry.message(2) {
                            switch value {
                            case .bool(let bool): $0.number(4, bool ? 1 : 0)
                            case .number(let number): $0.double(2, number)
                            case .text(let text): $0.bytes(3, Data(text.utf8))
                            }
                        }
                    }
                }
            }
        }

        private mutating func bytes(_ field: UInt64, _ value: Data) {
            varint(field << 3 | 2)
            varint(UInt64(value.count))
            data.append(value)
        }

        /// Seven bits at a time, lowest first.
        private mutating func varint(_ value: UInt64) {
            var rest = value
            while rest > 127 {
                data.append(UInt8(rest & 127) | 128)
                rest >>= 7
            }
            data.append(UInt8(rest))
        }
    }
}

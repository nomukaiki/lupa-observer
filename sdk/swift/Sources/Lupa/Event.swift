import Foundation

struct Event: Encodable {
    enum Kind: String, Encodable { case track, screen, identify }

    let id: String
    let type: Kind
    let name: String
    let timestamp: String
    let anonymousID: String
    let userID: String?
    let sessionID: String
    let page: String?
    let properties: [String: AnyValue]

    enum CodingKeys: String, CodingKey {
        case id, type, name, timestamp, page, properties
        case anonymousID = "anonymous_id"
        case userID = "user_id"
        case sessionID = "session_id"
    }
}

/// A tap, as parts of the screen's width and height. It names no person and no session.
struct Tap: Encodable {
    let id: String
    var type = "tap"
    let timestamp: String
    let page: String
    let x: Double
    let y: Double
}

struct AnyValue: Encodable {
    let value: any LupaValue
    func encode(to encoder: any Encoder) throws { try value.encode(to: encoder) }
}

/// What a batch says about the app and the device it runs on.
struct Context: Encodable, Sendable {
    var platform: String
    var appVersion: String?
    var os: String
    var osVersion: String
    var device: String
    var locale: String
    var sdkName = "lupa-swift"
    var sdkVersion = "0.1.0"

    enum CodingKeys: String, CodingKey {
        case platform, os, device, locale
        case appVersion = "app_version"
        case osVersion = "os_version"
        case sdkName = "sdk_name"
        case sdkVersion = "sdk_version"
    }

    static var device: Context {
        let version = ProcessInfo.processInfo.operatingSystemVersion
        return Context(
            platform: systemName.lowercased(),
            appVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
            os: systemName,
            osVersion: "\(version.majorVersion).\(version.minorVersion)",
            device: model,
            locale: Locale.current.identifier.replacingOccurrences(of: "_", with: "-")
        )
    }

    private static var systemName: String {
        #if os(iOS)
        "iOS"
        #elseif os(macOS)
        "macOS"
        #elseif os(watchOS)
        "watchOS"
        #elseif os(tvOS)
        "tvOS"
        #elseif os(visionOS)
        "visionOS"
        #else
        "Linux"
        #endif
    }

    /// Such as "iPhone17,1": which model, never which device.
    private static var model: String {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return simulated }
        #if canImport(Darwin)
        #if os(macOS)
        let name = "hw.model"
        #else
        let name = "hw.machine"
        #endif
        var size = 0
        guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return "" }
        var bytes = [UInt8](repeating: 0, count: size)
        guard sysctlbyname(name, &bytes, &size, nil, 0) == 0 else { return "" }
        return String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        #else
        return ""
        #endif
    }
}

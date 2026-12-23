// swift-tools-version: 6.0
// The Swift SDK. The manifest sits at the root because Swift Package Manager
// only finds a package there when it is added by repository address.
import PackageDescription

let package = Package(
    name: "Lupa",
    platforms: [.iOS(.v16), .macOS(.v13), .watchOS(.v9), .tvOS(.v16), .visionOS(.v1)],
    products: [.library(name: "Lupa", targets: ["Lupa"])],
    targets: [
        .target(
            name: "Lupa",
            path: "sdk/swift/Sources/Lupa",
            resources: [.copy("PrivacyInfo.xcprivacy")]
        ),
        .testTarget(name: "LupaTests", dependencies: ["Lupa"], path: "sdk/swift/Tests/LupaTests"),
    ]
)

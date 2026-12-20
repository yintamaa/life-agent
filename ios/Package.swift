// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "LifeCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "LifeCore", targets: ["LifeCore"])],
    targets: [
        .target(name: "LifeCore"),
        .testTarget(name: "LifeCoreTests", dependencies: ["LifeCore"])
    ]
)

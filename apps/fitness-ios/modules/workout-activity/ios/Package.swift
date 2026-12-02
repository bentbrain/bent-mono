// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "FitnessRunProgress",
  platforms: [.macOS(.v14)],
  targets: [
    .target(
      name: "FitnessRunProgress",
      path: "Watch",
      exclude: [
        "FitnessWatchApp.swift",
        "RunRoute.swift",
        "RunWorkout.swift",
        "StrengthWorkout.swift",
        "WatchConnection.swift",
        "WorkoutSnapshot.swift",
      ],
      sources: ["RunProgress.swift", "StrengthSessionState.swift"]
    ),
    .testTarget(
      name: "FitnessRunProgressTests",
      dependencies: ["FitnessRunProgress"],
      path: "Tests"
    )
  ]
)

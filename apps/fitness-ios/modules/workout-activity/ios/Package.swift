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
        "RunAltimeter.swift",
        "RunCues.swift",
        "RunEffortView.swift",
        "RunRoute.swift",
        "RunSpeech.swift",
        "RunWorkoutView.swift",
        "RunWorkout.swift",
        "StrengthWorkout.swift",
        "WatchConnection.swift",
        "WorkoutSnapshot.swift",
      ],
      sources: [
        "RunEffort.swift", "RunElevation.swift", "RunProgress.swift", "RunSplits.swift", "RunWeather.swift",
        "StrengthSessionState.swift",
      ]
    ),
    .testTarget(
      name: "FitnessRunProgressTests",
      dependencies: ["FitnessRunProgress"],
      path: "Tests"
    )
  ]
)

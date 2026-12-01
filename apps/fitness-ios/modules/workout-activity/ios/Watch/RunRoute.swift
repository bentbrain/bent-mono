import CoreLocation
import HealthKit

/// Records GPS only while this workout is active and writes it directly to HealthKit.
@MainActor
final class RunRoute: NSObject, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private let builder: HKWorkoutRouteBuilder
  private let isRunning: () -> Bool
  private let isForeground: () -> Bool
  private let didStartRecording: () -> Void
  private var activeSince: Date?
  private var lastLocationAt: Date?
  private var insertion: Task<Void, Never>?
  private var insertionFailed = false
  private var permissionRequested = false
  private(set) var hasLocations: Bool

  init(
    builder: HKWorkoutRouteBuilder,
    recoveredLocations: Bool,
    isRunning: @escaping () -> Bool,
    isForeground: @escaping () -> Bool,
    didStartRecording: @escaping () -> Void
  ) {
    self.builder = builder
    self.isRunning = isRunning
    self.isForeground = isForeground
    self.didStartRecording = didStartRecording
    hasLocations = recoveredLocations
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyBest
    manager.allowsBackgroundLocationUpdates = true
  }

  func resume(at date: Date) {
    activeSince = date
    refreshRecording()
  }

  func pause() {
    activeSince = nil
    manager.stopUpdatingLocation()
  }

  private var locationAuthorized: Bool {
    manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways
  }

  func refreshRecording() {
    guard activeSince != nil, isRunning() else {
      manager.stopUpdatingLocation()
      return
    }
    if locationAuthorized {
      if isForeground() { manager.startUpdatingLocation() }
      return
    }
    manager.stopUpdatingLocation()
    guard isForeground(), manager.authorizationStatus == .notDetermined, !permissionRequested else { return }
    permissionRequested = true
    manager.requestWhenInUseAuthorization()
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    MainActor.assumeIsolated { refreshRecording() }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    // The manager delivers callbacks on the run loop where we created it.
    MainActor.assumeIsolated { record(locations) }
  }

  private func record(_ locations: [CLLocation]) {
    guard let activeSince, locationAuthorized, isRunning() else { return }
    var accepted: [CLLocation] = []
    for location in locations.sorted(by: { $0.timestamp < $1.timestamp }) {
      guard location.timestamp >= activeSince, location.timestamp > (lastLocationAt ?? .distantPast),
        (0...50).contains(location.horizontalAccuracy), CLLocationCoordinate2DIsValid(location.coordinate) else { continue }
      accepted.append(location)
      lastLocationAt = location.timestamp
    }
    guard !accepted.isEmpty else { return }
    let previous = insertion
    insertion = Task { [weak self, builder] in
      await previous?.value
      guard let self else { return }
      do {
        try await builder.insertRouteData(accepted)
        if !hasLocations {
          hasLocations = true
          didStartRecording()
        }
      } catch {
        insertionFailed = true
      }
    }
  }

  func drain() async {
    await insertion?.value
  }

  func finish(with workout: HKWorkout?) async -> Bool {
    guard hasLocations else { return !insertionFailed }
    // An unavailable workout object can still mean the workout was saved while locked.
    guard let workout else { return false }
    do {
      _ = try await builder.finishRoute(with: workout, metadata: nil)
      return !insertionFailed
    } catch {
      return false
    }
  }
}

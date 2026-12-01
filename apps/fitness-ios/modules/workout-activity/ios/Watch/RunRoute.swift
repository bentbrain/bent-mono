import CoreLocation
import HealthKit

/// Records GPS only while this workout is active and writes it directly to HealthKit.
@MainActor
final class RunRoute: NSObject, CLLocationManagerDelegate {
  enum Status: String {
    case healthAccess = "Allow Workout Routes in Apple Health to save a map."
    case locationAccess = "Allow location access to save a map."
    case preciseLocation = "Turn on Precise Location to save a route."
    case unavailable = "GPS route recording unavailable."
    case waiting = "Waiting for GPS…"
    case recording = "GPS route recording"
  }

  enum SaveResult: Equatable {
    case saved, notRecorded, incomplete, pending
  }

  private let manager = CLLocationManager()
  private var builder: HKWorkoutRouteBuilder?
  private let isRunning: () -> Bool
  private let isForeground: () -> Bool
  private let didStartRecording: () -> Void
  private let statusChanged: (Status) -> Void
  private var activeSince: Date?
  private var lastLocationAt: Date?
  private var insertion: Task<Void, Never>?
  private var insertionFailed = false
  private var permissionRequested = false
  private var permissionWaiter: CheckedContinuation<Void, Never>?
  private var permissionTimeout: Task<Void, Never>?
  private(set) var hasLocations: Bool

  init(
    recoveredLocations: Bool,
    isRunning: @escaping () -> Bool,
    isForeground: @escaping () -> Bool,
    didStartRecording: @escaping () -> Void,
    statusChanged: @escaping (Status) -> Void
  ) {
    self.isRunning = isRunning
    self.isForeground = isForeground
    self.didStartRecording = didStartRecording
    self.statusChanged = statusChanged
    hasLocations = recoveredLocations
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyBest
    manager.allowsBackgroundLocationUpdates = true
  }

  func connect(_ builder: HKWorkoutRouteBuilder) {
    self.builder = builder
  }

  func requestPermissionBeforeStart() async {
    guard isForeground(), manager.authorizationStatus == .notDetermined else { return }
    await withCheckedContinuation { continuation in
      permissionWaiter = continuation
      permissionTimeout = Task { [weak self] in
        do { try await Task.sleep(for: .seconds(30)) } catch { return }
        self?.completePermissionWait()
      }
      requestPermission()
    }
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
    guard builder != nil, activeSince != nil, isRunning() else {
      manager.stopUpdatingLocation()
      return
    }
    if locationAuthorized {
      guard manager.accuracyAuthorization == .fullAccuracy else {
        manager.stopUpdatingLocation()
        statusChanged(.preciseLocation)
        return
      }
      statusChanged(hasLocations ? .recording : .waiting)
      manager.startUpdatingLocation()
      return
    }
    manager.stopUpdatingLocation()
    statusChanged(.locationAccess)
    requestPermission()
  }

  private func requestPermission() {
    guard isForeground(), manager.authorizationStatus == .notDetermined, !permissionRequested else { return }
    permissionRequested = true
    manager.requestWhenInUseAuthorization()
  }

  private func completePermissionWait() {
    permissionTimeout?.cancel()
    permissionTimeout = nil
    permissionWaiter?.resume()
    permissionWaiter = nil
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    MainActor.assumeIsolated {
      if manager.authorizationStatus != .notDetermined {
        permissionRequested = false
        completePermissionWait()
      }
      refreshRecording()
    }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    // The manager delivers callbacks on the run loop where we created it.
    MainActor.assumeIsolated { record(locations) }
  }

  private func record(_ locations: [CLLocation]) {
    guard let builder, let activeSince, locationAuthorized, isRunning() else { return }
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
          statusChanged(.recording)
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

  func finish(with workout: HKWorkout?) async -> SaveResult {
    guard let builder, hasLocations else { return insertionFailed ? .incomplete : .notRecorded }
    guard let workout else { return .pending }
    do {
      _ = try await builder.finishRoute(with: workout, metadata: nil)
      return insertionFailed ? .incomplete : .saved
    } catch {
      return .incomplete
    }
  }
}

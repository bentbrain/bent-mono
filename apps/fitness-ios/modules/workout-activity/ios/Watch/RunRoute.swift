import CoreLocation
import HealthKit

/// Records GPS only while this workout is active and writes it directly to HealthKit.
@MainActor
final class RunRoute: NSObject, CLLocationManagerDelegate {
  enum Status: String {
    case healthAccess = "Allow Workout Routes"
    case locationAccess = "Allow location access"
    case preciseLocation = "Turn on Precise Location"
    case unavailable = "GPS unavailable"
    case waiting = "Waiting for GPS…"
    case recording = "GPS recording"

    var guidance: String? {
      switch self {
      case .healthAccess: "Allow Workout Routes in Apple Health to save a GPS route."
      case .locationAccess: "Allow Fitness to use your location on Apple Watch to save a GPS route."
      case .preciseLocation: "Turn on Precise Location for Fitness to save a GPS route."
      default: nil
      }
    }
  }

  enum SaveResult: Equatable {
    case saved, partial, notRecorded, failed
  }

  private let manager = CLLocationManager()
  private var builder: HKWorkoutRouteBuilder?
  private let isRunning: () -> Bool
  private let isForeground: () -> Bool
  private let didStartRecording: () -> Void
  private let didAcceptFirstLocation: (CLLocation) -> Void
  private let statusChanged: (Status) -> Void
  private var activeSince: Date?
  private var lastLocationAt: Date?
  private var fixStatus: Status = .waiting
  private var fixRequiredAfter = Date.distantPast
  private var updatingLocation = false
  private var coverageInterrupted: Bool
  private var insertion: Task<Void, Never>?
  private var insertionFailed = false
  private var permissionRequested = false
  private var permissionWaiter: CheckedContinuation<Void, Never>?
  private var permissionTimeout: Task<Void, Never>?
  private(set) var hasLocations: Bool
  /// The first location this route recorded since the Watch app opened.
  private(set) var firstLocation: CLLocation?

  init(
    recoveredLocations: Bool,
    recovering: Bool,
    isRunning: @escaping () -> Bool,
    isForeground: @escaping () -> Bool,
    didStartRecording: @escaping () -> Void,
    didAcceptFirstLocation: @escaping (CLLocation) -> Void,
    statusChanged: @escaping (Status) -> Void
  ) {
    self.isRunning = isRunning
    self.isForeground = isForeground
    self.didStartRecording = didStartRecording
    self.didAcceptFirstLocation = didAcceptFirstLocation
    self.statusChanged = statusChanged
    hasLocations = recoveredLocations
    coverageInterrupted = recovering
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
  }

  func stop() {
    pause()
    stopLocationUpdates()
  }

  func startLocationUpdates() {
    guard isForeground(), !updatingLocation, locationAuthorized, manager.accuracyAuthorization == .fullAccuracy else { return }
    updatingLocation = true
    manager.startUpdatingLocation()
  }

  private func stopLocationUpdates() {
    manager.stopUpdatingLocation()
    updatingLocation = false
    requireNewFix(.waiting)
  }

  private func requireNewFix(_ status: Status) {
    fixRequiredAfter = .now
    fixStatus = status
  }

  private var locationAuthorized: Bool {
    manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways
  }

  func refreshRecording() {
    guard builder != nil, activeSince != nil, isRunning() else { return }
    if locationAuthorized {
      guard manager.accuracyAuthorization == .fullAccuracy else {
        coverageInterrupted = true
        stopLocationUpdates()
        statusChanged(.preciseLocation)
        return
      }
      startLocationUpdates()
      if !updatingLocation { coverageInterrupted = true }
      statusChanged(fixStatus)
      return
    }
    coverageInterrupted = true
    stopLocationUpdates()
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
      if !locationAuthorized || manager.accuracyAuthorization != .fullAccuracy {
        stopLocationUpdates()
      }
      refreshRecording()
    }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    // The manager delivers callbacks on the run loop where we created it.
    MainActor.assumeIsolated { record(locations) }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    MainActor.assumeIsolated {
      guard updatingLocation else { return }
      let code = (error as? CLError)?.code
      if code == .denied { stopLocationUpdates() }
      guard activeSince != nil, isRunning() else { return }
      if code == .locationUnknown {
        if lastLocationAt != nil { coverageInterrupted = true }
        requireNewFix(.waiting)
        statusChanged(.waiting)
      } else {
        coverageInterrupted = true
        if code != .denied { requireNewFix(.unavailable) }
        statusChanged(code == .denied ? .locationAccess : .unavailable)
      }
    }
  }

  private func record(_ locations: [CLLocation]) {
    guard let builder, let activeSince, locationAuthorized, manager.accuracyAuthorization == .fullAccuracy,
      isRunning() else { return }
    var accepted: [CLLocation] = []
    for location in locations.sorted(by: { $0.timestamp < $1.timestamp }) {
      guard location.timestamp >= activeSince, location.timestamp > (lastLocationAt ?? .distantPast),
        (0...50).contains(location.horizontalAccuracy), CLLocationCoordinate2DIsValid(location.coordinate) else { continue }
      accepted.append(location)
      lastLocationAt = location.timestamp
    }
    guard let newest = accepted.last else { return }
    if firstLocation == nil, let first = accepted.first {
      firstLocation = first
      didAcceptFirstLocation(first)
    }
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
        if newest.timestamp > fixRequiredAfter, self.activeSince != nil, updatingLocation {
          fixStatus = .recording
          statusChanged(.recording)
        }
      } catch {
        insertionFailed = true
      }
    }
  }

  func drain() async {
    await insertion?.value
  }

  /// What was saved of the route. The builder comes from the workout builder's
  /// `seriesBuilder(for:)`, so finishing the workout finishes and attaches the
  /// route; calling `finishRoute(with:metadata:)` on it again fails.
  func result() -> SaveResult {
    guard builder != nil, hasLocations else { return insertionFailed ? .failed : .notRecorded }
    return insertionFailed || coverageInterrupted ? .partial : .saved
  }
}

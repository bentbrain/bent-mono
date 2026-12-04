import CoreMotion
import HealthKit

enum RunHealthTypes {
  /// Running data the live workout builder saves with the run, as Apple Workout does.
  static let samples: Set<HKSampleType> = [
    HKQuantityType(.activeEnergyBurned),
    HKQuantityType(.basalEnergyBurned),
    HKQuantityType(.distanceWalkingRunning),
    HKQuantityType(.heartRate),
    HKQuantityType(.stepCount),
    HKQuantityType(.runningPower),
    HKQuantityType(.runningSpeed),
    HKQuantityType(.runningStrideLength),
    HKQuantityType(.runningVerticalOscillation),
    HKQuantityType(.runningGroundContactTime),
  ]
  static var share: Set<HKSampleType> {
    var types = samples.union([HKObjectType.workoutType(), HKSeriesType.workoutRoute()])
    // The runner's effort score at the end of a run.
    if #available(watchOS 11.0, *) { types.insert(HKQuantityType(.workoutEffortScore)) }
    return types
  }
  static var read: Set<HKObjectType> { share }
}

/// Measures the height climbed during a run with the Watch barometer.
@MainActor
final class RunAltimeter {
  private let altimeter = CMAltimeter()
  private(set) var gain: ElevationGain
  private var measuring = false

  init(gain: ElevationGain = ElevationGain()) {
    self.gain = gain
  }

  var metadata: [String: Any] {
    gain.ascended > 0 ? [HKMetadataKeyElevationAscended: HKQuantity(unit: .meter(), doubleValue: gain.ascended)] : [:]
  }

  func resume() {
    guard !measuring, CMAltimeter.isRelativeAltitudeAvailable() else { return }
    measuring = true
    gain.restart()
    altimeter.startRelativeAltitudeUpdates(to: .main) { [weak self] data, _ in
      guard let altitude = data?.relativeAltitude.doubleValue else { return }
      MainActor.assumeIsolated { self?.gain.record(altitude) }
    }
  }

  func pause() {
    guard measuring else { return }
    measuring = false
    altimeter.stopRelativeAltitudeUpdates()
  }
}

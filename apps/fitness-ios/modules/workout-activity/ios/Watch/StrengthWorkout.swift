import Combine
import Foundation
import HealthKit
import WatchKit

/// Records a strength workout in Apple Health on Apple Watch so heart rate and
/// active calories are captured and watchOS keeps Fitness frontmost between sets.
@MainActor
final class StrengthWorkout: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
  @Published private(set) var recording = false
  @Published private(set) var starting = false
  @Published private(set) var saving = false
  @Published private(set) var heartRate: Int?
  @Published private(set) var activeCalories: Int?
  @Published private(set) var message: String?

  private let health = HKHealthStore()
  private let heartRateType = HKQuantityType(.heartRate)
  private let activeEnergyType = HKQuantityType(.activeEnergyBurned)
  private let bpmUnit = HKUnit.count().unitDivided(by: .minute())

  private var state = StrengthSessionState()
  private var session: HKWorkoutSession?
  private var builder: HKLiveWorkoutBuilder?
  private var startedAt: Date?
  private var collecting = false
  private var ending = false
  private var shouldSaveOnEnd = true
  private var suppressOnEnd = false
  private var watchForeground = false
  private var hasActiveRun = false
  private var observation: StrengthSnapshotObservation?
  private var snapshotSubscription: AnyCancellable?

  private struct Checkpoint: Codable {
    let startedAt: Date
    let workoutId: String
    let scope: String
  }

  private let checkpointURL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
    .first?.appendingPathComponent("active-strength.json")

  func bind(to connection: WatchConnection) {
    guard snapshotSubscription == nil else { return }
    snapshotSubscription = connection.$snapshot.sink { [weak self] snapshot in
      self?.updateSnapshot(snapshot)
    }
    updateSnapshot(connection.snapshot)
  }

  func setContext(foreground: Bool, hasActiveRun: Bool) {
    watchForeground = foreground
    self.hasActiveRun = hasActiveRun
    reconcile()
  }

  func updateSnapshot(_ snapshot: WorkoutSnapshot?) {
    observation = snapshot.map {
      StrengthSnapshotObservation(
        scope: $0.scope,
        workoutId: $0.workout?.workoutId,
        finishedWorkoutIds: Set($0.finishedWorkoutIds ?? [])
      )
    }
    state.adoptIfUnlinked(from: observation)
    if let workoutId = state.activeWorkoutId, let scope = state.activeScope, session != nil {
      saveCheckpoint(workoutId: workoutId, scope: scope)
    }
    reconcile()
  }

  func startFromPhoneLaunch() async {
    guard !hasActiveRun, !starting, session == nil else { return }
    if let start = await WatchConnection.shared.takeStrengthStart() {
      state.allowRestart(for: start.workoutId)
      await startSession(workoutId: start.workoutId, scope: start.scope)
      return
    }
    WatchConnection.shared.refresh()
    reconcile(allowBackgroundStart: true)
  }

  func startManually() {
    guard let workoutId = observation?.workoutId, let scope = observation?.scope else { return }
    message = nil
    state.allowRestart(for: workoutId)
    Task { await startSession(workoutId: workoutId, scope: scope) }
  }

  func stopManually() {
    guard session != nil, !ending else { return }
    suppressOnEnd = true
    endSession(save: true)
  }

  func dismissMessage() {
    message = nil
  }

  func recover(_ workout: HKWorkoutSession) async {
    guard !starting, session == nil else { return }
    starting = true
    defer { starting = false }
    let live = attach(workout)
    let start = live.startDate ?? workout.startDate ?? Date()
    startedAt = start
    let saved = loadCheckpoint().flatMap { abs($0.startedAt.timeIntervalSince(start)) < 1 ? $0 : nil }
    state.markRecovered(workoutId: saved?.workoutId, scope: saved?.scope)
    state.adoptIfUnlinked(from: observation)
    collecting = true
    recording = workout.state == .running || workout.state == .paused
    refreshMetrics(from: live)
    if workout.state == .ended || workout.state == .stopped {
      collecting = false
      await finalizeWorkout(live, at: workout.endDate ?? Date(), save: true)
    } else {
      reconcile()
    }
  }

  private func reconcile(allowBackgroundStart: Bool = false) {
    guard !starting, !ending, !saving else { return }
    let action = state.action(
      for: observation,
      isForeground: watchForeground,
      hasActiveRun: hasActiveRun,
      allowBackgroundStart: allowBackgroundStart
    )
    switch action {
    case .none:
      break
    case .start(let workoutId, let scope):
      Task { await startSession(workoutId: workoutId, scope: scope) }
    case .end(let save):
      suppressOnEnd = false
      endSession(save: save)
    }
  }

  private func startSession(workoutId: String, scope: String) async {
    guard !starting, !ending, !saving, session == nil, !hasActiveRun else { return }
    starting = true
    message = nil
    defer { starting = false }

    guard HKHealthStore.isHealthDataAvailable() else {
      state.suppress(workoutId: workoutId)
      message = "Apple Health is unavailable on this Watch."
      return
    }
    do {
      let workoutType = HKObjectType.workoutType()
      try await health.requestAuthorization(
        toShare: [workoutType, activeEnergyType],
        read: [workoutType, heartRateType, activeEnergyType]
      )
      guard health.authorizationStatus(for: workoutType) == .sharingAuthorized else {
        state.suppress(workoutId: workoutId)
        message = "Allow Fitness to save workouts in Apple Health to record heart rate."
        return
      }
      guard session == nil, !hasActiveRun else { return }
      if let current = observation, current.scope != scope || current.workoutId != workoutId {
        return
      }
      let configuration = HKWorkoutConfiguration()
      configuration.activityType = .traditionalStrengthTraining
      configuration.locationType = .indoor
      let workout = try HKWorkoutSession(healthStore: health, configuration: configuration)
      let live = attach(workout)
      let start = Date()
      startedAt = start
      state.markStarted(workoutId: workoutId, scope: scope)
      saveCheckpoint(workoutId: workoutId, scope: scope)
      heartRate = nil
      activeCalories = nil
      workout.startActivity(with: start)
      try await live.beginCollection(at: start)
      guard session === workout, !ending else { return }
      collecting = true
      recording = true
      reconcile()
    } catch {
      session?.end()
      builder?.discardWorkout()
      state.suppress(workoutId: workoutId)
      reset(suppressCurrent: false)
      message = "Apple Health recording could not start."
    }
  }

  private func attach(_ workout: HKWorkoutSession) -> HKLiveWorkoutBuilder {
    let live = workout.associatedWorkoutBuilder()
    live.dataSource = HKLiveWorkoutDataSource(healthStore: health, workoutConfiguration: workout.workoutConfiguration)
    live.delegate = self
    workout.delegate = self
    session = workout
    builder = live
    return live
  }

  private func endSession(save: Bool) {
    guard let session, !ending else { return }
    ending = true
    shouldSaveOnEnd = save
    if collecting {
      saving = save
      session.stopActivity(with: .now)
    } else {
      builder?.discardWorkout()
      session.end()
      reset(suppressCurrent: suppressOnEnd)
    }
  }

  private func finalizeWorkout(_ builder: HKLiveWorkoutBuilder, at date: Date, save: Bool) async {
    saving = save
    collecting = false
    recording = false
    if save {
      if let workoutId = state.activeWorkoutId {
        try? await builder.addMetadata(["build.bent.fitness.workoutId": workoutId])
      }
      do {
        try await builder.endCollection(at: date)
        _ = try await builder.finishWorkout()
        message = "Workout saved to Apple Health."
        WKInterfaceDevice.current().play(.success)
      } catch {
        builder.discardWorkout()
        message = "Apple Health could not save this workout."
      }
    } else {
      builder.discardWorkout()
    }
    if session?.state == .stopped { session?.end() }
    reset(suppressCurrent: suppressOnEnd)
    reconcile()
  }

  private func reset(suppressCurrent: Bool) {
    clearCheckpoint()
    state.markEnded(suppressCurrent: suppressCurrent)
    startedAt = nil
    session = nil
    builder = nil
    heartRate = nil
    activeCalories = nil
    recording = false
    collecting = false
    ending = false
    saving = false
    shouldSaveOnEnd = true
    suppressOnEnd = false
  }

  private func refreshMetrics(from builder: HKLiveWorkoutBuilder) {
    if let bpm = builder.statistics(for: heartRateType)?.mostRecentQuantity()?.doubleValue(for: bpmUnit) {
      heartRate = Int(bpm.rounded())
    }
    if let kcal = builder.statistics(for: activeEnergyType)?.sumQuantity()?.doubleValue(for: .kilocalorie()) {
      activeCalories = Int(kcal.rounded())
    }
  }

  private func loadCheckpoint() -> Checkpoint? {
    guard let checkpointURL, let data = try? Data(contentsOf: checkpointURL) else { return nil }
    return try? JSONDecoder().decode(Checkpoint.self, from: data)
  }

  private func saveCheckpoint(workoutId: String, scope: String) {
    guard let startedAt, var url = checkpointURL else { return }
    let value = Checkpoint(startedAt: startedAt, workoutId: workoutId, scope: scope)
    guard let data = try? JSONEncoder().encode(value) else { return }
    do {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: url, options: .atomic)
      var resourceValues = URLResourceValues()
      resourceValues.isExcludedFromBackup = true
      try url.setResourceValues(resourceValues)
    } catch {
      // Recording continues even if the checkpoint cannot be written.
    }
  }

  private func clearCheckpoint() {
    if let checkpointURL { try? FileManager.default.removeItem(at: checkpointURL) }
  }

  nonisolated func workoutSession(
    _ workoutSession: HKWorkoutSession,
    didChangeTo toState: HKWorkoutSessionState,
    from fromState: HKWorkoutSessionState,
    date: Date
  ) {
    Task { @MainActor in
      guard session === workoutSession else { return }
      switch toState {
      case .running:
        recording = true
      case .stopped, .ended:
        guard collecting, let builder else {
          if !saving { reset(suppressCurrent: suppressOnEnd) }
          return
        }
        collecting = false
        let save = shouldSaveOnEnd
        await finalizeWorkout(builder, at: date, save: save)
      default:
        break
      }
    }
  }

  nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
    Task { @MainActor in
      guard session === workoutSession else { return }
      suppressOnEnd = true
      shouldSaveOnEnd = true
      message = "Apple Health recording ended."
    }
  }

  nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

  nonisolated func workoutBuilder(
    _ workoutBuilder: HKLiveWorkoutBuilder,
    didCollectDataOf collectedTypes: Set<HKSampleType>
  ) {
    Task { @MainActor in
      guard collecting, let builder = self.builder else { return }
      refreshMetrics(from: builder)
    }
  }
}

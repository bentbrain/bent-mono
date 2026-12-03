import Combine
import Foundation
import HealthKit
import WatchKit

private struct PendingStrengthRecovery {
  let builder: HKLiveWorkoutBuilder
  let endDate: Date
  let decision: StrengthTerminalDecision?
  let fromPendingFinish: Bool
}

/// Records a strength workout in Apple Health on Apple Watch so heart rate and
/// active calories are captured and watchOS keeps Fitness frontmost between sets.
@MainActor
final class StrengthWorkout: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
  @Published private(set) var recording = false
  @Published private(set) var starting = false
  @Published private(set) var saving = false
  @Published private(set) var awaitingConfirmation = false
  @Published private(set) var heartRate: Int?
  @Published private(set) var activeCalories: Int?
  @Published private(set) var message: String?

  private let health = HKHealthStore()
  private let coordinator: WatchSessionCoordinator
  private let heartRateType = HKQuantityType(.heartRate)
  private let activeEnergyType = HKQuantityType(.activeEnergyBurned)
  private let bpmUnit = HKUnit.count().unitDivided(by: .minute())

  private var state: StrengthSessionState
  private var session: HKWorkoutSession?
  private var builder: HKLiveWorkoutBuilder?
  private var startedAt: Date?
  private var plannedEndDate: Date?
  private var startupStoppedAt: Date?
  private var collecting = false
  private var ending = false
  private var awaitingFinishConfirmation = false
  private var shouldSaveOnEnd = true
  private var suppressOnEnd = false
  private var watchForeground = false
  private var observation: StrengthSnapshotObservation?
  private var pendingRecovery: PendingStrengthRecovery?
  private var pendingRecoveryTask: Task<Void, Never>?
  private var pendingLookupRetry = PendingLookupRetry()
  private var dispositionTask: Task<Void, Never>?
  private var snapshotSubscription: AnyCancellable?
  private var reachableSubscription: AnyCancellable?

  private let checkpointURL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
    .first?.appendingPathComponent("active-strength.json")

  init(coordinator: WatchSessionCoordinator) {
    self.coordinator = coordinator
    state = StrengthSessionState.saved()
    super.init()
    coordinator.onIdle { [weak self] in
      self?.reconcile()
    }
  }

  func bind(to connection: WatchConnection) {
    guard snapshotSubscription == nil else { return }
    snapshotSubscription = connection.$delivery.sink { [weak self] delivery in
      self?.updateDelivery(delivery)
    }
    reachableSubscription = connection.$reachable.sink { [weak self] reachable in
      guard let self, reachable else { return }
      if self.pendingRecovery != nil {
        self.schedulePendingRecoveryRefresh()
      } else {
        self.reconcile()
      }
    }
    updateDelivery(connection.delivery)
  }

  func setWatchForeground(_ foreground: Bool) {
    watchForeground = foreground
    if foreground, pendingRecovery != nil {
      schedulePendingRecoveryRefresh()
    }
    reconcile()
  }

  func updateDelivery(_ delivery: SnapshotDelivery) {
    observation = delivery.snapshot.map { snap in
      let isReady =
        snap.workout != nil || snap.finishedWorkoutIds != nil || snap.ket != nil ||
        snap.plan != nil || snap.running != nil || snap.status != nil || snap.food != nil
      return StrengthSnapshotObservation(
        scope: snap.scope,
        workoutId: snap.workout?.workoutId,
        finishedWorkoutIds: snap.finishedWorkoutIds.map(Set.init),
        finishedWorkoutEndMs: snap.finishedWorkoutTimes ?? [:],
        finishedWorkoutsTruncated: snap.finishedWorkoutsTruncated ?? false,
        pendingWorkoutIds: Set(snap.pendingWorkoutIds ?? []),
        checkedDisposition: delivery.checkedDisposition,
        isReady: isReady,
        isCloudLoaded: snap.cloudLoaded ?? true,
        freshness: delivery.freshness
      )
    }
    // Before a returning sign-in's scope replaces the recording's own.
    if pendingRecovery != nil { state.noteStop(observation: observation) }
    state.syncIdentity(from: observation)
    state.save()
    if !ending, pendingRecovery == nil,
      let workoutId = state.activeWorkoutId, let scope = state.activeScope, session != nil {
      saveCheckpoint(workoutId: workoutId, scope: scope, fromPendingFinish: awaitingFinishConfirmation)
    }
    if pendingRecovery != nil {
      handlePendingRecoveryDelivery()
      return
    }
    reconcile()
  }

  func startFromPhoneLaunch() async {
    guard !starting, session == nil, !coordinator.isBusy else { return }
    guard let start = await WatchConnection.shared.takeStrengthStart() else {
      WatchConnection.shared.refresh()
      return
    }
    state.allowRestart(for: start.workoutId)
    state.save()
    await startSession(workoutId: start.workoutId, scope: start.scope, mode: .phoneLaunch)
  }

  func startManually() {
    guard let workoutId = observation?.workoutId, let scope = observation?.scope else { return }
    message = nil
    state.allowRestart(for: workoutId)
    state.save()
    Task { await startSession(workoutId: workoutId, scope: scope, mode: .manual) }
  }

  func stopManually() {
    guard session != nil, !ending else { return }
    if let workoutId = state.activeWorkoutId {
      state.suppress(workoutId: workoutId)
      state.save()
    }
    suppressOnEnd = true
    endSession(save: true)
  }

  func dismissMessage() {
    message = nil
  }

  func resolvePendingNow(save: Bool) {
    guard let pending = pendingRecovery, !ending else { return }
    pendingRecovery = nil
    pendingRecoveryTask?.cancel()
    pendingRecoveryTask = nil
    pendingLookupRetry.reset()
    awaitingConfirmation = false
    ending = true
    let endDate = save
      ? state.resolvedEndDate(startedAt: startedAt, fallback: pending.endDate, observation: observation)
      : pending.endDate
    persistTerminalCheckpoint(
      save: save, fromPendingFinish: pending.fromPendingFinish, suppressRestart: true, endDate: endDate
    )
    Task {
      await finalizeStoppedRecovery(pending.builder, at: endDate, save: save, suppressRestart: true)
    }
  }

  func recover(_ workout: HKWorkoutSession) async {
    guard !starting, session == nil else {
      coordinator.end(.strength)
      return
    }
    starting = true
    defer {
      starting = false
      if session == nil { coordinator.end(.strength) }
      reconcile()
    }
    let live = attach(workout)
    let start = live.startDate ?? workout.startDate ?? Date()
    startedAt = start
    let saved = loadCheckpoint().flatMap { abs($0.startedAt.timeIntervalSince(start)) < 1 ? $0 : nil }
    let recoveredId = saved?.workoutId ?? (live.metadata["build.bent.fitness.workoutId"] as? String)
    state.markRecovered(workoutId: recoveredId, scope: saved?.scope)
    let stopped = workout.state == .ended || workout.state == .stopped
    if stopped { state.noteStop(observation: observation) }
    state.syncIdentity(from: observation)
    state.save()
    refreshMetrics(from: live)

    if stopped {
      collecting = false
      let fromFinish = saved?.fromPendingFinish == true
      let endDate = saved?.endDate ?? state.resolvedEndDate(
        startedAt: startedAt, fallback: workout.endDate ?? Date(), observation: observation
      )
      if let outcome = state.recoveredStoppedDecision(
        for: observation,
        checkpointDecision: saved?.terminalDecision,
        fromPendingFinish: fromFinish,
        checkpointSuppressRestart: saved?.suppressRestart == true
      ) {
        ending = true
        persistTerminalCheckpoint(
          save: outcome.save, fromPendingFinish: fromFinish, suppressRestart: outcome.suppressRestart, endDate: endDate
        )
        await finalizeStoppedRecovery(live, at: endDate, save: outcome.save, suppressRestart: outcome.suppressRestart)
      } else {
        saving = true
        awaitingConfirmation = true
        pendingRecovery = PendingStrengthRecovery(
          builder: live, endDate: endDate, decision: saved?.terminalDecision, fromPendingFinish: fromFinish
        )
        schedulePendingRecoveryRefresh()
      }
      return
    }

    collecting = true
    recording = workout.state == .running || workout.state == .paused
    if let decision = saved?.terminalDecision {
      suppressOnEnd = saved?.suppressRestart == true ||
        (state.activeWorkoutId != nil && state.suppressedWorkoutId == state.activeWorkoutId)
      endSession(save: decision == .save, endDate: saved?.endDate)
    }
  }

  private func reconcile() {
    guard !starting, !ending, !saving, !awaitingFinishConfirmation, pendingRecovery == nil else { return }
    let action = state.action(
      for: observation,
      isForeground: watchForeground,
      sessionBusy: coordinator.isBusy
    )
    switch action {
    case .none:
      if session == nil || (observation?.freshness != .cached && observation?.workoutId == state.activeWorkoutId) {
        dispositionTask?.cancel()
        dispositionTask = nil
      }
    case .start(let workoutId, let scope):
      Task { await startSession(workoutId: workoutId, scope: scope, mode: .automatic) }
    case .end(let save, let suppressRestart):
      dispositionTask?.cancel()
      dispositionTask = nil
      if suppressRestart, let workoutId = state.activeWorkoutId {
        state.keepAtSignOut(workoutId)
        state.save()
      }
      suppressOnEnd = suppressRestart
      endSession(save: save)
    case .stopAndAwaitConfirmation:
      dispositionTask?.cancel()
      dispositionTask = nil
      state.noteStop(observation: observation)
      state.save()
      stopAndAwaitConfirmation()
    case .resolveDisposition(let workoutId):
      scheduleDispositionRefresh(workoutId: workoutId)
    }
  }

  private func stopAndAwaitConfirmation() {
    guard let session, !ending, !awaitingFinishConfirmation else { return }
    awaitingFinishConfirmation = true
    if let workoutId = state.activeWorkoutId, let scope = state.activeScope {
      saveCheckpoint(workoutId: workoutId, scope: scope, fromPendingFinish: true)
    }
    if collecting {
      saving = true
      recording = false
      let stopAt = state.resolvedEndDate(startedAt: startedAt, fallback: .now, observation: observation)
      session.stopActivity(with: stopAt)
    } else {
      builder?.discardWorkout()
      session.end()
      reset(suppressCurrent: false)
    }
  }

  private func confirmedScopeAfterAuth(workoutId: String, scope: String, mode: StrengthStartMode) -> String? {
    switch mode {
    case .automatic:
      guard case .start(let currentId, let currentScope) = state.action(
        for: observation,
        isForeground: watchForeground,
        sessionBusy: false
      ), currentId == workoutId else { return nil }
      return currentScope
    case .phoneLaunch:
      guard let current = observation,
        current.freshness == .confirmed,
        let currentScope = current.scope,
        current.workoutId == workoutId
      else { return nil }
      return currentScope
    case .manual:
      guard let current = observation, current.freshness != .cached else { return scope }
      if current.scope == nil || (current.isReady && current.workoutId != workoutId) {
        return nil
      }
      if current.freshness == .confirmed, current.workoutId == workoutId, let currentScope = current.scope {
        return currentScope
      }
      return scope
    }
  }

  private func startSession(workoutId: String, scope: String, mode: StrengthStartMode) async {
    let workoutId = workoutIdentity(workoutId)
    guard !starting, !ending, !saving, session == nil else { return }
    guard coordinator.begin(.strength) else { return }
    starting = true
    message = nil
    defer {
      starting = false
      if session == nil { coordinator.end(.strength) }
      reconcile()
    }

    guard HKHealthStore.isHealthDataAvailable() else {
      state.suppress(workoutId: workoutId)
      state.save()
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
        state.save()
        message = "Allow Fitness to save workouts in Apple Health to record heart rate."
        return
      }
      guard session == nil,
        let activeScope = confirmedScopeAfterAuth(workoutId: workoutId, scope: scope, mode: mode)
      else { return }
      let configuration = HKWorkoutConfiguration()
      configuration.activityType = .traditionalStrengthTraining
      configuration.locationType = .indoor
      let workout = try HKWorkoutSession(healthStore: health, configuration: configuration)
      let live = attach(workout)
      let start = Date()
      startedAt = start
      state.markStarted(workoutId: workoutId, scope: activeScope)
      state.save()
      saveCheckpoint(workoutId: workoutId, scope: activeScope)
      heartRate = nil
      activeCalories = nil
      startupStoppedAt = nil
      workout.startActivity(with: start)
      try await live.beginCollection(at: start)
      guard session === workout else { return }
      if startupStoppedAt != nil || ending || workout.state == .stopped || workout.state == .ended {
        live.discardWorkout()
        if workout.state != .ended { workout.end() }
        reset(suppressCurrent: suppressOnEnd || !ending)
        return
      }
      collecting = true
      recording = true
      try? await live.addMetadata(["build.bent.fitness.workoutId": workoutId])
    } catch {
      session?.end()
      builder?.discardWorkout()
      state.suppress(workoutId: workoutId)
      state.save()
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

  private func endSession(save: Bool, endDate: Date? = nil) {
    guard let session, !ending else { return }
    ending = true
    shouldSaveOnEnd = save
    let stopAt = endDate ?? (save
      ? state.resolvedEndDate(startedAt: startedAt, fallback: .now, observation: observation)
      : .now)
    plannedEndDate = save ? stopAt : nil
    persistTerminalCheckpoint(save: save, fromPendingFinish: false, suppressRestart: suppressOnEnd, endDate: stopAt)
    if collecting {
      saving = save
      session.stopActivity(with: stopAt)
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
  }

  private func reset(suppressCurrent: Bool) {
    clearCheckpoint()
    state.markEnded(suppressCurrent: suppressCurrent)
    state.save()
    pendingRecoveryTask?.cancel()
    pendingRecoveryTask = nil
    pendingLookupRetry.reset()
    pendingRecovery = nil
    dispositionTask?.cancel()
    dispositionTask = nil
    startedAt = nil
    plannedEndDate = nil
    startupStoppedAt = nil
    session = nil
    builder = nil
    heartRate = nil
    activeCalories = nil
    recording = false
    collecting = false
    ending = false
    awaitingFinishConfirmation = false
    awaitingConfirmation = false
    saving = false
    shouldSaveOnEnd = true
    suppressOnEnd = false
    coordinator.end(.strength)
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
        if collecting { recording = true }
      case .stopped, .ended:
        guard collecting, let builder else {
          if starting {
            startupStoppedAt = date
            if !ending { suppressOnEnd = true }
          } else if !saving, pendingRecovery == nil {
            self.builder?.discardWorkout()
            reset(suppressCurrent: suppressOnEnd || !ending)
          }
          return
        }
        collecting = false
        recording = false
        if ending {
          let save = shouldSaveOnEnd
          let endDate = save
            ? (plannedEndDate ?? state.resolvedEndDate(startedAt: startedAt, fallback: date, observation: observation))
            : date
          persistTerminalCheckpoint(
            save: save, fromPendingFinish: false, suppressRestart: suppressOnEnd, endDate: endDate
          )
          await finalizeWorkout(builder, at: endDate, save: save)
        } else {
          let fromFinish = awaitingFinishConfirmation
          awaitingFinishConfirmation = false
          let endDate = state.resolvedEndDate(startedAt: startedAt, fallback: date, observation: observation)
          if let outcome = state.recoveredStoppedDecision(
            for: observation, checkpointDecision: nil, fromPendingFinish: fromFinish
          ) {
            ending = true
            persistTerminalCheckpoint(
              save: outcome.save, fromPendingFinish: fromFinish,
              suppressRestart: outcome.suppressRestart, endDate: endDate
            )
            await finalizeStoppedRecovery(
              builder, at: endDate, save: outcome.save, suppressRestart: outcome.suppressRestart
            )
          } else {
            saving = true
            awaitingConfirmation = true
            pendingRecovery = PendingStrengthRecovery(
              builder: builder, endDate: endDate, decision: nil, fromPendingFinish: fromFinish
            )
            schedulePendingRecoveryRefresh()
          }
        }
      default:
        break
      }
    }
  }

  nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
    Task { @MainActor in
      guard session === workoutSession else { return }
      if !ending {
        suppressOnEnd = true
        message = "Apple Health recording ended."
      }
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

private extension StrengthWorkout {
  func handlePendingRecoveryDelivery() {
    tryResolvePendingRecovery()
    guard pendingRecovery != nil else { return }
    let needsLookup = WatchConnection.shared.reachable && state.needsPendingLookup(for: observation)
    if pendingLookupRetry.noteDelivery(needsLookup: needsLookup) {
      startPendingRecoveryTask()
    }
  }

  func schedulePendingRecoveryRefresh() {
    guard pendingRecovery != nil,
      pendingLookupRetry.beginPass(needsLookup: state.needsPendingLookup(for: observation))
    else { return }
    startPendingRecoveryTask()
  }

  func startPendingRecoveryTask() {
    pendingRecoveryTask = Task { [weak self] in
      guard let self else { return }
      for attempt in 0..<5 {
        guard !Task.isCancelled, self.pendingRecovery != nil else { break }
        if attempt > 0 {
          try? await Task.sleep(for: .seconds(2))
          guard !Task.isCancelled, self.pendingRecovery != nil else { break }
        }
        let fresh = await WatchConnection.shared.fetchFreshSnapshot(workoutId: self.state.activeWorkoutId)
        self.tryResolvePendingRecovery()
        if self.pendingRecovery == nil { break }
        if fresh, let current = self.observation,
          current.isReady && current.isCloudLoaded && !current.finishedWorkoutsTruncated { break }
        guard WatchConnection.shared.reachable else { break }
      }
      guard !Task.isCancelled else { return }
      self.pendingRecoveryTask = nil
      let stillNeeds = self.pendingRecovery != nil &&
        WatchConnection.shared.reachable && self.state.needsPendingLookup(for: self.observation)
      if self.pendingLookupRetry.finishPass(stillNeedsLookup: stillNeeds) {
        self.schedulePendingRecoveryRefresh()
      }
    }
  }

  func tryResolvePendingRecovery() {
    guard let pending = pendingRecovery, !ending else { return }
    guard let outcome = state.recoveredStoppedDecision(
      for: observation, checkpointDecision: pending.decision, fromPendingFinish: pending.fromPendingFinish
    ) else { return }
    pendingRecovery = nil
    pendingRecoveryTask?.cancel()
    pendingRecoveryTask = nil
    pendingLookupRetry.reset()
    awaitingConfirmation = false
    ending = true
    let endDate = outcome.save
      ? state.resolvedEndDate(startedAt: startedAt, fallback: pending.endDate, observation: observation)
      : pending.endDate
    persistTerminalCheckpoint(
      save: outcome.save, fromPendingFinish: pending.fromPendingFinish,
      suppressRestart: outcome.suppressRestart, endDate: endDate
    )
    Task {
      await finalizeStoppedRecovery(
        pending.builder, at: endDate, save: outcome.save, suppressRestart: outcome.suppressRestart
      )
    }
  }

  func persistTerminalCheckpoint(save: Bool, fromPendingFinish: Bool, suppressRestart: Bool, endDate: Date) {
    guard let workoutId = state.activeWorkoutId, let scope = state.activeScope else { return }
    saveCheckpoint(
      workoutId: workoutId, scope: scope, decision: save ? .save : .discard,
      fromPendingFinish: fromPendingFinish, suppressRestart: suppressRestart, endDate: save ? endDate : nil
    )
    if suppressRestart {
      state.suppress(workoutId: workoutId)
      state.save()
    }
  }

  func finalizeStoppedRecovery(
    _ builder: HKLiveWorkoutBuilder, at endDate: Date, save: Bool, suppressRestart: Bool
  ) async {
    if suppressRestart, state.activeWorkoutId != nil {
      suppressOnEnd = true
      state.suppressAfterRecovery(observation: observation)
      state.save()
    }
    await finalizeWorkout(builder, at: endDate, save: save)
  }

  func scheduleDispositionRefresh(workoutId: String) {
    guard session != nil, !ending, dispositionTask == nil else { return }
    dispositionTask = Task { [weak self] in
      defer { self?.dispositionTask = nil }
      for attempt in 0..<5 {
        guard let self, !Task.isCancelled, self.session != nil, !self.ending else { return }
        if attempt > 0 {
          try? await Task.sleep(for: .seconds(2))
          guard !Task.isCancelled, self.session != nil, !self.ending else { return }
        }
        _ = await WatchConnection.shared.fetchFreshSnapshot(workoutId: workoutId)
        let stillNeedsLookup = self.state.activeWorkoutId == workoutId && (
          self.observation?.freshness == .cached || self.state.action(
            for: self.observation, isForeground: self.watchForeground, sessionBusy: self.coordinator.isBusy
          ) == .resolveDisposition(workoutId: workoutId)
        )
        guard stillNeedsLookup, WatchConnection.shared.reachable else { return }
      }
    }
  }

  func refreshMetrics(from builder: HKLiveWorkoutBuilder) {
    if let bpm = builder.statistics(for: heartRateType)?.mostRecentQuantity()?.doubleValue(for: bpmUnit) {
      heartRate = Int(bpm.rounded())
    }
    if let kcal = builder.statistics(for: activeEnergyType)?.sumQuantity()?.doubleValue(for: .kilocalorie()) {
      activeCalories = Int(kcal.rounded())
    }
  }

  func loadCheckpoint() -> StrengthCheckpoint? {
    guard let checkpointURL, let data = try? Data(contentsOf: checkpointURL) else { return nil }
    return try? JSONDecoder().decode(StrengthCheckpoint.self, from: data)
  }

  func saveCheckpoint(
    workoutId: String, scope: String, decision: StrengthTerminalDecision? = nil,
    fromPendingFinish: Bool = false, suppressRestart: Bool = false, endDate: Date? = nil
  ) {
    guard let startedAt, var url = checkpointURL else { return }
    let value = StrengthCheckpoint(
      startedAt: startedAt, workoutId: workoutId, scope: scope, terminalDecision: decision,
      fromPendingFinish: fromPendingFinish ? true : nil, suppressRestart: suppressRestart ? true : nil,
      endDate: endDate
    )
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

  func clearCheckpoint() {
    if let checkpointURL { try? FileManager.default.removeItem(at: checkpointURL) }
  }
}

import Foundation
import HealthKit
import SwiftUI
import WatchKit

@MainActor
final class RunWorkout: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
  @Published private(set) var plan: RunPlan?
  @Published private(set) var starting = false
  @Published private(set) var paused = false
  @Published private(set) var saving = false
  @Published private(set) var message: String?
  @Published private(set) var seconds = 0.0
  @Published private(set) var metres = 0.0
  @Published private(set) var paceFeedback: String?
  @Published private(set) var halfway: HalfwayTracking?
  @Published private(set) var routeStatus: RunRoute.Status?
  @Published private(set) var progress = RunProgress()
  @Published var voice = UserDefaults.standard.object(forKey: "runVoice") as? Bool ?? true {
    didSet {
      UserDefaults.standard.set(voice, forKey: "runVoice")
      if !voice { cancelCue() }
    }
  }

  private let health = HKHealthStore()
  private let distance = HKQuantityType(.distanceWalkingRunning)
  private let routeType = HKSeriesType.workoutRoute()
  private var session: HKWorkoutSession?
  private var builder: HKLiveWorkoutBuilder?
  private var route: RunRoute?
  private var pendingRoutes: [String: RunRoute] = [:]
  private var pendingRouteTask: Task<Void, Never>?
  private var pendingStart: (plan: RunPlan, expiresAt: Date)?
  private var watchForeground = false
  private var startedAt: Date?
  private let halfwayLegKey = "build.bent.fitness.halfwayLeg"
  private let stepIndexKey = "build.bent.fitness.runStep.index"
  private var halfwayLegRequested = false
  private var pauseRequested = false
  private var clock: Task<Void, Never>?
  private var collecting = false
  private var lastInstructionSeconds = 0.0
  private let halfwayCue = "Halfway. Turn around here if you're retracing your route."

  private struct Checkpoint: Codable {
    let startedAt: Date
    let plan: RunPlan
    let progress: RunProgress
    let halfway: HalfwayTracking?
    let routeHasLocations: Bool?
  }

  private let checkpointURL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
    .first?.appendingPathComponent("active-run.json")

  private func checkpoint() -> Checkpoint? {
    guard let checkpointURL, let data = try? Data(contentsOf: checkpointURL) else { return nil }
    return try? JSONDecoder().decode(Checkpoint.self, from: data)
  }

  private func saveCheckpoint() {
    guard let startedAt, let plan, var url = checkpointURL else { return }
    let value = Checkpoint(startedAt: startedAt, plan: plan, progress: progress, halfway: halfway,
      routeHasLocations: route?.hasLocations)
    guard let data = try? JSONEncoder().encode(value) else { return }
    do {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: url, options: .atomic)
      var resourceValues = URLResourceValues()
      resourceValues.isExcludedFromBackup = true
      try url.setResourceValues(resourceValues)
    } catch {
      // The in-progress workout can continue if the Watch cannot write a checkpoint.
    }
  }

  private func clearCheckpoint() {
    if let checkpointURL { try? FileManager.default.removeItem(at: checkpointURL) }
  }

  var step: RunPlan.Step? {
    guard let steps = plan?.run.steps, steps.indices.contains(progress.index) else { return nil }
    return steps[progress.index]
  }

  func start(_ run: RunPlan) async {
    guard !starting, session == nil, !saving, run.isCurrent else { return }
    guard readyToStart(run) else { return }
    starting = true
    message = nil
    defer { starting = false }
    guard HKHealthStore.isHealthDataAvailable() else {
      message = "Apple Health is unavailable on this Watch."
      return
    }
    do {
      let workoutType = HKObjectType.workoutType()
      try await health.requestAuthorization(toShare: [workoutType, routeType], read: [workoutType, distance, routeType])
      guard health.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized else {
        message = "Allow Fitness to save workouts in Apple Health, then try again."
        return
      }
      guard session == nil, readyToStart(run) else { return }
      prepareRoute()
      await route?.requestPermissionBeforeStart()
      guard session == nil, readyToStart(run) else {
        route = nil
        return
      }
      guard run.isCurrent else {
        route = nil
        message = "Open Fitness on iPhone to load today's run."
        return
      }
      let configuration = HKWorkoutConfiguration()
      configuration.activityType = .running
      configuration.locationType = .outdoor
      let workout = try HKWorkoutSession(healthStore: health, configuration: configuration)
      let live = attach(workout)
      let start = Date()
      startedAt = start
      plan = run
      progress = RunProgress()
      progress.beginRecording(at: start)
      halfway = run.distanceGoalMetres.map { HalfwayTracking(goalMetres: $0, start: start) }
      seconds = 0
      lastInstructionSeconds = 0
      metres = 0
      paused = false
      saveCheckpoint()
      route?.startLocationUpdates()
      workout.startActivity(with: start)
      try await live.beginCollection(at: start)
      guard session === workout, !saving else { return }
      connectRoute(to: live)
      collecting = true
      route?.resume(at: start)
      announceStep()
      startClock()
    } catch {
      session?.end()
      builder?.discardWorkout()
      reset()
      message = "The run could not start. Check Apple Health access and try again."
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

  private func prepareRoute(recoveredLocations: Bool = false, recovering: Bool = false) {
    guard health.authorizationStatus(for: routeType) == .sharingAuthorized else {
      routeStatus = .healthAccess
      return
    }
    route = RunRoute(recoveredLocations: recoveredLocations, recovering: recovering,
      isRunning: { [weak self] in self?.session?.state == .running && self?.pauseRequested == false },
      isForeground: { [weak self] in self?.watchForeground == true },
      didStartRecording: { [weak self] in self?.saveCheckpoint() },
      statusChanged: { [weak self] status in
        if self?.routeStatus != status { self?.routeStatus = status }
      })
  }

  private func connectRoute(to live: HKLiveWorkoutBuilder) {
    guard let route else { return }
    guard let routeBuilder = live.seriesBuilder(for: routeType) as? HKWorkoutRouteBuilder else {
      route.stop()
      self.route = nil
      routeStatus = .unavailable
      return
    }
    route.connect(routeBuilder)
  }

  func setWatchForeground(_ foreground: Bool) {
    watchForeground = foreground
    if foreground {
      route?.refreshRecording()
      finishPendingRoutes()
      startPendingRun()
    }
  }

  func recover() async {
    guard !starting, session == nil else { return }
    starting = true
    defer { starting = false }
    do {
      guard let workout = try await health.recoverActiveWorkoutSession() else {
        clearCheckpoint()
        return
      }
      let live = attach(workout)
      let start = live.startDate ?? workout.startDate ?? Date()
      startedAt = start
      let saved = checkpoint().flatMap { abs($0.startedAt.timeIntervalSince(start)) < 1 ? $0 : nil }
      plan = saved?.plan ?? RunPlan(
        scope: "", voiceScope: nil, day: "", expiresAt: 0, distanceGoalMetres: nil,
        run: RunPlan.Workout(name: "Recovered run", steps: [])
      )
      progress = saved?.progress ?? RunProgress()
      halfway = saved?.halfway
      paused = workout.state == .paused
      let recoveredAt = Date()
      seconds = live.elapsedTime(at: recoveredAt)
      metres = recordedDistance(live)
      if step != nil {
        if progress.index == 0 {
          progress.beginRecording(at: start)
        } else {
          progress.beginRecording(at: recoveredAt, seconds: seconds, metres: metres)
        }
      }
      lastInstructionSeconds = seconds
      collecting = true
      prepareRoute(recoveredLocations: saved?.routeHasLocations ?? false, recovering: true)
      connectRoute(to: live)
      saveCheckpoint()
      if workout.state == .ended || workout.state == .stopped {
        await saveWorkout(live, at: workout.endDate ?? Date())
      } else {
        if !paused { route?.resume(at: .now) }
        startClock()
      }
    } catch {
      message = "The run could not be recovered."
    }
  }

  private func startClock() {
    clock = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(500))
        guard !Task.isCancelled, let self else { return }
        self.updateProgress()
      }
    }
  }

  func pauseOrResume() {
    guard collecting, !saving, let session else { return }
    if paused && session.state == .paused {
      session.resume()
    } else if !paused && session.state == .running {
      pauseRequested = true
      route?.pause()
      session.pause()
    }
  }

  func nextStep() {
    guard collecting, !saving, !paused, step != nil, let builder else { return }
    let date = Date()
    seconds = max(seconds, builder.elapsedTime(at: date))
    metres = max(metres, recordedDistance(builder))
    advanceStep(at: date, ending: .runnerAdvanced)
  }

  private func advanceStep(at date: Date, ending: RunProgress.StepEnding) {
    paceFeedback = nil
    progress.advance(at: date, seconds: seconds, metres: metres, ending: ending)
    saveCheckpoint()
    if step == nil {
      instruction("Run steps complete.")
    } else {
      announceStep()
    }
  }

  func toggleHalfwayTracking() {
    guard collecting, !saving, !paused, !pauseRequested, session?.state == .running,
      halfway?.announced == false, halfway?.pendingLeg == nil else { return }
    halfway?.togglePause(at: .now)
    saveCheckpoint()
    if let builder { updateHalfway(builder, workoutMetres: recordedDistance(builder)) }
    WKInterfaceDevice.current().play(.click)
  }

  func finish() {
    guard collecting, !saving else { return }
    saving = true
    clock?.cancel()
    route?.stop()
    session?.stopActivity(with: .now)
  }

  func startFailed() {
    if session == nil {
      message = "Open Fitness on iPhone and try again."
    }
  }

  func dismissMessage() {
    message = nil
  }

  private func announceStep() {
    guard let step else { return }
    instruction(step.instruction)
  }

  private func updateHalfway(_ builder: HKLiveWorkoutBuilder, workoutMetres: Double) {
    guard let session, session.state == .running, !pauseRequested,
      let tracking = halfway, !tracking.announced else { return }

    let current = builder.currentWorkoutActivity
    let currentNumber = current?.metadata?[halfwayLegKey] as? Int
    if let pending = tracking.pendingLeg {
      if currentNumber == pending.number {
        _ = halfway?.confirmLeg(pending.number)
        halfwayLegRequested = false
        saveCheckpoint()
      } else if !halfwayLegRequested, session.currentActivity.metadata?[halfwayLegKey] as? Int != pending.number {
        halfwayLegRequested = true
        session.beginNewActivity(configuration: session.workoutConfiguration, date: pending.date,
          metadata: [halfwayLegKey: pending.number])
      }
      return
    }
    guard workoutMetres >= tracking.goalMetres / 2, let current else { return }
    let activities = builder.workoutActivities.filter { $0.endDate != nil && $0.uuid != current.uuid } + [current]
    let legs = activities.compactMap { activity -> HalfwayTracking.LegDistance? in
      guard let number = activity.metadata?[halfwayLegKey] as? Int else { return nil }
      let metres = activity.statistics(for: distance)?.sumQuantity()?.doubleValue(for: .meter()) ?? 0
      return .init(number: number, metres: metres)
    }
    if tracking.hasReachedTurnaround(workoutMetres: workoutMetres, legs: legs), session.state == .running {
      halfway?.markAnnounced()
      saveCheckpoint()
      instruction(halfwayCue, halfway: true)
    }
  }

  private func instruction(_ text: String, halfway: Bool = false) {
    lastInstructionSeconds = seconds
    WKInterfaceDevice.current().play(.notification)
    say(text, halfway: halfway)
  }

  private func recordedDistance(_ builder: HKLiveWorkoutBuilder) -> Double {
    builder.statistics(for: distance)?.sumQuantity()?.doubleValue(for: .meter()) ?? 0
  }

  private func say(_ text: String, halfway: Bool = false) {
    guard voice, let scope = plan?.voiceScope else { return }
    WatchConnection.shared.runCue(text, scope: scope, halfway: halfway)
  }

  private func cancelCue() {
    guard let scope = plan?.voiceScope else { return }
    WatchConnection.shared.runCue("", scope: scope)
  }

  private func updateProgress() {
    guard collecting, !paused, !saving, let builder else { return }
    let workoutMetres = recordedDistance(builder)
    metres = max(metres, workoutMetres)
    let date = Date()
    let elapsed = builder.elapsedTime(at: date)
    seconds = max(seconds, elapsed)
    updateHalfway(builder, workoutMetres: workoutMetres)
    if let step, progress.remaining(step, seconds: seconds, metres: metres) <= 0 {
      advanceStep(at: date, ending: .targetReached)
    } else if seconds - lastInstructionSeconds >= 6,
      let step, let cue = progress.paceCue(step, seconds: seconds, metres: metres) {
      paceFeedback = cue.rawValue
      say(cue.rawValue)
      saveCheckpoint()
    }
  }

  private func saveSegments(_ builder: HKLiveWorkoutBuilder) async -> Bool {
    let steps = plan?.run.steps ?? []
    let saved = Set(builder.workoutEvents.compactMap { event in
      event.type == .segment ? event.metadata?[stepIndexKey] as? Int : nil
    })
    let events = progress.segments.compactMap { segment -> HKWorkoutEvent? in
      guard steps.indices.contains(segment.index), !saved.contains(segment.index) else { return nil }
      let step = steps[segment.index]
      let prefix = "build.bent.fitness.runStep."
      var metadata: [String: Any] = [
        stepIndexKey: segment.index,
        prefix + "name": step.name,
        prefix + "metric": step.metric.rawValue,
        prefix + "target": step.target,
        prefix + "activeSeconds": segment.seconds,
        prefix + "distanceMetres": segment.metres,
        prefix + "ending": segment.ending.rawValue,
      ]
      if let pace = step.pace {
        metadata[prefix + "paceFastSecondsPerKm"] = pace.fast
        metadata[prefix + "paceSlowSecondsPerKm"] = pace.slow
      }
      return HKWorkoutEvent(type: .segment, dateInterval: segment.interval, metadata: metadata)
    }
    guard !events.isEmpty else { return true }
    do {
      try await builder.addWorkoutEvents(events)
      return true
    } catch {
      return false
    }
  }

  private func saveWorkout(_ builder: HKLiveWorkoutBuilder, at date: Date) async {
    saving = true
    collecting = false
    clock?.cancel()
    route?.stop()
    await route?.drain()
    if step != nil {
      progress.endStep(at: date, seconds: builder.elapsedTime(at: date), metres: recordedDistance(builder), ending: .runEnded)
      saveCheckpoint()
    }
    let segmentsSaved = await saveSegments(builder)
    let routeIdentifier = route?.hasLocations == true ? await routeWorkoutIdentifier(builder) : nil
    do {
      try await builder.endCollection(at: date)
      var workout = try await builder.finishWorkout()
      if workout == nil, let routeIdentifier {
        // Keep the route builder while HealthKit waits for the device to unlock.
        workout = await savedRouteWorkout(identifier: routeIdentifier)
      }
      var routeResult = await route?.finish(with: workout) ?? .notRecorded
      if routeResult == .pending {
        if let routeIdentifier, let route {
          pendingRoutes[routeIdentifier] = route
        } else {
          routeResult = .failed
        }
      }
      showSaveResult(segmentsSaved: segmentsSaved, routeResult: routeResult)
    } catch {
      builder.discardWorkout()
      message = "Apple Health could not save this run."
    }
    if session?.state == .stopped { session?.end() }
    reset()
    finishPendingRoutes()
  }

  private func reset() {
    clock?.cancel()
    clock = nil
    clearCheckpoint()
    startedAt = nil
    session = nil
    builder = nil
    route?.stop()
    route = nil
    routeStatus = nil
    plan = nil
    paceFeedback = nil
    halfway = nil
    halfwayLegRequested = false
    pauseRequested = false
    paused = false
    saving = false
    collecting = false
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
      case .paused:
        paused = workoutSession.state == .paused
        pauseRequested = false
        if paused {
          route?.pause()
          cancelCue()
        }
      case .running:
        paused = workoutSession.state == .paused
        if fromState == .paused { halfwayLegRequested = false }
        if !paused { route?.resume(at: date) }
      case .stopped, .ended:
        guard collecting, let builder else {
          if !saving { reset() }
          return
        }
        // Stop duplicate end callbacks without hiding the saving state.
        collecting = false
        await saveWorkout(builder, at: date)
      default:
        break
      }
    }
  }

  nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
    Task { @MainActor in
      guard session === workoutSession else { return }
      // A competing workout ends this session. The ended callback saves collected data.
      message = "The Watch ended this workout."
    }
  }

  nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

  nonisolated func workoutBuilder(
    _ workoutBuilder: HKLiveWorkoutBuilder,
    didCollectDataOf collectedTypes: Set<HKSampleType>
  ) {}
}

private extension RunWorkout {
  func readyToStart(_ run: RunPlan) -> Bool {
    if let snapshot = WatchConnection.shared.snapshot, snapshot.scope != run.scope {
      message = "Open Fitness on iPhone to load today's run."
      return false
    }
    guard watchForeground else {
      pendingStart = (run, .now.addingTimeInterval(45))
      return false
    }
    pendingStart = nil
    return true
  }

  func startPendingRun() {
    guard let pendingStart else { return }
    self.pendingStart = nil
    guard session == nil else { return }
    guard pendingStart.expiresAt > .now else {
      message = "Start the run on Apple Watch or try again on iPhone."
      return
    }
    Task { await start(pendingStart.plan) }
  }

  func routeWorkoutIdentifier(_ builder: HKLiveWorkoutBuilder) async -> String? {
    guard route != nil else { return nil }
    if let identifier = builder.metadata[HKMetadataKeyExternalUUID] as? String { return identifier }
    let identifier = UUID().uuidString
    do {
      try await builder.addMetadata([HKMetadataKeyExternalUUID: identifier])
      return identifier
    } catch {
      // A directly returned workout can still take the route.
      return nil
    }
  }

  func savedRouteWorkout(identifier: String) async -> HKWorkout? {
    let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
      HKQuery.predicateForObjects(withMetadataKey: HKMetadataKeyExternalUUID, allowedValues: [identifier]),
      HKQuery.predicateForObjects(from: HKSource.default()),
      HKQuery.predicateForWorkouts(with: .running),
    ])
    let query = HKSampleQueryDescriptor(predicates: [.workout(predicate)], sortDescriptors: [], limit: 1)
    return try? await query.result(for: health).first
  }

  func finishPendingRoutes() {
    guard watchForeground, pendingRouteTask == nil, !pendingRoutes.isEmpty else { return }
    pendingRouteTask = Task { [weak self] in
      guard let self else { return }
      defer { pendingRouteTask = nil }
      for (identifier, collector) in pendingRoutes {
        guard let workout = await savedRouteWorkout(identifier: identifier) else { continue }
        let result = await collector.finish(with: workout)
        pendingRoutes.removeValue(forKey: identifier)
        if plan == nil { message = routeSaveMessage(result) }
      }
    }
  }

  func showSaveResult(segmentsSaved: Bool, routeResult: RunRoute.SaveResult) {
    var details = ["Run saved to Apple Health."]
    if !segmentsSaved { details.append("Run steps could not be saved.") }
    details.append(routeSaveMessage(routeResult))
    message = details.joined(separator: " ")
    let fullySaved = segmentsSaved && routeResult == .saved
    WKInterfaceDevice.current().play(fullySaved ? .success : .notification)
    say(fullySaved ? "Run complete." : "Run saved. Check your Watch for details.")
  }

  func routeSaveMessage(_ result: RunRoute.SaveResult) -> String {
    switch result {
    case .saved: "GPS route saved."
    case .partial: "GPS route saved. Some locations may be missing."
    case .notRecorded: "No GPS route was recorded."
    case .failed: "The GPS route could not be saved."
    case .pending: "Unlock your Watch and open Fitness to finish saving the GPS route."
    }
  }
}

struct RunWorkoutView: View {
  @ObservedObject var run: RunWorkout
  let plan: RunPlan
  @State private var confirmFinish = false

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(plan.run.name).font(.headline).accessibilityAddTraits(.isHeader)
      stepStatus
    }
    if run.saving {
      ProgressView("Saving run…")
    } else {
      Button(run.paused ? "Resume run" : "Pause run") { run.pauseOrResume() }
        .accessibilityHint("Pauses or resumes the workout, steps and GPS recording.")
      recordingStatus
      if run.progress.index + 1 < plan.run.steps.count {
        Button("Next step") { run.nextStep() }.disabled(run.paused)
      }
      if let halfway = run.halfway {
        Divider()
        if halfway.announced {
          Text("Halfway reached").font(.footnote)
        } else {
          Button(halfway.paused ? "Resume halfway tracking" : "Pause halfway tracking") {
            run.toggleHalfwayTracking()
          }
          .disabled(run.paused || halfway.pendingLeg != nil)
          .accessibilityHint("Changes the turnaround count while your workout keeps recording.")
          if halfway.paused && !run.paused {
            Text("Detour in progress. Workout recording continues.").font(.footnote)
          }
        }
        Divider()
      }
      Button("Finish run", role: .destructive) { confirmFinish = true }
        .confirmationDialog("Finish this run?", isPresented: $confirmFinish) {
          Button("Finish run", role: .destructive) { run.finish() }
        }
      Toggle("Spoken cues on iPhone", isOn: $run.voice)
    }
  }

  @ViewBuilder
  private var stepStatus: some View {
    if let step = run.step {
      Text("Step \(run.progress.index + 1) of \(plan.run.steps.count)").font(.footnote)
      Text(step.name).font(.headline)
      let remaining = Int(ceil(run.progress.remaining(step, seconds: run.seconds, metres: run.metres)))
      if step.metric == .time {
        Text(Duration.seconds(remaining).formatted(.time(pattern: .minuteSecond)))
          .font(.system(.largeTitle, design: .rounded, weight: .semibold))
          .monospacedDigit()
          .accessibilityLabel("\(spokenDuration(remaining)) remaining")
      } else {
        Text("\(remaining) m left").font(.title2).monospacedDigit()
          .accessibilityLabel(remaining == 1 ? "1 metre remaining" : "\(remaining) metres remaining")
      }
    } else {
      Text("Run steps complete").font(.headline)
      Text("\((run.metres / 1000).formatted(.number.precision(.fractionLength(2)))) km")
        .font(.footnote)
        .monospacedDigit()
    }
  }

  @ViewBuilder
  private var recordingStatus: some View {
    VStack(alignment: .leading, spacing: 3) {
      if run.paused {
        Text("Run paused")
      } else if let status = run.routeStatus {
        Text(status.rawValue)
      }
      if run.step?.metric == .distance, run.seconds >= 15, run.metres == 0 {
        Text("Waiting for running distance.")
      }
      if run.step != nil, let pace = run.progress.averagePace(seconds: run.seconds, metres: run.metres) {
        Text("\(Duration.seconds(Int(pace)).formatted(.time(pattern: .minuteSecond))) /km")
          .monospacedDigit()
          .accessibilityLabel("\(spokenDuration(Int(pace))) per kilometre")
      }
      if let feedback = run.paceFeedback { Text(feedback) }
    }
    .font(.footnote)
  }

  private func spokenDuration(_ seconds: Int) -> String {
    Duration.seconds(seconds).formatted(.units(allowed: [.minutes, .seconds], width: .wide))
  }
}

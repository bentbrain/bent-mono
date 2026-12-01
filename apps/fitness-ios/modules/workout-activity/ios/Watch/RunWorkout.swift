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
  @Published private(set) var progress = RunProgress()
  @Published var voice = UserDefaults.standard.object(forKey: "runVoice") as? Bool ?? true {
    didSet {
      UserDefaults.standard.set(voice, forKey: "runVoice")
      if !voice { cancelCue() }
    }
  }

  private let health = HKHealthStore()
  private let distance = HKQuantityType(.distanceWalkingRunning)
  private var session: HKWorkoutSession?
  private var builder: HKLiveWorkoutBuilder?
  private var startedAt: Date?
  private var distanceQuery: HKAnchoredObjectQuery?
  private var distanceAnchor: HKQueryAnchor?
  private var distanceReplaying = false
  private var pauseRequested = false
  private var halfwayReading: HalfwayTracking.WorkoutReading?
  private var clock: Task<Void, Never>?
  private var collecting = false
  private var lastInstructionSeconds = 0.0
  private let halfwayCue = "Halfway. Turn around here if you're retracing your route."

  private struct Checkpoint: Codable {
    let startedAt: Date
    let plan: RunPlan
    let progress: RunProgress
    let halfway: HalfwayTracking?
    let anchor: Data?
  }

  private let checkpointURL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
    .first?.appendingPathComponent("active-run.json")

  private func checkpoint() -> Checkpoint? {
    guard let checkpointURL, let data = try? Data(contentsOf: checkpointURL) else { return nil }
    return try? JSONDecoder().decode(Checkpoint.self, from: data)
  }

  private func saveCheckpoint() {
    guard let startedAt, let plan, var url = checkpointURL else { return }
    let anchor = distanceAnchor.flatMap { try? NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true) }
    let value = Checkpoint(startedAt: startedAt, plan: plan, progress: progress, halfway: halfway, anchor: anchor)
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
    starting = true
    message = nil
    defer { starting = false }
    guard HKHealthStore.isHealthDataAvailable() else {
      message = "Apple Health is unavailable on this Watch."
      return
    }
    do {
      try await health.requestAuthorization(toShare: [HKObjectType.workoutType()], read: [distance])
      guard health.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized else {
        message = "Allow Fitness to save workouts in Apple Health, then try again."
        return
      }
      guard run.isCurrent else {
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
      halfway = run.distanceGoalMetres.map { HalfwayTracking(goalMetres: $0, start: start) }
      seconds = 0
      lastInstructionSeconds = 0
      metres = 0
      paused = false
      saveCheckpoint()
      workout.startActivity(with: start)
      try await live.beginCollection(at: start)
      guard session === workout, !saving else { return }
      collecting = true
      startDistanceQuery(at: start)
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
    live.shouldCollectWorkoutEvents = true
    live.delegate = self
    workout.delegate = self
    session = workout
    builder = live
    return live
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
      distanceAnchor = saved?.anchor.flatMap { try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: $0) }
      paused = workout.state == .paused
      seconds = live.elapsedTime(at: .now)
      metres = recordedDistance(live)
      lastInstructionSeconds = seconds
      collecting = true
      reconcileWorkoutPauses(live)
      saveCheckpoint()
      if workout.state == .ended || workout.state == .stopped {
        await saveWorkout(live, at: workout.endDate ?? Date())
      } else {
        startDistanceQuery(at: start)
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

  private func startDistanceQuery(at start: Date) {
    guard let halfway, !halfway.announced else { return }
    let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
      HKQuery.predicateForSamples(withStart: start, end: nil, options: []),
      HKQuery.predicateForObjects(from: Set([HKDevice.local()])),
    ])
    let query = HKAnchoredObjectQuery(type: distance, predicate: predicate,
      anchor: distanceAnchor, limit: HKObjectQueryNoLimit, resultsHandler: receiveDistance)
    query.updateHandler = receiveDistance
    distanceReplaying = true
    distanceQuery = query
    health.execute(query)
  }

  private nonisolated func receiveDistance(
    _ query: HKAnchoredObjectQuery, _ samples: [HKSample]?, _ deleted: [HKDeletedObject]?,
    _ anchor: HKQueryAnchor?, _ error: Error?
  ) {
    let added = (samples ?? []).compactMap { value -> RunDistanceSample? in
      guard let sample = value as? HKQuantitySample else { return nil }
      return RunDistanceSample(id: sample.uuid, start: sample.startDate, end: sample.endDate,
        metres: sample.quantity.doubleValue(for: .meter()))
    }
    let removed = (deleted ?? []).map(\.uuid)
    DispatchQueue.main.async {
      guard self.distanceQuery === query, error == nil else { return }
      self.distanceAnchor = anchor
      self.halfway?.observe(added, deleted: removed)
      self.distanceReplaying = false
      self.saveCheckpoint()
    }
  }

  private func stopDistanceQuery() {
    if let distanceQuery { health.stop(distanceQuery) }
    distanceQuery = nil
    distanceAnchor = nil
    distanceReplaying = false
  }

  func pauseOrResume() {
    guard collecting, !saving, let session else { return }
    if paused && session.state == .paused {
      session.resume()
    } else if !paused && session.state == .running {
      pauseRequested = true
      halfwayReading = nil
      session.pause()
    }
  }

  func nextStep() {
    guard collecting, !saving, !paused, step != nil else { return }
    paceFeedback = nil
    progress.advance(seconds: seconds, metres: metres)
    saveCheckpoint()
    if step == nil {
      instruction("Run steps complete.")
    } else {
      announceStep()
    }
  }

  func toggleHalfwayTracking() {
    guard collecting, !saving, halfway?.announced == false else { return }
    halfway?.togglePause(at: .now)
    halfwayReading = nil
    saveCheckpoint()
  }

  func finish() {
    guard collecting, !saving else { return }
    saving = true
    clock?.cancel()
    stopDistanceQuery()
    session?.end()
  }

  func startFailed() {
    if session == nil {
      message = "Open Fitness on iPhone and try again."
    }
  }

  private func announceStep() {
    guard let step else { return }
    instruction(step.instruction)
  }

  private func reconcileWorkoutPauses(_ builder: HKLiveWorkoutBuilder) {
    guard var tracking = halfway, !tracking.announced else { return }
    let pauses = builder.workoutEvents.compactMap { event -> HalfwayTracking.WorkoutPause? in
      switch event.type {
      case .pause, .motionPaused: return .init(date: event.dateInterval.start, paused: true)
      case .resume, .motionResumed: return .init(date: event.dateInterval.start, paused: false)
      default: return nil
      }
    }
    if tracking.recordWorkoutPauses(pauses) {
      halfway = tracking
      halfwayReading = nil
      saveCheckpoint()
    }
  }

  private func checkHalfway(_ builder: HKLiveWorkoutBuilder, reading current: HalfwayTracking.WorkoutReading) {
    reconcileWorkoutPauses(builder)
    guard let halfway, !halfway.paused, !halfway.announced, !distanceReplaying,
      !pauseRequested, session?.state == .running else {
      halfwayReading = nil
      return
    }
    let reading = halfwayReading ?? current
    switch halfway.turnaround(at: reading) {
    case .ahead:
      halfwayReading = nil
    case .awaitingDistance:
      halfwayReading = reading
    case .reached:
      // Allow pending session events to land before committing the one-time cue.
      halfwayReading = reading
      guard current.date.timeIntervalSince(reading.date) >= 2 else { return }
      announceHalfway()
    }
  }

  private func announceHalfway() {
    guard !pauseRequested, session?.state == .running else {
      halfwayReading = nil
      return
    }
    halfway?.markAnnounced()
    halfwayReading = nil
    stopDistanceQuery()
    saveCheckpoint()
    instruction(halfwayCue, halfway: true)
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
    if halfway?.announced == false {
      checkHalfway(builder, reading: .init(date: date, elapsed: elapsed, metres: workoutMetres))
    }
    if let step, progress.remaining(step, seconds: seconds, metres: metres) <= 0 {
      nextStep()
    } else if seconds - lastInstructionSeconds >= 6,
      let step, let cue = progress.paceCue(step, seconds: seconds, metres: metres) {
      paceFeedback = cue.rawValue
      say(cue.rawValue)
      saveCheckpoint()
    }
  }

  private func saveWorkout(_ builder: HKLiveWorkoutBuilder, at date: Date) async {
    saving = true
    collecting = false
    clock?.cancel()
    stopDistanceQuery()
    do {
      try await builder.endCollection(at: date)
      _ = try await builder.finishWorkout()
      message = "Run saved to Apple Health."
      WKInterfaceDevice.current().play(.success)
      say("Run complete.")
    } catch {
      builder.discardWorkout()
      message = "Apple Health could not save this run."
    }
    reset()
  }

  private func reset() {
    clock?.cancel()
    clock = nil
    stopDistanceQuery()
    clearCheckpoint()
    startedAt = nil
    session = nil
    builder = nil
    plan = nil
    paceFeedback = nil
    halfway = nil
    halfwayReading = nil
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
        halfwayReading = nil
        halfway?.recordWorkoutPauses([.init(date: date, paused: true)])
        saveCheckpoint()
        if paused { cancelCue() }
      case .running:
        paused = workoutSession.state == .paused
        if fromState == .paused {
          halfwayReading = nil
          halfway?.recordWorkoutPauses([.init(date: date, paused: false)])
        }
        saveCheckpoint()
      case .ended:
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

  nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {
    Task { @MainActor in
      guard builder === workoutBuilder else { return }
      reconcileWorkoutPauses(workoutBuilder)
    }
  }

  nonisolated func workoutBuilder(
    _ workoutBuilder: HKLiveWorkoutBuilder,
    didCollectDataOf collectedTypes: Set<HKSampleType>
  ) {}
}

struct RunWorkoutView: View {
  @ObservedObject var run: RunWorkout
  let plan: RunPlan
  @State private var confirmFinish = false

  var body: some View {
    Text(plan.run.name).font(.headline).accessibilityAddTraits(.isHeader)
    if let step = run.step {
      Text("Step \(run.progress.index + 1) of \(plan.run.steps.count)").font(.footnote)
      Text(step.name).font(.headline)
      let remaining = Int(ceil(run.progress.remaining(step, seconds: run.seconds, metres: run.metres)))
      if step.metric == .time {
        Text(Duration.seconds(remaining).formatted(.time(pattern: .minuteSecond)))
          .font(.system(.largeTitle, design: .rounded, weight: .semibold))
          .monospacedDigit()
      } else {
        Text("\(remaining) m left").font(.title2).monospacedDigit()
        if run.seconds >= 15, run.metres == 0 {
          Text("Waiting for running distance.").font(.footnote)
        }
      }
      if let pace = run.progress.averagePace(seconds: run.seconds, metres: run.metres) {
        Text("\(Duration.seconds(Int(pace)).formatted(.time(pattern: .minuteSecond))) /km")
          .font(.footnote)
          .monospacedDigit()
      }
    } else {
      if !plan.run.steps.isEmpty { Text("Run steps complete").font(.headline) }
      Text("\((run.metres / 1000).formatted(.number.precision(.fractionLength(2)))) km")
        .font(.footnote)
        .monospacedDigit()
    }
    if let feedback = run.paceFeedback { Text(feedback).font(.footnote) }
    if run.saving {
      ProgressView("Saving run…")
    } else {
      Button(run.paused ? "Resume run" : "Pause run") { run.pauseOrResume() }
      if run.progress.index + 1 < plan.run.steps.count {
        Button("Next step") { run.nextStep() }.disabled(run.paused)
      }
      if let halfway = run.halfway {
        if halfway.announced {
          Text("Halfway reached").font(.footnote)
        } else {
          Button(halfway.paused ? "Resume halfway tracking" : "Pause halfway tracking") {
            run.toggleHalfwayTracking()
          }
        }
      }
      Button("Finish run", role: .destructive) { confirmFinish = true }
        .confirmationDialog("Finish this run?", isPresented: $confirmFinish) {
          Button("Finish run", role: .destructive) { run.finish() }
        }
      Toggle("Spoken cues on iPhone", isOn: $run.voice)
    }
  }
}

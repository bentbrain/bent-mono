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
  private var clock: Task<Void, Never>?
  private var collecting = false
  private var lastInstructionSeconds = 0.0
  private let halfwayCue = "You're halfway through your planned run distance."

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
      let live = workout.associatedWorkoutBuilder()
      workout.delegate = self
      live.delegate = self
      live.dataSource = HKLiveWorkoutDataSource(healthStore: health, workoutConfiguration: configuration)
      session = workout
      builder = live
      plan = run
      progress = RunProgress()
      halfway = run.distanceGoalMetres.map { HalfwayTracking(goalMetres: $0) }
      seconds = 0
      lastInstructionSeconds = 0
      metres = 0
      paused = false
      let start = Date()
      workout.startActivity(with: start)
      try await live.beginCollection(at: start)
      guard session === workout, !saving else { return }
      collecting = true
      announceStep()
      clock = Task { [weak self] in
        while !Task.isCancelled {
          try? await Task.sleep(for: .milliseconds(500))
          guard !Task.isCancelled, let self else { return }
          self.updateProgress()
        }
      }
    } catch {
      session?.end()
      builder?.discardWorkout()
      reset()
      message = "The run could not start. Check Apple Health access and try again."
    }
  }

  func pauseOrResume() {
    guard collecting, !saving else { return }
    if paused { session?.resume() }
    else { session?.pause() }
  }

  func nextStep() {
    advance(afterHalfway: false)
  }

  private func advance(afterHalfway: Bool) {
    guard collecting, !saving, !paused else { return }
    paceFeedback = nil
    progress.advance(seconds: seconds, metres: metres)
    if step == nil {
      instruction(afterHalfway ? "\(halfwayCue) Run steps complete." : "Run steps complete.")
    } else {
      announceStep(afterHalfway: afterHalfway)
    }
  }

  func toggleHalfwayTracking() {
    guard collecting, !saving, var tracker = halfway, !tracker.announced else { return }
    // Attribute everything measured so far to the leg being left.
    let reached = tracker.observe(currentDistance())
    if !reached { tracker.togglePause() }
    halfway = tracker
    if reached { announceHalfway() }
  }

  func finish() {
    guard collecting, !saving else { return }
    saving = true
    clock?.cancel()
    cancelCue()
    session?.end()
  }

  func startFailed() {
    if session == nil {
      message = "Open Fitness on iPhone and try again."
    }
  }

  private func announceStep(afterHalfway: Bool = false) {
    guard let step else { return }
    instruction(afterHalfway ? "\(halfwayCue) \(step.instruction)" : step.instruction)
  }

  private func announceHalfway() {
    instruction(halfwayCue)
  }

  private func instruction(_ text: String) {
    lastInstructionSeconds = seconds
    WKInterfaceDevice.current().play(.notification)
    say(text)
  }

  private func currentDistance() -> Double {
    max(metres, builder?.statistics(for: distance)?.sumQuantity()?.doubleValue(for: .meter()) ?? 0)
  }

  private func say(_ text: String) {
    guard voice, let plan else { return }
    WatchConnection.shared.runCue(text, scope: plan.scope)
  }

  private func cancelCue() {
    guard let plan else { return }
    WatchConnection.shared.runCue("", scope: plan.scope)
  }

  private func updateProgress() {
    guard collecting, !paused, !saving, let builder else { return }
    seconds = max(seconds, builder.elapsedTime(at: .now))
    metres = currentDistance()
    let reachedHalfway = halfway?.observe(metres) ?? false
    if let step, progress.remaining(step, seconds: seconds, metres: metres) <= 0 {
      advance(afterHalfway: reachedHalfway)
    } else if reachedHalfway {
      announceHalfway()
    } else if seconds - lastInstructionSeconds >= 6,
      let step, let cue = progress.paceCue(step, seconds: seconds, metres: metres) {
      paceFeedback = cue.rawValue
      say(cue.rawValue)
    }
  }

  private func reset() {
    clock?.cancel()
    clock = nil
    session = nil
    builder = nil
    plan = nil
    paceFeedback = nil
    halfway = nil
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
        paused = true
        cancelCue()
      case .running:
        paused = false
      case .ended:
        guard collecting, let builder else { reset(); return }
        saving = true
        clock?.cancel()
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
      Text("Run steps complete").font(.headline)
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

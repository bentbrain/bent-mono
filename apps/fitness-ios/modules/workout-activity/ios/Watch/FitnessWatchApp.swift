import HealthKit
import SwiftUI
import WatchKit

private let watchAccent = Color(red: 0.784, green: 0.961, blue: 0.231)
private let watchPrimaryInk = Color(red: 0.078, green: 0.086, blue: 0.071)

@main
struct FitnessWatchApp: App {
  @WKApplicationDelegateAdaptor private var delegate: FitnessWatchDelegate

  var body: some Scene {
    WindowGroup {
      WorkoutView(phone: .shared, run: delegate.run, strength: delegate.strength)
    }
  }
}

@MainActor
final class FitnessWatchDelegate: NSObject, WKApplicationDelegate {
  let coordinator = WatchSessionCoordinator()
  let run: RunWorkout
  let strength: StrengthWorkout
  private let health = HKHealthStore()

  override init() {
    run = RunWorkout(coordinator: coordinator)
    strength = StrengthWorkout(coordinator: coordinator)
    super.init()
    strength.bind(to: .shared)
  }

  func handleActiveWorkoutRecovery() {
    guard coordinator.begin(.recovering) else { return }
    Task {
      guard let workout = try? await health.recoverActiveWorkoutSession() else {
        coordinator.end(.recovering)
        return
      }
      if workout.workoutConfiguration.activityType == .running {
        guard coordinator.handoffRecovery(to: .run) else {
          coordinator.end(.recovering)
          return
        }
        await run.recover(workout)
      } else if workout.workoutConfiguration.activityType == .traditionalStrengthTraining {
        guard coordinator.handoffRecovery(to: .strength) else {
          coordinator.end(.recovering)
          return
        }
        await strength.recover(workout)
      } else {
        coordinator.end(.recovering)
      }
    }
  }

  func handle(_ workoutConfiguration: HKWorkoutConfiguration) {
    if workoutConfiguration.activityType == .running {
      Task {
        guard let plan = await WatchConnection.shared.takeRunStart() else {
          run.startFailed()
          return
        }
        await run.start(plan)
      }
    } else if workoutConfiguration.activityType == .traditionalStrengthTraining {
      Task {
        await strength.startFromPhoneLaunch()
      }
    }
  }
}

private struct WorkoutView: View {
  @ObservedObject var phone: WatchConnection
  @ObservedObject var run: RunWorkout
  @ObservedObject var strength: StrengthWorkout
  @Environment(\.scenePhase) private var scenePhase

  private var phoneMessage: String? { run.plan == nil ? phone.message : nil }

  private var runMessage: String? {
    guard run.plan == nil, phone.snapshot?.workout == nil, phoneMessage == nil else { return nil }
    return run.message
  }

  private var strengthMessage: String? {
    guard run.plan == nil, phoneMessage == nil, runMessage == nil else { return nil }
    return strength.message
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: run.plan == nil ? 10 : 5) {
        if let message = phoneMessage {
          Text(message).font(.footnote)
        } else if let message = runMessage {
          VStack(alignment: .leading, spacing: 3) {
            Text(message).font(.footnote)
            Button { run.dismissMessage() } label: {
              Text("Dismiss")
                .font(.footnote)
                .foregroundStyle(.tint)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
          }
        } else if let message = strengthMessage {
          VStack(alignment: .leading, spacing: 3) {
            Text(message).font(.footnote)
            Button { strength.dismissMessage() } label: {
              Text("Dismiss")
                .font(.footnote)
                .foregroundStyle(.tint)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
          }
        }
        if let plan = run.plan {
          RunWorkoutView(run: run, plan: plan)
        } else if run.starting {
          ProgressView("Starting run…")
        } else if let snapshot = phone.snapshot, let workout = snapshot.workout {
          activeWorkout(workout, snapshot: snapshot)
        } else {
          if strength.recording || strength.saving || strength.awaitingConfirmation {
            VStack(alignment: .leading, spacing: 6) {
              healthStatusBar
              if strength.recording {
                healthControlButton
              }
            }
          }
          if let snapshot = phone.snapshot {
            today(snapshot)
          } else {
            Text("Open Fitness on iPhone").font(.headline)
          }
        }
        if runMessage == nil, phoneMessage == nil, !phone.reachable, phone.snapshot?.scope != nil {
          Text("iPhone out of reach").font(.footnote).foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.bottom, 8)
    }
    .id(run.plan != nil)
    .tint(watchAccent)
    .onChange(of: scenePhase, initial: true) { previous, phase in
      if previous != phase, phase == .active {
        phone.invalidateFreshness()
        phone.refresh()
      }
      run.setWatchForeground(phase == .active)
      strength.setWatchForeground(phase == .active)
    }
    .onChange(of: runMessage) { _, message in
      if let message { AccessibilityNotification.Announcement(message).post() }
    }
  }

  @ViewBuilder
  private func today(_ snapshot: WorkoutSnapshot) -> some View {
    HStack(spacing: 6) {
      VStack(alignment: .leading, spacing: 3) {
        Text(snapshot.title).font(.headline).accessibilityAddTraits(.isHeader)
        if let status = snapshot.status {
          Text(status).font(.footnote).foregroundStyle(.secondary)
        }
      }
      Spacer(minLength: 0)
      WatchKet(expression: snapshot.ket ?? "default")
    }
    if let plan = snapshot.plan {
      ForEach(plan.exercises.indices, id: \.self) { index in
        Text(plan.exercises[index]).font(.footnote).foregroundStyle(.secondary)
      }
      action("Start workout", .start(plan), from: snapshot)
    }
    if let plan = snapshot.running, plan.isCurrent {
      Button {
        strength.dismissMessage()
        Task { await run.start(plan) }
      } label: {
        Text(run.waitingToStart ? "Waiting for previous workout…" : "Start \(plan.label ?? plan.run.name)")
          .foregroundStyle(watchPrimaryInk)
      }
      .buttonStyle(.borderedProminent)
      .disabled(run.waitingToStart)
    }
    if let food = snapshot.food {
      FoodToday(food: food)
        .id(food.end)
    }
  }

  private func activeWorkout(_ workout: WorkoutSnapshot.Workout, snapshot: WorkoutSnapshot) -> some View {
    TimelineView(.periodic(from: .now, by: 1)) { context in
      let now = context.date.timeIntervalSince1970 * 1000
      let resting = (workout.restUntil ?? 0) > now
      VStack(alignment: .leading, spacing: 8) {
        healthStatusBar
        if let hold = workout.hold {
          Text(hold.exercise).font(.headline)
          if let phase = hold.phases.first(where: { $0.endsAt > now }) {
            countdown(phase.title, until: phase.endsAt, now: now)
          } else {
            Text("Hold done").font(.headline)
            Text("Open the workout on iPhone to record it.").font(.footnote)
          }
        } else if let end = workout.restUntil, resting {
          countdown("Rest", until: end, now: now)
          if let next = workout.next {
            Text("Next: \(next.name)").font(.headline)
            Text("Set \(next.setIndex + 1) of \(next.count)").font(.footnote)
          }
          action("Skip rest", .workout("skipRest", workout), from: snapshot)
        } else if let next = workout.next {
          if let end = workout.restUntil, now - end < 600_000 {
            Text("Rest done").font(.footnote).foregroundStyle(.secondary)
          }
          SetEditor(workout: workout, target: next, enabled: phone.reachable && !phone.sending) {
            phone.send($0, from: snapshot)
          }
          .id(snapshot.identity)
        } else {
          Text("\(workout.completed)/\(workout.total) sets done").font(.footnote)
          action("Finish workout", .workout("finish", workout), from: snapshot)
        }
        healthControlButton
      }
      .onChange(of: resting) { wasResting, isResting in
        if wasResting, !isResting, scenePhase == .active,
          let end = workout.restUntil, now - end < 2000 {
          WKInterfaceDevice.current().play(.notification)
        }
      }
    }
  }

  @ViewBuilder
  private var healthStatusBar: some View {
    if strength.recording {
      HStack(spacing: 4) {
        Image(systemName: "heart.fill")
          .foregroundStyle(.red)
        if let bpm = strength.heartRate {
          Text("\(bpm) bpm").monospacedDigit()
        } else {
          Text("Apple Health")
        }
        if let kcal = strength.activeCalories, kcal > 0 {
          Text("· \(kcal) kcal").monospacedDigit().foregroundStyle(.secondary)
        }
      }
      .font(.caption2)
      .accessibilityElement(children: .combine)
    } else if strength.awaitingConfirmation {
      VStack(alignment: .leading, spacing: 6) {
        // Only a confirmed snapshot without a scope says the iPhone is signed out.
        Text(phone.snapshotFreshness == .confirmed && phone.snapshot != nil && phone.snapshot?.scope == nil
          ? "Sign in on iPhone to confirm this workout, or choose now."
          : "Waiting for iPhone to confirm workout…")
          .font(.caption2)
          .foregroundStyle(.secondary)
        Button("Save to Apple Health") { strength.resolvePendingNow(save: true) }
          .buttonStyle(.bordered)
          .frame(maxWidth: .infinity)
        Button("Discard recording", role: .destructive) { strength.resolvePendingNow(save: false) }
          .buttonStyle(.bordered)
          .frame(maxWidth: .infinity)
      }
    } else if strength.saving {
      Text("Saving to Apple Health…").font(.caption2).foregroundStyle(.secondary)
    }
  }

  @ViewBuilder
  private var healthControlButton: some View {
    if strength.recording {
      Button("Stop Health recording") { strength.stopManually() }
        .buttonStyle(.plain)
        .font(.caption2)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, minHeight: 44)
    } else if !strength.starting && !strength.saving && !strength.awaitingConfirmation {
      Button("Record to Apple Health") { strength.startManually() }
        .buttonStyle(.plain)
        .font(.caption2)
        .foregroundStyle(.tint)
        .frame(maxWidth: .infinity, minHeight: 44)
    }
  }

  private func countdown(_ title: String, until: Double, now: Double) -> some View {
    let seconds = max(0, Int(ceil((until - now) / 1000)))
    return VStack(alignment: .leading, spacing: 2) {
      Text(title).font(.footnote)
      Text(Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)))
        .font(.system(.largeTitle, design: .rounded, weight: .semibold))
        .monospacedDigit()
    }
    .accessibilityElement(children: .combine)
  }

  private func action(_ title: String, _ command: WorkoutCommand, from snapshot: WorkoutSnapshot) -> some View {
    Button {
      run.dismissMessage()
      strength.dismissMessage()
      phone.send(command, from: snapshot)
    } label: {
      Text(title).foregroundStyle(watchPrimaryInk)
    }
      .buttonStyle(.borderedProminent)
      .frame(maxWidth: .infinity)
      .disabled(!phone.reachable || phone.sending)
  }
}

private struct RunWorkoutView: View {
  @ObservedObject var run: RunWorkout
  let plan: RunPlan
  @State private var confirmFinish = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(plan.run.name).font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
      stepStatus
      recordingStatus
    }
    if run.saving {
      ProgressView("Saving run…")
    } else {
      Button(run.paused ? "Resume run" : "Pause run") { run.pauseOrResume() }
        .accessibilityHint("Pauses or resumes the workout, steps and GPS recording.")
      if !run.paused, let guidance = run.routeStatus?.guidance {
        Text(guidance).font(.footnote).accessibilityHidden(true)
      }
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
      HStack(spacing: 4) {
        Text(step.name).lineLimit(1)
        Spacer(minLength: 0)
        Text("\(run.progress.index + 1)/\(plan.run.steps.count)")
          .foregroundStyle(.secondary)
          .fixedSize()
          .accessibilityLabel("Step \(run.progress.index + 1) of \(plan.run.steps.count)")
      }
      .font(.footnote)
      let remaining = Int(ceil(run.progress.remaining(step, seconds: run.seconds, metres: run.metres)))
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          remainingAmount(remaining, metric: step.metric)
          pace
        }
        VStack(alignment: .leading, spacing: 2) {
          remainingAmount(remaining, metric: step.metric)
          pace
        }
      }
    } else {
      if !plan.run.steps.isEmpty { Text("Run steps complete").font(.headline) }
      Text("\((run.metres / 1000).formatted(.number.precision(.fractionLength(2)))) km")
        .font(.footnote)
        .monospacedDigit()
    }
  }

  @ViewBuilder
  private func remainingAmount(_ remaining: Int, metric: RunPlan.Step.Metric) -> some View {
    if metric == .time {
      Text(Duration.seconds(remaining).formatted(.time(pattern: .minuteSecond)))
        .font(.system(.title2, design: .rounded, weight: .semibold))
        .monospacedDigit()
        .accessibilityLabel("\(spokenDuration(remaining)) remaining")
    } else {
      Text("\(remaining) m left").font(.title3).monospacedDigit()
        .accessibilityLabel(remaining == 1 ? "1 metre remaining" : "\(remaining) metres remaining")
    }
  }

  @ViewBuilder
  private var pace: some View {
    if let pace = run.progress.averagePace(seconds: run.seconds, metres: run.metres) {
      Text("\(Duration.seconds(Int(pace)).formatted(.time(pattern: .minuteSecond))) /km")
        .font(.footnote)
        .monospacedDigit()
        .accessibilityLabel("\(spokenDuration(Int(pace))) per kilometre")
    }
  }

  @ViewBuilder
  private var recordingStatus: some View {
    if run.paused {
      Text("Run paused").font(.caption2)
    } else {
      if let status = run.routeStatus {
        Text(status.rawValue).font(.caption2)
          .foregroundStyle(status.guidance == nil ? Color.secondary : Color.orange)
          .accessibilityHint(status.guidance ?? "")
      }
      if run.step?.metric == .distance, run.seconds >= 15, run.metres == 0 {
        Text("Waiting for distance…").font(.caption2)
      } else if let feedback = run.paceFeedback {
        Text(feedback).font(.caption2)
      }
    }
  }

  private func spokenDuration(_ seconds: Int) -> String {
    Duration.seconds(seconds).formatted(.units(allowed: [.minutes, .seconds], width: .wide))
  }
}

private struct WatchKet: View {
  let expression: String
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @State private var startedAt = Date.now

  // The animation is rendered from the shared mesh by render-watch.mjs.
  private let columns = 8
  private let rows = 4
  private let framesPerSecond = 16.0

  var body: some View {
    Group {
      if scenePhase == .active, !reduceMotion {
        TimelineView(.animation(minimumInterval: 1 / framesPerSecond)) { context in
          if context.cadence == .live {
            animated(at: context.date)
          } else {
            still
          }
        }
      } else {
        still
      }
    }
    .frame(width: 52, height: 52)
    .accessibilityHidden(true)
  }

  private var still: some View {
    Image("ket-\(expression)").resizable().scaledToFit()
  }

  private func animated(at date: Date) -> some View {
    let lastFrame = columns * rows - 1
    let elapsed = max(0, date.timeIntervalSince(startedAt))
    let step = Int(elapsed * framesPerSecond) % (2 * lastFrame)
    let frame = min(step, 2 * lastFrame - step)
    return Canvas { context, size in
      let strip = context.resolve(Image("ket-\(expression)-watch"))
      let rect = CGRect(
        x: -CGFloat(frame % columns) * size.width,
        y: -CGFloat(frame / columns) * size.height,
        width: CGFloat(columns) * size.width,
        height: CGFloat(rows) * size.height
      )
      context.draw(strip, in: rect)
    }
    .clipped()
  }
}

private struct FoodToday: View {
  let food: WorkoutSnapshot.Food
  @Environment(\.scenePhase) private var scenePhase
  @State private var now = Date.now

  var body: some View {
    let end = Date(timeIntervalSince1970: food.end / 1000)
    Group {
      if now < end {
        VStack(alignment: .leading, spacing: 8) {
          Divider()
          Text("Food today").font(.headline).accessibilityAddTraits(.isHeader)
          ForEach([food.calories, food.protein] + food.nutrients, id: \.label) { amount in
            foodRow(amount)
          }
        }
      }
    }
    .task(id: scenePhase) {
      now = .now
      let remaining = end.timeIntervalSince(now)
      guard remaining > 0 else { return }
      do {
        try await Task.sleep(for: .seconds(remaining))
        now = .now
      } catch {
        // The view schedules a new check after a scene change.
      }
    }
  }

  private func foodRow(_ amount: WorkoutSnapshot.FoodAmount) -> some View {
    let format = FloatingPointFormatStyle<Double>.number.precision(.fractionLength(0...1))
    let value = amount.value.formatted(format)
    let total = amount.target.map { "\(value) / \($0.formatted(format))" } ?? value
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 6) {
        Text(amount.label)
        Spacer(minLength: 0)
        Text("\(total) \(amount.unit)").monospacedDigit()
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(amount.label)
        Text("\(total) \(amount.unit)").monospacedDigit()
      }
    }
    .font(.footnote)
    .accessibilityElement(children: .combine)
  }
}

private struct SetEditor: View {
  let workout: WorkoutSnapshot.Workout
  let target: WorkoutSnapshot.SetTarget
  let enabled: Bool
  let send: (WorkoutCommand) -> Void
  @State private var weight: Double
  @State private var value: Double
  @State private var right: Double
  @State private var confirmSkip = false

  init(
    workout: WorkoutSnapshot.Workout,
    target: WorkoutSnapshot.SetTarget,
    enabled: Bool,
    send: @escaping (WorkoutCommand) -> Void
  ) {
    self.workout = workout
    self.target = target
    self.enabled = enabled
    self.send = send
    _weight = State(initialValue: target.weight?.value ?? 0)
    _value = State(initialValue: target.value)
    _right = State(initialValue: target.right ?? 0)
  }

  var body: some View {
    let measure = target.timed ? "Seconds" : "Reps"
    VStack(alignment: .leading, spacing: 10) {
      Text(target.name).font(.title3.bold()).accessibilityAddTraits(.isHeader)
      Text("Set \(target.setIndex + 1) of \(target.count)").font(.footnote).foregroundStyle(.secondary)
      if let load = target.weight {
        Adjustment(label: load.label, value: $weight, increment: load.step, minimum: 0, maximum: load.maximum)
      }
      if !target.side {
        Adjustment(label: measure, value: $value, increment: 1, minimum: 0, maximum: 600)
      } else {
        Adjustment(label: "Left \(measure.lowercased())", value: $value, increment: 1, minimum: 0, maximum: 600)
        Adjustment(label: "Right \(measure.lowercased())", value: $right, increment: 1, minimum: 0, maximum: 600)
      }
      Button {
        var command = WorkoutCommand.set("done", workout, target)
        command.units = workout.units
        command.weight = target.weight == nil ? nil : weight
        command.value = value
        command.right = !target.side ? nil : right
        send(command)
      } label: {
        Text("Done").foregroundStyle(watchPrimaryInk)
      }
      .buttonStyle(.borderedProminent)
      .frame(maxWidth: .infinity)
      .disabled(!enabled || value <= 0 || (target.side && right <= 0))

      Button("Skip set") { confirmSkip = true }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, minHeight: 44)
        .disabled(!enabled)
        .confirmationDialog("Skip this set?", isPresented: $confirmSkip) {
          Button("Skip set", role: .destructive) { send(.set("skip", workout, target)) }
        }
    }
  }
}

private struct Adjustment: View {
  let label: String
  @Binding var value: Double
  let increment: Double
  let minimum: Double
  let maximum: Double

  var body: some View {
    HStack(spacing: 4) {
      adjustment("minus", accessibility: "Decrease \(label)", delta: -increment)
        .disabled(value <= minimum)
      VStack(spacing: 2) {
        Text(value, format: .number.precision(.fractionLength(0...2)))
          .monospacedDigit()
          .font(.body.weight(.semibold))
          .minimumScaleFactor(0.65)
          .lineLimit(1)
        Text(label)
          .font(.caption2)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .minimumScaleFactor(0.8)
      }
      .frame(maxWidth: .infinity)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(label)
      .accessibilityValue(value.formatted())
      adjustment("plus", accessibility: "Increase \(label)", delta: increment)
        .disabled(value >= maximum)
    }
  }

  private func adjustment(_ symbol: String, accessibility: String, delta: Double) -> some View {
    Button {
      value = min(maximum, max(minimum, value + delta))
    } label: {
      Image(systemName: symbol)
        .font(.title3.weight(.semibold))
        .frame(width: 48, height: 48)
        .background(.secondary.opacity(0.24), in: RoundedRectangle(cornerRadius: 15))
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(accessibility)
  }
}

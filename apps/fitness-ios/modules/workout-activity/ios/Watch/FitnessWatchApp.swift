import HealthKit
import SwiftUI
import WatchKit

@main
struct FitnessWatchApp: App {
  @WKApplicationDelegateAdaptor private var delegate: FitnessWatchDelegate

  var body: some Scene {
    WindowGroup {
      WorkoutView(phone: .shared, run: delegate.run)
    }
  }
}

@MainActor
final class FitnessWatchDelegate: NSObject, WKApplicationDelegate {
  let run = RunWorkout()

  func handleActiveWorkoutRecovery() {
    Task { await run.recover() }
  }

  func handle(_ workoutConfiguration: HKWorkoutConfiguration) {
    guard workoutConfiguration.activityType == .running else { return }
    Task {
      guard let plan = await WatchConnection.shared.takeRunStart() else {
        run.startFailed()
        return
      }
      await run.start(plan)
    }
  }
}

private struct WorkoutView: View {
  @ObservedObject var phone: WatchConnection
  @ObservedObject var run: RunWorkout
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        if let message = phone.message, run.plan == nil {
          Text(message).font(.footnote)
        } else if let message = run.message, run.plan == nil, phone.snapshot?.workout == nil {
          VStack(alignment: .leading, spacing: 3) {
            Text(message).font(.footnote)
            Button("Dismiss") { run.dismissMessage() }
              .buttonStyle(.plain)
              .font(.footnote)
              .foregroundStyle(.tint)
          }
        }
        if let plan = run.plan {
          RunWorkoutView(run: run, plan: plan)
        } else if run.starting {
          ProgressView("Starting run…")
        } else if let snapshot = phone.snapshot {
          if let workout = snapshot.workout {
            activeWorkout(workout, snapshot: snapshot)
          } else {
            today(snapshot)
          }
        } else {
          Text("Open Fitness on iPhone").font(.headline)
        }
        if run.message == nil, phone.message == nil, !phone.reachable, phone.snapshot?.scope != nil {
          Text("iPhone out of reach").font(.footnote).foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .padding(.bottom, 8)
    }
    .id(run.plan != nil)
    .tint(Color(red: 0.16, green: 0.44, blue: 1))
    .onChange(of: scenePhase, initial: true) { previous, phase in
      run.setWatchForeground(phase == .active)
      if previous != phase, phase == .active { phone.refresh() }
    }
    .onChange(of: run.message) { _, message in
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
      Button("Start run") { Task { await run.start(plan) } }
        .buttonStyle(.borderedProminent)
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
      }
      .onChange(of: resting) { wasResting, isResting in
        if wasResting, !isResting, scenePhase == .active,
          let end = workout.restUntil, now - end < 2000 {
          WKInterfaceDevice.current().play(.notification)
        }
      }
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
    Button(title) {
      run.dismissMessage()
      phone.send(command, from: snapshot)
    }
      .buttonStyle(.borderedProminent)
      .frame(maxWidth: .infinity)
      .disabled(!phone.reachable || phone.sending)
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
      Button("Done") {
        var command = WorkoutCommand.set("done", workout, target)
        command.units = workout.units
        command.weight = target.weight == nil ? nil : weight
        command.value = value
        command.right = !target.side ? nil : right
        send(command)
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

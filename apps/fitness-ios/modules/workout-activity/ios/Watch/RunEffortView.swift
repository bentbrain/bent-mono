import HealthKit
import SwiftUI
import WatchKit

/// Asks how hard the run felt: three large bands first, then the score within the band.
/// The score saves to Apple Health with the workout, where Apple Fitness shows it.
struct RunEffortView: View {
  @ObservedObject var run: RunWorkout
  let workout: HKWorkout
  @State private var saving = false

  var body: some View {
    if saving {
      ProgressView("Saving effort…")
    } else {
      NavigationStack {
        GeometryReader { geometry in
          bands(height: geometry.size.height, scale: runScale(geometry.size))
        }
        .navigationDestination(for: RunEffort.Band.self) { band in
          GeometryReader { geometry in
            levels(band, height: geometry.size.height, scale: runScale(geometry.size))
          }
          .navigationTitle(band.rawValue)
        }
      }
    }
  }

  private func bands(height: CGFloat, scale: CGFloat) -> some View {
    let spacing = 6 * scale
    let heading = 22 * scale
    let skip = 32 * scale
    let buttonHeight = buttonHeight(height - heading - skip - spacing * 4, count: 3)
    return VStack(spacing: spacing) {
      Text("How hard was that run?")
        .font(.system(size: 16 * scale, weight: .semibold, design: .rounded))
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity, minHeight: heading, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
      ForEach(RunEffort.Band.allCases) { item in
        NavigationLink(value: item) {
          EffortLabel(title: item.rawValue, detail: item.range, color: item.color, height: buttonHeight, scale: scale)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.rawValue)
        .accessibilityValue("Effort \(item.range.replacingOccurrences(of: "–", with: " to "))")
      }
      Button("Skip") { run.endEffortPrompt() }
        .buttonStyle(.plain)
        .font(.system(size: 15 * scale, weight: .semibold, design: .rounded))
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, minHeight: skip)
        .contentShape(Rectangle())
        .accessibilityHint("Saves the run without an effort score.")
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
  }

  private func levels(_ band: RunEffort.Band, height: CGFloat, scale: CGFloat) -> some View {
    let spacing = 6 * scale
    let options = band.levels
    let buttonHeight = buttonHeight(height - spacing * CGFloat(options.count - 1), count: options.count)
    return VStack(spacing: spacing) {
      ForEach(options) { level in
        Button { save(level) } label: {
          EffortLabel(
            title: level.label, detail: "\(level.score)", color: band.color, height: buttonHeight, scale: scale)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(level.label)
        .accessibilityValue("Effort \(level.score) of 10")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
  }

  private func buttonHeight(_ available: CGFloat, count: Int) -> CGFloat {
    min(58, max(36, available / CGFloat(max(1, count))))
  }

  private func save(_ level: RunEffort.Level) {
    saving = true
    Task {
      do {
        try await RunEffortStore.save(level.score, for: workout)
        WKInterfaceDevice.current().play(.success)
      } catch {
        WKInterfaceDevice.current().play(.failure)
        // The run's own save result stays with the effort error.
        run.report([run.message, "Apple Health could not save your effort."].compactMap { $0 }.joined(separator: " "))
      }
      run.endEffortPrompt()
    }
  }
}

extension RunWorkout {
  /// Asks for the effort of a run just saved. HealthKit can save a workout without
  /// returning it while the Watch is locked, so the prompt is kept until the workout
  /// can be found, rated or skipped.
  func askForEffort(_ workout: HKWorkout?, start: Date, end: Date) {
    PendingEffort(start: start, end: end).save()
    if let workout {
      finishedRun = workout
    } else {
      Task { await resolvePendingEffort() }
    }
  }

  /// Finds the workout of a run still waiting for its effort score.
  func resolvePendingEffort() async {
    guard #available(watchOS 11.0, *), finishedRun == nil, plan == nil, let pending = PendingEffort.load() else { return }
    guard pending.isCurrent() else {
      PendingEffort.clear()
      return
    }
    let dates = HKQuery.predicateForSamples(
      withStart: pending.start.addingTimeInterval(-5), end: pending.end.addingTimeInterval(5))
    let query = HKSampleQueryDescriptor(predicates: [.workout(dates)], sortDescriptors: [])
    guard let workouts = try? await query.result(for: RunEffortStore.health) else { return }
    let source = HKSource.default().bundleIdentifier
    let match = workouts.first { workout in
      workout.workoutActivityType == .running && workout.sourceRevision.source.bundleIdentifier == source
        && abs(workout.startDate.timeIntervalSince(pending.start)) < 5
    }
    // The runner may have rated, skipped or started another run while the query ran.
    guard finishedRun == nil, plan == nil, PendingEffort.load() == pending, pending.isCurrent() else { return }
    if let match { finishedRun = match }
  }

  func endEffortPrompt() {
    PendingEffort.clear()
    finishedRun = nil
  }
}

private enum RunEffortStore {
  static let health = HKHealthStore()

  static func save(_ score: Int, for workout: HKWorkout) async throws {
    guard #available(watchOS 11.0, *) else { return }
    let sample = HKQuantitySample(
      type: HKQuantityType(.workoutEffortScore),
      quantity: HKQuantity(unit: .appleEffortScore(), doubleValue: Double(score)),
      start: workout.startDate,
      end: workout.endDate
    )
    do {
      _ = try await health.relateWorkoutEffortSample(sample, with: workout, activity: nil)
    } catch {
      // Relating can need the sample saved first.
      try await health.save(sample)
      _ = try await health.relateWorkoutEffortSample(sample, with: workout, activity: nil)
    }
  }
}

private extension RunEffort.Band {
  var color: Color {
    switch self {
    case .easy: FitnessPalette.doneDark
    case .moderate: FitnessPalette.pendingDark
    case .hard: FitnessPalette.runFastDark
    }
  }
}

private struct EffortLabel: View {
  let title: String
  let detail: String
  let color: Color
  let height: CGFloat
  let scale: CGFloat

  var body: some View {
    HStack(alignment: .firstTextBaseline) {
      Text(title)
        .font(.system(size: 19 * scale, weight: .bold, design: .rounded))
        .lineLimit(1)
        .minimumScaleFactor(0.6)
      Spacer(minLength: 4)
      Text(detail)
        .font(.system(size: 15 * scale, weight: .semibold, design: .rounded))
        .monospacedDigit()
        .opacity(0.7)
    }
    .foregroundStyle(watchPrimaryInk)
    .padding(.horizontal, 14 * scale)
    .frame(maxWidth: .infinity, minHeight: height, maxHeight: height)
    .background(color, in: Capsule())
    .contentShape(Capsule())
    .accessibilityElement(children: .ignore)
  }
}

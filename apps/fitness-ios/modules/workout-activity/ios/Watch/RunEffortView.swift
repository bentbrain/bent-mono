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
      Button("Skip") { run.finishedRun = nil }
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
        run.report("Apple Health could not save your effort.")
      }
      run.finishedRun = nil
    }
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
    case .easy: Color(red: 0.2, green: 0.84, blue: 0.47)
    case .moderate: Color(red: 1, green: 0.76, blue: 0.04)
    case .hard: Color(red: 1, green: 0.27, blue: 0.23)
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

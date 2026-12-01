import Foundation

struct RunPlan: Codable {
  let scope: String
  let voiceScope: String?
  let day: String
  let expiresAt: Double
  let distanceGoalMetres: Int?
  let run: Workout

  struct Workout: Codable {
    let name: String
    let steps: [Step]
  }

  struct Step: Codable {
    enum Metric: String, Codable {
      case time, distance
    }

    struct Pace: Codable {
      let fast: Int
      let slow: Int
    }

    let name: String
    let metric: Metric
    let target: Int
    let pace: Pace?

    private static func spokenAmount(_ amount: Int, _ unit: String) -> String {
      "\(amount) \(unit)\(amount == 1 ? "" : "s")"
    }

    var targetDescription: String {
      switch metric {
      case .time where target.isMultiple(of: 60):
        return Self.spokenAmount(target / 60, "minute")
      case .time:
        return Self.spokenAmount(target, "second")
      case .distance:
        return Self.spokenAmount(target, "metre")
      }
    }

    var instruction: String {
      guard let pace else { return "\(name). \(targetDescription)." }
      func spokenPace(_ seconds: Int) -> String {
        let remainder = seconds % 60
        let minutes = seconds / 60
        let base = Self.spokenAmount(minutes, "minute")
        return remainder == 0 ? base : "\(base) \(Self.spokenAmount(remainder, "second"))"
      }
      return "\(name). \(targetDescription). Aim for \(spokenPace(pace.fast)) to \(spokenPace(pace.slow)) per kilometre."
    }
  }

  var isCurrent: Bool {
    expiresAt > Date().timeIntervalSince1970 * 1000 && !run.steps.isEmpty
  }
}

/// The workout builder supplies pause-adjusted seconds and cumulative distance.
struct RunProgress: Codable {
  enum Cue: String, Codable {
    case faster = "Speed up a little."
    case slower = "Ease off a little."
    case onPace = "You're on pace."
  }

  private(set) var index = 0
  private var startSeconds = 0.0
  private var startMetres = 0.0
  private var paceSeconds = 0.0
  private var paceMetres = 0.0
  private var lastCue: Cue?

  mutating func advance(seconds: Double, metres: Double) {
    index += 1
    startSeconds = seconds
    startMetres = metres
    paceSeconds = seconds
    paceMetres = metres
    lastCue = nil
  }

  func remaining(_ step: RunPlan.Step, seconds: Double, metres: Double) -> Double {
    let progress = step.metric == .time ? seconds - startSeconds : metres - startMetres
    return max(0, Double(step.target) - max(0, progress))
  }

  func averagePace(seconds: Double, metres: Double) -> Double? {
    let time = seconds - startSeconds
    let distance = metres - startMetres
    guard time >= 5, distance >= 10 else { return nil }
    return time * 1000 / distance
  }

  mutating func paceCue(_ step: RunPlan.Step, seconds: Double, metres: Double) -> Cue? {
    guard let pace = step.pace, seconds - paceSeconds >= 20 else { return nil }
    let distance = metres - paceMetres
    // Wait for a meaningful distance sample before judging pace.
    guard distance >= 15 else { return nil }
    let measured = (seconds - paceSeconds) * 1000 / distance
    paceSeconds = seconds
    paceMetres = metres
    let cue: Cue
    if measured < Double(pace.fast) - 5 {
      cue = .slower
    } else if measured > Double(pace.slow) + 5 {
      cue = .faster
    } else {
      cue = .onPace
    }
    guard cue != lastCue else { return nil }
    lastCue = cue
    return cue
  }
}

struct RunDistanceSample: Codable {
  let id: UUID
  let start: Date
  let end: Date
  let metres: Double
}

/// Splits the remaining run distance between the outbound route and its return.
struct HalfwayTracking: Codable {
  struct WorkoutPause: Codable, Hashable {
    let date: Date
    let paused: Bool
  }

  struct WorkoutReading {
    let date: Date
    let elapsed: TimeInterval
    let metres: Double
  }

  enum Turnaround: Equatable {
    case ahead, awaitingDistance, reached
  }

  private enum Leg {
    case main, detour, workoutPaused
  }

  private struct LegInterval {
    let leg: Leg
    let start: Date
    let end: Date
  }

  let goalMetres: Double
  let start: Date
  private(set) var paused = false
  private(set) var announced = false
  private var detourBoundaries: [Date] = []
  private var workoutPauses: Set<WorkoutPause> = []
  private var samples: [UUID: RunDistanceSample] = [:]

  init(goalMetres: Int, start: Date) {
    self.goalMetres = Double(goalMetres)
    self.start = start
  }

  mutating func togglePause(at date: Date) {
    paused.toggle()
    detourBoundaries.append(date)
  }

  @discardableResult
  mutating func recordWorkoutPauses(_ pauses: [WorkoutPause]) -> Bool {
    let previousCount = workoutPauses.count
    workoutPauses.formUnion(pauses)
    return workoutPauses.count != previousCount
  }

  mutating func observe(_ added: [RunDistanceSample], deleted: [UUID]) {
    for id in deleted {
      samples.removeValue(forKey: id)
    }
    for sample in added where sample.metres.isFinite && sample.metres > 0 {
      samples[sample.id] = sample
    }
  }

  func turnaround(at reading: WorkoutReading) -> Turnaround {
    guard !paused, !announced, reading.metres >= goalMetres / 2 else { return .ahead }
    let legs = legs(through: reading.date)
    guard legs.last?.leg == .main else { return .ahead }
    var elapsed = 0.0
    var mainMetres = 0.0
    var detourMetres = 0.0
    for leg in legs where leg.leg != .workoutPaused {
      elapsed += leg.end.timeIntervalSince(leg.start)
      let metres = samples.values.reduce(0) { $0 + distance($1, on: leg) }
      if leg.leg == .detour {
        detourMetres += metres
      } else {
        mainMetres += metres
      }
    }
    guard abs(elapsed - reading.elapsed) < 1 else { return .ahead }
    // Reconcile distance up to the same reading so newer main-route samples
    // cannot make up for a missing detour sample.
    guard detourBoundaries.isEmpty || mainMetres + detourMetres + 1 >= reading.metres else {
      return .awaitingDistance
    }
    let turnaround = max(0, (goalMetres - detourMetres) / 2)
    if mainMetres >= turnaround && reading.metres + 1 >= detourMetres + turnaround { return .reached }
    return .ahead
  }

  mutating func markAnnounced() {
    announced = true
    samples.removeAll()
  }

  private func legs(through end: Date) -> [LegInterval] {
    let pausesByDate = Dictionary(grouping: workoutPauses, by: \.date)
    let detoursByDate = Dictionary(grouping: detourBoundaries, by: { $0 })
    let boundaries = Set(detoursByDate.keys).union(pausesByDate.keys).sorted()
    var intervals: [LegInterval] = []
    var cursor = start
    var detour = false
    var workoutPaused = false

    for boundary in boundaries where boundary >= start && boundary <= end {
      let leg: Leg = workoutPaused ? .workoutPaused : detour ? .detour : .main
      intervals.append(LegInterval(leg: leg, start: cursor, end: boundary))
      if let changes = pausesByDate[boundary] {
        workoutPaused = changes.contains { $0.paused }
      }
      if let changes = detoursByDate[boundary], changes.count % 2 == 1 {
        detour.toggle()
      }
      cursor = boundary
    }
    let leg: Leg = workoutPaused ? .workoutPaused : detour ? .detour : .main
    intervals.append(LegInterval(leg: leg, start: cursor, end: end))
    return intervals
  }

  private func distance(_ sample: RunDistanceSample, on leg: LegInterval) -> Double {
    let duration = sample.end.timeIntervalSince(sample.start)
    if duration <= 0 {
      return sample.end >= leg.start && sample.end < leg.end ? sample.metres : 0
    }
    // HealthKit may aggregate across a boundary. Allocate the sample based on
    // how much of its recorded time belongs to each leg.
    let overlap = max(0, min(sample.end, leg.end).timeIntervalSince(max(sample.start, leg.start)))
    return sample.metres * overlap / duration
  }
}

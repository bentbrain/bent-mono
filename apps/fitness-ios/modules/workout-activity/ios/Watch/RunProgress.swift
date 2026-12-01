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

/// Splits the remaining run distance between the outbound route and its return.
struct HalfwayTracking: Codable {
  struct LegChange: Codable {
    let number: Int
    let date: Date
  }

  struct LegDistance {
    let number: Int
    let metres: Double
  }

  let goalMetres: Double
  private(set) var announced = false
  private(set) var pendingLeg: LegChange?
  private var confirmedLeg: Int?

  var paused: Bool {
    !(pendingLeg?.number ?? confirmedLeg ?? 0).isMultiple(of: 2)
  }

  init(goalMetres: Int, start: Date) {
    self.goalMetres = Double(goalMetres)
    pendingLeg = LegChange(number: 0, date: start)
  }

  mutating func togglePause(at date: Date) {
    guard pendingLeg == nil, let confirmedLeg, !announced else { return }
    pendingLeg = LegChange(number: confirmedLeg + 1, date: date)
  }

  mutating func confirmLeg(_ number: Int) -> Bool {
    guard pendingLeg?.number == number else { return false }
    confirmedLeg = number
    pendingLeg = nil
    return true
  }

  func hasReachedTurnaround(workoutMetres: Double, legs: [LegDistance]) -> Bool {
    guard !paused, !announced, pendingLeg == nil, let confirmedLeg,
      workoutMetres >= goalMetres / 2 else { return false }
    let distances = Dictionary(grouping: legs, by: \.number)
    guard distances.count == confirmedLeg + 1 else { return false }
    var routeMetres = 0.0
    var detourMetres = 0.0
    for number in 0...confirmedLeg {
      guard let parts = distances[number] else { return false }
      let metres = parts.reduce(0) { $0 + $1.metres }
      if number.isMultiple(of: 2) {
        routeMetres += metres
      } else {
        detourMetres += metres
      }
    }
    // HealthKit publishes the activity and workout statistics separately. Wait
    // until all workout distance is attributed before committing the cue.
    guard abs(routeMetres + detourMetres - workoutMetres) <= 1 else { return false }
    // HealthKit estimates the split for samples that span an activity boundary.
    return routeMetres >= max(0, (goalMetres - detourMetres) / 2)
  }

  mutating func markAnnounced() {
    announced = true
  }
}

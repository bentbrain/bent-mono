import Foundation

struct RunPlan: Decodable {
  let scope: String
  let day: String
  let expiresAt: Double
  let distanceGoalMetres: Int?
  let run: Workout

  struct Workout: Decodable {
    let name: String
    let steps: [Step]
  }

  struct Step: Decodable {
    enum Metric: String, Decodable {
      case time, distance
    }

    struct Pace: Decodable {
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
struct RunProgress {
  enum Cue: String {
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

/// Counts distance toward the cue only. The workout builder still collects the full run.
struct HalfwayTracking {
  let halfwayMetres: Double
  private(set) var paused = false
  private(set) var announced = false
  private var previousMetres = 0.0
  private var countedMetres = 0.0

  init(goalMetres: Int) {
    halfwayMetres = Double(goalMetres) / 2
  }

  mutating func observe(_ metres: Double) -> Bool {
    let delta = max(0, metres - previousMetres)
    previousMetres = max(previousMetres, metres)
    guard !paused, !announced else { return false }
    countedMetres += delta
    guard countedMetres >= halfwayMetres else { return false }
    announced = true
    return true
  }

  mutating func togglePause() {
    paused.toggle()
  }
}

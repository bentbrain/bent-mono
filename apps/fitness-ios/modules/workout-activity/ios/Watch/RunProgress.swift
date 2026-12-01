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

struct RunDistanceSample {
  let id: UUID
  let start: Date
  let end: Date
  let metres: Double
}

/// Splits the remaining run distance between the outbound route and its return.
struct HalfwayTracking: Codable {
  private enum Leg: String, Codable {
    case main, detour, workoutPaused
  }

  private struct LegInterval: Codable {
    let leg: Leg
    let interval: DateInterval
  }

  private struct DistanceShare: Codable {
    var main = 0.0
    var detour = 0.0

    mutating func add(_ distance: Double, to leg: Leg) {
      switch leg {
      case .main: main += distance
      case .detour: detour += distance
      case .workoutPaused: break
      }
    }
  }

  let goalMetres: Double
  let start: Date
  private(set) var paused = false
  private(set) var announced = false
  private var workoutPaused = false
  private var leg = Leg.main
  private var legStartedAt: Date
  private var previousLegs: [LegInterval] = []
  private var samples: [UUID: DistanceShare] = [:]
  private var mainMetres = 0.0
  private var detourMetres = 0.0

  var turnaroundMetres: Double { max(0, (goalMetres - detourMetres) / 2) }

  init(goalMetres: Int, start: Date) {
    self.goalMetres = Double(goalMetres)
    self.start = start
    legStartedAt = start
  }

  mutating func togglePause(at date: Date) -> Bool {
    paused.toggle()
    updateLeg(at: date)
    return announceIfReady()
  }

  mutating func setWorkoutPaused(_ value: Bool, at date: Date) -> Bool {
    workoutPaused = value
    updateLeg(at: date)
    return announceIfReady()
  }

  mutating func observe(_ added: [RunDistanceSample], deleted: [UUID]) -> Bool {
    guard !announced else { return false }
    for id in deleted {
      if let share = samples.removeValue(forKey: id) {
        mainMetres -= share.main
        detourMetres -= share.detour
      }
    }
    for sample in added {
      let share = distanceShare(sample)
      let previous = samples.updateValue(share, forKey: sample.id)
      mainMetres += share.main - (previous?.main ?? 0)
      detourMetres += share.detour - (previous?.detour ?? 0)
    }
    return announceIfReady()
  }

  private mutating func updateLeg(at date: Date) {
    let next: Leg = workoutPaused ? .workoutPaused : paused ? .detour : .main
    guard next != leg else { return }
    let boundary = max(date, legStartedAt)
    previousLegs.append(LegInterval(leg: leg, interval: DateInterval(start: legStartedAt, end: boundary)))
    leg = next
    legStartedAt = boundary
  }

  private func distanceShare(_ sample: RunDistanceSample) -> DistanceShare {
    var share = DistanceShare()
    guard sample.end >= start, sample.metres.isFinite, sample.metres > 0 else { return share }
    let duration = sample.end.timeIntervalSince(sample.start)
    if duration <= 0 {
      let recordedLeg = previousLegs.first { sample.end >= $0.interval.start && sample.end < $0.interval.end }
      share.add(sample.metres, to: recordedLeg?.leg ?? leg)
      return share
    }
    func distance(_ from: Date, _ to: Date) -> Double {
      let overlap = max(0, min(sample.end, to).timeIntervalSince(max(sample.start, from)))
      return sample.metres * overlap / duration
    }
    // HealthKit can aggregate distance across a boundary. Split that sample
    // in proportion to the time it overlaps each leg.
    for history in previousLegs {
      share.add(distance(history.interval.start, history.interval.end), to: history.leg)
    }
    share.add(distance(legStartedAt, sample.end), to: leg)
    return share
  }

  private mutating func announceIfReady() -> Bool {
    guard !paused, !workoutPaused, !announced, mainMetres >= turnaroundMetres else { return false }
    announced = true
    samples.removeAll()
    return true
  }
}

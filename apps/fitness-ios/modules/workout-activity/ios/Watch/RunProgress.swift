import Foundation

struct RunPlan: Codable {
  let scope: String
  let voiceScope: String?
  let day: String
  let expiresAt: Double
  let distanceGoalMetres: Int?
  let run: Workout
  let planSessionId: String?
  let label: String?
  /// False when the runner keeps Apple Watch silent and iPhone speaks the cues.
  let watchSpeech: Bool?

  var speaksOnWatch: Bool { watchSpeech != false }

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

    static func spokenPace(_ seconds: Int) -> String {
      let remainder = seconds % 60
      let minutes = seconds / 60
      if minutes == 0 { return spokenAmount(remainder, "second") }
      let base = spokenAmount(minutes, "minute")
      return remainder == 0 ? base : "\(base) \(spokenAmount(remainder, "second"))"
    }

    var instruction: String {
      guard let pace else { return "\(name). \(targetDescription)." }
      return "\(name). \(targetDescription). Aim for \(Self.spokenPace(pace.fast)) to \(Self.spokenPace(pace.slow)) per kilometre."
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

  enum StepEnding: String, Codable {
    case targetReached, runnerAdvanced, runEnded
  }

  struct RecordedStep: Codable {
    let index: Int
    let interval: DateInterval
    let seconds: Double
    let metres: Double
    let ending: StepEnding
  }

  private struct StepStart: Codable {
    let date: Date
    let seconds: Double
    let metres: Double
  }

  private(set) var index = 0
  private var startSeconds = 0.0
  private var startMetres = 0.0
  private var paceSeconds = 0.0
  private var paceMetres = 0.0
  private var lastCue: Cue?
  private var recording: StepStart?
  private var recordedSteps: [RecordedStep]?

  var segments: [RecordedStep] { recordedSteps ?? [] }

  mutating func beginRecording(at date: Date, seconds: Double = 0, metres: Double = 0) {
    guard recording == nil, segments.last?.index != index else { return }
    recording = StepStart(date: date, seconds: seconds, metres: metres)
  }

  mutating func endStep(at date: Date, seconds: Double, metres: Double, ending: StepEnding) {
    guard let start = recording else { return }
    recording = nil
    guard date > start.date, seconds > start.seconds || metres > start.metres else { return }
    if recordedSteps == nil { recordedSteps = [] }
    recordedSteps?.append(RecordedStep(index: index, interval: DateInterval(start: start.date, end: date),
      seconds: max(0, seconds - start.seconds), metres: max(0, metres - start.metres), ending: ending))
  }

  mutating func advance(at date: Date, seconds: Double, metres: Double, ending: StepEnding) {
    endStep(at: date, seconds: seconds, metres: metres, ending: ending)
    index += 1
    startSeconds = seconds
    startMetres = metres
    paceSeconds = seconds
    paceMetres = metres
    lastCue = nil
    beginRecording(at: date, seconds: seconds, metres: metres)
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

  /// The workout distance at which the runner reaches the turnaround: half the
  /// planned route, plus every detour so far.
  func turnaroundMetres(legs: [LegDistance]) -> Double {
    let detourMetres = legs.filter { !$0.number.isMultiple(of: 2) }.reduce(0) { $0 + $1.metres }
    return (goalMetres + detourMetres) / 2
  }

  mutating func markAnnounced() {
    announced = true
  }
}

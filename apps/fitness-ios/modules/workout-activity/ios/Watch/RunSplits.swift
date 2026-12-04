import Foundation

/// Announces each kilometre with its pace. A planned cue within `window` seconds
/// of a split shares one announcement with it, and the planned cue speaks first.
struct RunSplits: Codable {
  struct Split: Equatable {
    let kilometres: Int
    let secondsPerKilometre: Int
    /// The runner is a few seconds short of this kilometre, so the announcement says "Almost".
    var approaching = false

    var announcement: String {
      let distance = "\(kilometres) \(kilometres == 1 ? "kilometre" : "kilometres")"
      let pace = "at \(RunPlan.Step.spokenPace(secondsPerKilometre)) per kilometre."
      return approaching ? "Almost \(distance) \(pace)" : "\(distance) \(pace)"
    }
  }

  private struct Mark: Codable {
    let seconds: Double
    let metres: Double
  }

  private struct Waiting: Codable {
    let kilometres: Int
    let secondsPerKilometre: Int
    let since: Double
  }

  static let splitMetres = 1000.0
  /// Seconds between a split and a planned cue that share an announcement.
  static let window = 20.0
  /// Distance into a kilometre before its pace can predict the next split.
  private static let paceMetres = 100.0

  private(set) var completed: Int
  private(set) var announced: Int
  private var splitStart: Mark
  private var lastSample: Mark
  private var lastSplitPace: Double?
  /// Completed splits not yet announced, oldest first.
  private var waiting: [Waiting] = []

  /// Starts counting at the given point, so a recovered run doesn't repeat earlier splits.
  init(seconds: Double = 0, metres: Double = 0) {
    let reached = Int(max(0, metres) / Self.splitMetres)
    completed = reached
    announced = reached
    splitStart = Mark(seconds: seconds, metres: metres)
    lastSample = splitStart
  }

  /// Records the latest workout totals and returns a split to announce on its own.
  /// A split waits while a planned cue is expected within `window` seconds of it.
  mutating func update(seconds: Double, metres: Double, plannedCueIn: Double?) -> Split? {
    record(seconds: seconds, metres: metres)
    guard let due = waiting.first else { return nil }
    if let plannedCueIn, seconds - due.since + max(0, plannedCueIn) <= Self.window { return nil }
    return take()
  }

  /// Returns the split to add after a planned cue: one that is waiting, or the next
  /// one when the runner will reach it within `window` seconds. The runner hasn't
  /// reached that one yet, so it is announced as approaching.
  mutating func combine(seconds: Double, metres: Double) -> Split? {
    record(seconds: seconds, metres: metres)
    if let due = take() { return due }
    let next = completed + 1
    let covered = metres - splitStart.metres
    let elapsed = seconds - splitStart.seconds
    guard announced < next, covered >= Self.paceMetres, elapsed > 0 else { return nil }
    let pace = elapsed / covered
    let remaining = Double(next) * Self.splitMetres - metres
    guard remaining * pace <= Self.window else { return nil }
    announced = next
    return Split(kilometres: next, secondsPerKilometre: Int((pace * Self.splitMetres).rounded()), approaching: true)
  }

  /// Records the run's final totals and returns the completed splits still waiting
  /// for a planned cue, oldest first, for the end of the run.
  mutating func flush(seconds: Double, metres: Double) -> [Split] {
    record(seconds: seconds, metres: metres)
    var splits: [Split] = []
    while let split = take() { splits.append(split) }
    return splits
  }

  /// Marks the newest kilometre the runner crossed since the last sample as waiting,
  /// after any that already wait. A distance jump across several kilometres
  /// announces only the newest, since the pace of the others is unknown.
  private mutating func record(seconds: Double, metres: Double) {
    let reached = Int(max(0, metres) / Self.splitMetres)
    if reached > completed, metres > lastSample.metres {
      let boundary = Double(reached) * Self.splitMetres
      let fraction = (boundary - lastSample.metres) / (metres - lastSample.metres)
      let crossing = lastSample.seconds + max(0, min(1, fraction)) * (seconds - lastSample.seconds)
      let pace = (crossing - splitStart.seconds) / max(1, boundary - splitStart.metres)
      completed = reached
      splitStart = Mark(seconds: crossing, metres: boundary)
      lastSplitPace = pace
      if announced < reached {
        waiting.append(Waiting(
          kilometres: reached, secondsPerKilometre: Int((pace * Self.splitMetres).rounded()), since: seconds))
      }
    }
    lastSample = Mark(seconds: max(seconds, lastSample.seconds), metres: max(metres, lastSample.metres))
  }

  private mutating func take() -> Split? {
    guard !waiting.isEmpty else { return nil }
    let due = waiting.removeFirst()
    announced = max(announced, due.kilometres)
    return Split(kilometres: due.kilometres, secondsPerKilometre: due.secondsPerKilometre)
  }

  /// Estimates the seconds needed to run `distance` metres at the current pace.
  func secondsToCover(_ distance: Double, seconds: Double, metres: Double) -> Double? {
    let covered = metres - splitStart.metres
    let elapsed = seconds - splitStart.seconds
    let pace = covered >= Self.paceMetres && elapsed > 0 ? elapsed / covered : lastSplitPace
    return pace.map { max(0, distance) * $0 }
  }
}

extension RunSplits {
  /// Seconds until the next step change or the halfway cue, when the current pace can
  /// estimate it. `legs` are the halfway legs so far, so the turnaround allows for detours.
  func plannedCueIn(
    step: RunPlan.Step?, progress: RunProgress, halfway: HalfwayTracking?, legs: [HalfwayTracking.LegDistance] = [],
    seconds: Double, metres: Double
  ) -> Double? {
    var estimates: [Double?] = []
    if let step {
      let remaining = progress.remaining(step, seconds: seconds, metres: metres)
      estimates.append(step.metric == .time ? remaining : secondsToCover(remaining, seconds: seconds, metres: metres))
    }
    if let halfway, !halfway.announced, !halfway.paused {
      // A turnaround reached but not yet confirmed by HealthKit's leg totals is due now.
      let turnaround = halfway.turnaroundMetres(legs: legs)
      estimates.append(turnaround > metres ? secondsToCover(turnaround - metres, seconds: seconds, metres: metres) : 0)
    }
    return estimates.compactMap { $0 }.min()
  }
}

import Foundation

enum WatchSessionOwner: Equatable, Sendable {
  case recovering
  case run
  case strength
}

/// Exclusive ownership of watchOS's single HKWorkoutSession across startup
/// recovery, run workouts, and strength workouts.
struct WatchSessionLock: Equatable, Sendable {
  private(set) var owner: WatchSessionOwner?

  var isBusy: Bool { owner != nil }

  mutating func begin(_ candidate: WatchSessionOwner) -> Bool {
    guard owner == nil else { return false }
    owner = candidate
    return true
  }

  /// Atomically transfers ownership from recovery to a concrete workout owner
  /// without leaving an unlocked window in between.
  mutating func handoffRecovery(to next: WatchSessionOwner) -> Bool {
    guard owner == .recovering, next != .recovering else { return false }
    owner = next
    return true
  }

  mutating func end(_ current: WatchSessionOwner) {
    if owner == current {
      owner = nil
    }
  }
}

enum StrengthTerminalDecision: String, Codable, Equatable, Sendable {
  case save
  case discard
}

struct StrengthSnapshotObservation: Equatable, Sendable {
  let scope: String?
  let workoutId: String?
  /// Present (possibly empty) from current iPhone builds; nil from older builds
  /// or unready startup snapshots.
  let finishedWorkoutIds: Set<String>?
  /// Epoch ms of the oldest included finished workout when the list was truncated.
  let finishedWorkoutCutoffMs: Double?
  /// False for brief startup snapshots sent while the iPhone app is still loading.
  let isReady: Bool
  /// True only when received live from the iPhone in this Watch process (not a
  /// cached applicationContext read at activation).
  let isLive: Bool

  init(
    scope: String?,
    workoutId: String?,
    finishedWorkoutIds: Set<String>?,
    finishedWorkoutCutoffMs: Double? = nil,
    isReady: Bool,
    isLive: Bool = true
  ) {
    self.scope = scope
    self.workoutId = workoutId
    self.finishedWorkoutIds = finishedWorkoutIds
    self.finishedWorkoutCutoffMs = finishedWorkoutCutoffMs
    self.isReady = isReady
    self.isLive = isLive
  }
}

enum StrengthSessionAction: Equatable, Sendable {
  case none
  case start(workoutId: String, scope: String)
  case end(save: Bool)
}

/// Pure lifecycle state for deciding when Apple Watch should start, keep,
/// save or discard its HealthKit strength workout session.
struct StrengthSessionState: Equatable, Sendable {
  private(set) var hasSession = false
  private(set) var activeWorkoutId: String?
  private(set) var activeScope: String?
  private(set) var activeStartedAtMs: Double?
  private(set) var suppressedWorkoutId: String?

  init(suppressedWorkoutId: String? = nil) {
    self.suppressedWorkoutId = suppressedWorkoutId
  }

  mutating func markStarted(workoutId: String, scope: String, startedAtMs: Double? = nil) {
    hasSession = true
    activeWorkoutId = workoutId
    activeScope = scope
    activeStartedAtMs = startedAtMs
    if suppressedWorkoutId == workoutId {
      suppressedWorkoutId = nil
    }
  }

  mutating func markRecovered(workoutId: String?, scope: String?, startedAtMs: Double? = nil) {
    hasSession = true
    activeWorkoutId = workoutId
    activeScope = scope
    activeStartedAtMs = startedAtMs
  }

  mutating func markEnded(suppressCurrent: Bool) {
    if suppressCurrent, let activeWorkoutId {
      suppressedWorkoutId = activeWorkoutId
    }
    hasSession = false
    activeWorkoutId = nil
    activeScope = nil
    activeStartedAtMs = nil
  }

  mutating func suppress(workoutId: String) {
    suppressedWorkoutId = workoutId
  }

  mutating func allowRestart(for workoutId: String) {
    if suppressedWorkoutId == workoutId {
      suppressedWorkoutId = nil
    }
  }

  /// Links a recovered session that lacked a checkpoint to the active workout,
  /// refreshes the scope after an iPhone restart, and clears manual-stop
  /// suppression only on live transitions from the phone.
  mutating func syncIdentity(from observation: StrengthSnapshotObservation?) {
    if let suppressed = suppressedWorkoutId, let observation, observation.isLive {
      let signedOut = observation.scope == nil
      let startedOther = observation.workoutId != nil && observation.workoutId != suppressed
      let confirmedFinished = observation.finishedWorkoutIds?.contains(suppressed) == true
      if signedOut || startedOther || confirmedFinished {
        suppressedWorkoutId = nil
      }
    }
    guard hasSession, observation?.isLive == true,
      let scope = observation?.scope, let workoutId = observation?.workoutId
    else { return }
    if activeWorkoutId == nil {
      activeWorkoutId = workoutId
      activeScope = scope
    } else if activeWorkoutId == workoutId {
      activeScope = scope
    }
  }

  private func shouldSaveEndedWorkout(_ activeWorkoutId: String, observation: StrengthSnapshotObservation) -> Bool {
    guard let finishedIds = observation.finishedWorkoutIds else {
      // Older iPhone builds omit finishedWorkoutIds; save rather than discarding completed work.
      return true
    }
    if finishedIds.contains(activeWorkoutId) {
      return true
    }
    if let cutoff = observation.finishedWorkoutCutoffMs,
      let startedAtMs = activeStartedAtMs,
      startedAtMs <= cutoff {
      return true
    }
    return false
  }

  func action(
    for observation: StrengthSnapshotObservation?,
    isForeground: Bool,
    sessionBusy: Bool
  ) -> StrengthSessionAction {
    if hasSession {
      // Never end or discard an active or recovered session from a cached launch context.
      guard let observation, observation.isLive else { return .none }
      guard observation.scope != nil else { return .end(save: false) }
      if let activeWorkoutId {
        if observation.workoutId == activeWorkoutId {
          return .none
        }
        guard observation.isReady else { return .none }
        return .end(save: shouldSaveEndedWorkout(activeWorkoutId, observation: observation))
      }
      // A recovered session without a checkpoint stays open while a workout is active
      // or while the iPhone app is still starting up; otherwise it saves what was recorded.
      guard observation.isReady else { return .none }
      return observation.workoutId == nil ? .end(save: true) : .none
    }

    guard !sessionBusy, isForeground,
      let observation,
      let scope = observation.scope,
      let workoutId = observation.workoutId,
      workoutId != suppressedWorkoutId
    else { return .none }
    return .start(workoutId: workoutId, scope: scope)
  }

  /// Decides whether a recovered session that is already stopped or ended should
  /// be saved (`true`), discarded (`false`), or wait for a live ready phone state (`nil`).
  func recoveredStoppedDecision(
    for observation: StrengthSnapshotObservation?,
    checkpointDecision: StrengthTerminalDecision?
  ) -> Bool? {
    if let checkpointDecision {
      return checkpointDecision == .save
    }
    guard let observation, observation.isLive else { return nil }
    if observation.scope == nil {
      return false
    }
    guard observation.isReady else { return nil }
    if let activeWorkoutId, observation.workoutId != activeWorkoutId {
      return shouldSaveEndedWorkout(activeWorkoutId, observation: observation)
    }
    return true
  }
}

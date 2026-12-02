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

struct StrengthSnapshotObservation: Equatable, Sendable {
  let scope: String?
  let workoutId: String?
  /// Present (possibly empty) from current iPhone builds; nil from older builds
  /// or unready startup snapshots.
  let finishedWorkoutIds: Set<String>?
  /// False for brief startup snapshots sent while the iPhone app is still loading.
  let isReady: Bool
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
  private(set) var suppressedWorkoutId: String?

  mutating func markStarted(workoutId: String, scope: String) {
    hasSession = true
    activeWorkoutId = workoutId
    activeScope = scope
    if suppressedWorkoutId == workoutId {
      suppressedWorkoutId = nil
    }
  }

  mutating func markRecovered(workoutId: String?, scope: String?) {
    hasSession = true
    activeWorkoutId = workoutId
    activeScope = scope
  }

  mutating func markEnded(suppressCurrent: Bool) {
    if suppressCurrent, let activeWorkoutId {
      suppressedWorkoutId = activeWorkoutId
    }
    hasSession = false
    activeWorkoutId = nil
    activeScope = nil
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
  /// and refreshes the scope if the iPhone app restarted during the same workout.
  mutating func syncIdentity(from observation: StrengthSnapshotObservation?) {
    guard hasSession, let scope = observation?.scope, let workoutId = observation?.workoutId else { return }
    if activeWorkoutId == nil {
      activeWorkoutId = workoutId
      activeScope = scope
    } else if activeWorkoutId == workoutId {
      activeScope = scope
    }
  }

  func action(
    for observation: StrengthSnapshotObservation?,
    isForeground: Bool,
    sessionBusy: Bool
  ) -> StrengthSessionAction {
    if hasSession {
      guard let observation else { return .none }
      guard observation.scope != nil else { return .end(save: false) }
      if let activeWorkoutId {
        if observation.workoutId == activeWorkoutId {
          return .none
        }
        guard observation.isReady else { return .none }
        if let finishedIds = observation.finishedWorkoutIds {
          return .end(save: finishedIds.contains(activeWorkoutId))
        }
        // Older iPhone builds omit finishedWorkoutIds; save rather than discarding completed work.
        return .end(save: true)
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
  /// be saved to Apple Health or discarded based on the persisted decision and
  /// the latest known snapshot.
  func shouldSaveRecoveredStoppedSession(
    for observation: StrengthSnapshotObservation?,
    checkpointDiscarded: Bool
  ) -> Bool {
    if checkpointDiscarded { return false }
    guard let observation else { return true }
    guard observation.scope != nil else { return false }
    guard observation.isReady,
      let activeWorkoutId,
      let finishedIds = observation.finishedWorkoutIds,
      observation.workoutId != activeWorkoutId
    else { return true }
    return finishedIds.contains(activeWorkoutId)
  }
}

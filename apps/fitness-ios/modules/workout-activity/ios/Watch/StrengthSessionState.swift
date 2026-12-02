import Foundation

struct StrengthSnapshotObservation: Equatable, Sendable {
  let scope: String?
  let workoutId: String?
  let finishedWorkoutIds: Set<String>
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

  /// Links a recovered session that lacked a checkpoint to the active workout.
  mutating func adoptIfUnlinked(from observation: StrengthSnapshotObservation?) {
    guard hasSession, activeWorkoutId == nil,
      let scope = observation?.scope,
      let workoutId = observation?.workoutId
    else { return }
    activeWorkoutId = workoutId
    activeScope = scope
  }

  func action(
    for observation: StrengthSnapshotObservation?,
    isForeground: Bool,
    hasActiveRun: Bool,
    allowBackgroundStart: Bool = false
  ) -> StrengthSessionAction {
    if hasSession {
      guard let observation else { return .none }
      if let activeWorkoutId {
        if observation.scope == activeScope, observation.workoutId == activeWorkoutId {
          return .none
        }
        let finished = observation.scope == activeScope && observation.finishedWorkoutIds.contains(activeWorkoutId)
        return .end(save: finished)
      }
      // A recovered session without a checkpoint stays open while a workout is active;
      // otherwise it saves what was recorded before ending.
      return observation.workoutId == nil ? .end(save: observation.scope != nil) : .none
    }

    guard !hasActiveRun, isForeground || allowBackgroundStart,
      let observation,
      let scope = observation.scope,
      let workoutId = observation.workoutId,
      workoutId != suppressedWorkoutId
    else { return .none }
    return .start(workoutId: workoutId, scope: scope)
  }
}

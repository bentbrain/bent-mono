import XCTest
@testable import FitnessRunProgress

final class StrengthSessionStateTests: XCTestCase {
  private let scopeA = "scope-a"
  private let scopeB = "scope-b"
  private let workout1 = "workout-1"
  private let workout2 = "workout-2"

  func testStartsInForegroundAndKeepsRecordingWhileWorkoutActive() {
    var state = StrengthSessionState()
    let active = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true
    )

    XCTAssertEqual(state.action(for: active, isForeground: false, sessionBusy: false), .none)
    XCTAssertEqual(state.action(for: active, isForeground: true, sessionBusy: true), .none)
    XCTAssertEqual(
      state.action(for: active, isForeground: true, sessionBusy: false),
      .start(workoutId: workout1, scope: scopeA)
    )

    state.markStarted(workoutId: workout1, scope: scopeA)
    XCTAssertEqual(state.action(for: active, isForeground: false, sessionBusy: true), .none)
    XCTAssertEqual(state.action(for: nil, isForeground: false, sessionBusy: true), .none)
  }

  func testPhoneRestartWithNewScopeKeepsRecordingAndStillSavesOnFinish() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)

    let booting = StrengthSnapshotObservation(
      scope: scopeB, workoutId: nil, finishedWorkoutIds: nil, isReady: false
    )
    state.syncIdentity(from: booting)
    XCTAssertEqual(state.action(for: booting, isForeground: false, sessionBusy: true), .none)

    let restartedSameWorkout = StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout1, finishedWorkoutIds: [], isReady: true
    )
    state.syncIdentity(from: restartedSameWorkout)
    XCTAssertEqual(state.activeScope, scopeB)
    XCTAssertEqual(state.action(for: restartedSameWorkout, isForeground: false, sessionBusy: true), .none)

    let finishedAfterRestart = StrengthSnapshotObservation(
      scope: "scope-c", workoutId: nil, finishedWorkoutIds: [workout1], isReady: true
    )
    XCTAssertEqual(state.action(for: finishedAfterRestart, isForeground: false, sessionBusy: true), .end(save: true))
  }

  func testCachedLaunchStateNeverDiscardsRunningOrStoppedRecovery() {
    var state = StrengthSessionState()
    state.markRecovered(workoutId: workout1, scope: scopeA)

    let cachedIdle = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, isLive: false
    )
    let cachedSignedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, isLive: false
    )

    XCTAssertEqual(state.action(for: cachedIdle, isForeground: true, sessionBusy: true), .none)
    XCTAssertEqual(state.action(for: cachedSignedOut, isForeground: true, sessionBusy: true), .none)
    XCTAssertNil(state.recoveredStoppedDecision(for: cachedIdle, checkpointDecision: nil))
    XCTAssertNil(state.recoveredStoppedDecision(for: cachedSignedOut, checkpointDecision: nil))
  }

  func testSavesWhenFinishedAndDiscardsWhenDeletedOrSignedOut() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA, startedAtMs: 5_000)

    let finished = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [workout1], isReady: true
    )
    XCTAssertEqual(state.action(for: finished, isForeground: false, sessionBusy: true), .end(save: true))

    let startedAnotherAfterFinish = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [workout1], isReady: true
    )
    XCTAssertEqual(
      state.action(for: startedAnotherAfterFinish, isForeground: false, sessionBusy: true),
      .end(save: true)
    )

    let discarded = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true
    )
    XCTAssertEqual(state.action(for: discarded, isForeground: false, sessionBusy: true), .end(save: false))

    let truncatedOlderThanCutoff = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], finishedWorkoutCutoffMs: 10_000, isReady: true
    )
    XCTAssertEqual(
      state.action(for: truncatedOlderThanCutoff, isForeground: false, sessionBusy: true),
      .end(save: true)
    )

    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false
    )
    XCTAssertEqual(state.action(for: signedOut, isForeground: false, sessionBusy: true), .end(save: false))

    let switchedAccount = StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout2, finishedWorkoutIds: [], isReady: true
    )
    XCTAssertEqual(state.action(for: switchedAccount, isForeground: false, sessionBusy: true), .end(save: false))
  }

  func testOlderPhoneBuildWithoutFinishedIdsSavesInsteadOfDiscarding() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)

    let olderPhoneFinished = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: nil, isReady: true
    )
    XCTAssertEqual(state.action(for: olderPhoneFinished, isForeground: false, sessionBusy: true), .end(save: true))

    let olderPhoneSignedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false
    )
    XCTAssertEqual(state.action(for: olderPhoneSignedOut, isForeground: false, sessionBusy: true), .end(save: false))
  }

  func testPersistedSuppressionSurvivesCachedSnapshotsUntilLiveTransitionOrRetry() {
    var state = StrengthSessionState(suppressedWorkoutId: workout1)
    let cachedIdle = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, isLive: false
    )
    let cachedSignedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, isLive: false
    )
    let cachedOther = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [], isReady: true, isLive: false
    )
    let active1 = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, isLive: true
    )
    let active2 = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [workout1], isReady: true, isLive: true
    )

    // Cached launch snapshots (idle, signed-out, or older workout) must not erase suppression.
    state.syncIdentity(from: cachedIdle)
    state.syncIdentity(from: cachedSignedOut)
    state.syncIdentity(from: cachedOther)
    XCTAssertEqual(state.suppressedWorkoutId, workout1)

    state.syncIdentity(from: active1)
    XCTAssertEqual(state.action(for: active1, isForeground: true, sessionBusy: false), .none)

    state.allowRestart(for: workout1)
    XCTAssertEqual(
      state.action(for: active1, isForeground: true, sessionBusy: false),
      .start(workoutId: workout1, scope: scopeA)
    )

    state.suppress(workoutId: workout1)
    state.syncIdentity(from: active2)
    XCTAssertNil(state.suppressedWorkoutId)
    XCTAssertEqual(
      state.action(for: active2, isForeground: true, sessionBusy: false),
      .start(workoutId: workout2, scope: scopeA)
    )
  }

  func testRecoveredSessionWithoutCheckpointAdoptsOrSaves() {
    var state = StrengthSessionState()
    state.markRecovered(workoutId: nil, scope: nil)

    // A cached workout must not poison checkpointless recovery with the wrong workout ID.
    let cachedOldWorkout = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [], isReady: true, isLive: false
    )
    state.syncIdentity(from: cachedOldWorkout)
    XCTAssertNil(state.activeWorkoutId)

    let active = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, isLive: true
    )
    state.syncIdentity(from: active)
    XCTAssertEqual(state.activeWorkoutId, workout1)
    XCTAssertEqual(state.action(for: active, isForeground: true, sessionBusy: true), .none)

    var unlinked = StrengthSessionState()
    unlinked.markRecovered(workoutId: nil, scope: nil)
    let booting = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: nil, isReady: false
    )
    XCTAssertEqual(unlinked.action(for: booting, isForeground: false, sessionBusy: true), .none)
    let idle = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true
    )
    XCTAssertEqual(unlinked.action(for: idle, isForeground: false, sessionBusy: true), .end(save: true))
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false
    )
    XCTAssertEqual(unlinked.action(for: signedOut, isForeground: false, sessionBusy: true), .end(save: false))
  }

  func testSessionLockBlocksConcurrentStartsAndHandsOffRecoveryAtomically() {
    var lock = WatchSessionLock()
    XCTAssertFalse(lock.isBusy)
    XCTAssertTrue(lock.begin(.recovering))
    XCTAssertTrue(lock.isBusy)
    XCTAssertFalse(lock.begin(.run))
    XCTAssertFalse(lock.begin(.strength))

    XCTAssertTrue(lock.handoffRecovery(to: .strength))
    XCTAssertEqual(lock.owner, .strength)
    XCTAssertFalse(lock.begin(.run))

    lock.end(.run)
    XCTAssertEqual(lock.owner, .strength)
    lock.end(.strength)
    XCTAssertFalse(lock.isBusy)

    XCTAssertTrue(lock.begin(.run))
    XCTAssertFalse(lock.begin(.strength))
    lock.end(.run)
    XCTAssertTrue(lock.begin(.strength))
  }

  func testRecoveredStoppedSessionResolvesFromLoadingToReadyLiveState() {
    var state = StrengthSessionState()
    state.markRecovered(workoutId: workout1, scope: scopeA)

    let cachedActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, isLive: false
    )
    let loading = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: nil, isReady: false, isLive: true
    )
    let liveActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, isLive: true
    )
    let finished = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [workout1], isReady: true, isLive: true
    )
    let discarded = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, isLive: true
    )
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, isLive: true
    )

    // Durable checkpoint decisions resolve immediately.
    XCTAssertEqual(state.recoveredStoppedDecision(for: finished, checkpointDecision: .discard), false)
    XCTAssertEqual(state.recoveredStoppedDecision(for: nil, checkpointDecision: .save), true)

    // Absent, cached, or live-loading snapshots wait for a live ready outcome.
    XCTAssertNil(state.recoveredStoppedDecision(for: nil, checkpointDecision: nil))
    XCTAssertNil(state.recoveredStoppedDecision(for: cachedActive, checkpointDecision: nil))
    XCTAssertNil(state.recoveredStoppedDecision(for: loading, checkpointDecision: nil))

    // Once phone publishes live ready state (or live sign-out), recovery resolves immediately.
    XCTAssertEqual(state.recoveredStoppedDecision(for: liveActive, checkpointDecision: nil), true)
    XCTAssertEqual(state.recoveredStoppedDecision(for: finished, checkpointDecision: nil), true)
    XCTAssertEqual(state.recoveredStoppedDecision(for: discarded, checkpointDecision: nil), false)
    XCTAssertEqual(state.recoveredStoppedDecision(for: signedOut, checkpointDecision: nil), false)
  }
}

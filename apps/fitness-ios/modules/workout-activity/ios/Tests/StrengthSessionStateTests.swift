import XCTest
@testable import FitnessRunProgress

final class StrengthSessionStateTests: XCTestCase {
  private let scopeA = "scope-a"
  private let scopeB = "scope-b"
  private let workout1 = "workout-1"
  private let workout2 = "workout-2"

  func testStartsInForegroundOnlyFromConfirmedLiveSnapshot() {
    var state = StrengthSessionState()
    let cachedActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .cached
    )
    let legacyActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: nil, isReady: true, freshness: .legacyReply
    )
    let unloadedDiskCache = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, isCloudLoaded: false, freshness: .confirmed
    )
    let pendingLocal = StrengthSnapshotObservation(
      scope: scopeA,
      workoutId: workout1,
      finishedWorkoutIds: [],
      pendingWorkoutIds: [workout1],
      isReady: true,
      freshness: .confirmed
    )
    let active = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )

    XCTAssertEqual(state.action(for: cachedActive, isForeground: true, sessionBusy: false), .none)
    XCTAssertEqual(state.action(for: legacyActive, isForeground: true, sessionBusy: false), .none)
    XCTAssertEqual(state.action(for: unloadedDiskCache, isForeground: true, sessionBusy: false), .none)
    XCTAssertEqual(state.action(for: pendingLocal, isForeground: true, sessionBusy: false), .none)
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
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .cached
    )
    let cachedSignedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .cached
    )

    XCTAssertEqual(state.action(for: cachedIdle, isForeground: true, sessionBusy: true), .none)
    XCTAssertEqual(state.action(for: cachedSignedOut, isForeground: true, sessionBusy: true), .none)
    XCTAssertNil(state.recoveredStoppedDecision(for: cachedIdle, checkpointDecision: nil))
    XCTAssertNil(state.recoveredStoppedDecision(for: cachedSignedOut, checkpointDecision: nil))
  }

  func testSavesWhenFinishedOrSignedOutAndDiscardsWhenDeleted() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)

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

    // Ending the iPhone's sign-in, or Fitness ending it, keeps the Apple Health recording.
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false
    )
    XCTAssertEqual(
      state.action(for: signedOut, isForeground: false, sessionBusy: true), .end(save: true, suppressRestart: true)
    )

    // Another sign-in's records can't say the workout was discarded, so the person chooses.
    let switchedAccount = StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout2, finishedWorkoutIds: [], isReady: true
    )
    XCTAssertEqual(
      state.action(for: switchedAccount, isForeground: false, sessionBusy: true), .stopAndAwaitConfirmation
    )
    XCTAssertNil(state.recoveredStoppedDecision(for: switchedAccount, checkpointDecision: nil, fromPendingFinish: true))
    let finishedInOtherSignIn = StrengthSnapshotObservation(
      scope: scopeB, workoutId: nil, finishedWorkoutIds: [workout1], isReady: true
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: finishedInOtherSignIn, checkpointDecision: nil, fromPendingFinish: true),
      StoppedRecoveryDecision(save: true, suppressRestart: false)
    )
  }

  func testPendingAndOfflineFinishAndTruncatedHistoryDisposition() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)

    let unconfirmedDiscard = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], pendingWorkoutIds: [workout1],
      isReady: true, isCloudLoaded: false, freshness: .cached
    )
    XCTAssertEqual(
      state.action(for: unconfirmedDiscard, isForeground: false, sessionBusy: true),
      .stopAndAwaitConfirmation
    )
    XCTAssertNil(state.recoveredStoppedDecision(for: unconfirmedDiscard, checkpointDecision: nil))

    let pendingActiveEdit = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], pendingWorkoutIds: [workout1], isReady: true
    )
    XCTAssertEqual(state.action(for: pendingActiveEdit, isForeground: false, sessionBusy: true), .none)
    XCTAssertNil(state.recoveredStoppedDecision(for: pendingActiveEdit, checkpointDecision: nil))

    let offlinePendingFinish = StrengthSnapshotObservation(
      scope: scopeA,
      workoutId: nil,
      finishedWorkoutIds: [workout1],
      finishedWorkoutEndMs: [workout1: 100_000],
      pendingWorkoutIds: [workout1],
      isReady: true
    )
    XCTAssertEqual(
      state.action(for: offlinePendingFinish, isForeground: false, sessionBusy: true),
      .stopAndAwaitConfirmation
    )
    XCTAssertNil(state.recoveredStoppedDecision(for: offlinePendingFinish, checkpointDecision: nil))
    XCTAssertEqual(
      state.resolvedEndDate(
        startedAt: Date(timeIntervalSince1970: 50),
        fallback: Date(timeIntervalSince1970: 400),
        observation: offlinePendingFinish
      ),
      Date(timeIntervalSince1970: 100)
    )

    let cachedOfflineFinish = StrengthSnapshotObservation(
      scope: scopeA,
      workoutId: nil,
      finishedWorkoutIds: [workout1],
      pendingWorkoutIds: [workout1],
      isReady: true,
      isCloudLoaded: false,
      freshness: .cached
    )
    XCTAssertEqual(
      state.action(for: cachedOfflineFinish, isForeground: false, sessionBusy: true),
      .stopAndAwaitConfirmation
    )
    XCTAssertNil(state.recoveredStoppedDecision(for: cachedOfflineFinish, checkpointDecision: nil))

    let rolledBackActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    XCTAssertNil(
      state.recoveredStoppedDecision(for: rolledBackActive, checkpointDecision: nil, fromPendingFinish: true)
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: rolledBackActive, checkpointDecision: nil, fromPendingFinish: false),
      StoppedRecoveryDecision(save: true, suppressRestart: true)
    )

    let confirmedFinishedLater = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [workout1], isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: confirmedFinishedLater, checkpointDecision: nil, fromPendingFinish: true),
      StoppedRecoveryDecision(save: true, suppressRestart: false)
    )

    let confirmedDiscardedLater = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: confirmedDiscardedLater, checkpointDecision: nil, fromPendingFinish: true),
      StoppedRecoveryDecision(save: false, suppressRestart: false)
    )
  }

  func testTruncatedHistoryRequiresExactDisposition() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)

    let truncatedUnchecked = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], finishedWorkoutsTruncated: true, isReady: true
    )
    XCTAssertEqual(
      state.action(for: truncatedUnchecked, isForeground: false, sessionBusy: true),
      .resolveDisposition(workoutId: workout1)
    )
    XCTAssertNil(state.recoveredStoppedDecision(for: truncatedUnchecked, checkpointDecision: nil))

    let truncatedWrongChecked = StrengthSnapshotObservation(
      scope: scopeA,
      workoutId: nil,
      finishedWorkoutIds: [],
      finishedWorkoutsTruncated: true,
      checkedDisposition: WorkoutDisposition(workoutId: workout2, finished: true),
      isReady: true
    )
    XCTAssertEqual(
      state.action(for: truncatedWrongChecked, isForeground: false, sessionBusy: true),
      .resolveDisposition(workoutId: workout1)
    )
    XCTAssertNil(state.recoveredStoppedDecision(for: truncatedWrongChecked, checkpointDecision: nil))

    let truncatedDeleted = StrengthSnapshotObservation(
      scope: scopeA,
      workoutId: nil,
      finishedWorkoutIds: [],
      finishedWorkoutsTruncated: true,
      checkedDisposition: WorkoutDisposition(workoutId: workout1, finished: false),
      isReady: true
    )
    XCTAssertEqual(state.action(for: truncatedDeleted, isForeground: false, sessionBusy: true), .end(save: false))
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: truncatedDeleted, checkpointDecision: nil),
      StoppedRecoveryDecision(save: false, suppressRestart: false)
    )

    let truncatedFinished = StrengthSnapshotObservation(
      scope: scopeA,
      workoutId: nil,
      finishedWorkoutIds: [],
      finishedWorkoutsTruncated: true,
      checkedDisposition: WorkoutDisposition(workoutId: workout1, finished: true, finishedAtMs: 1_700_000_600_000),
      isReady: true
    )
    XCTAssertEqual(state.action(for: truncatedFinished, isForeground: false, sessionBusy: true), .end(save: true))
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: truncatedFinished, checkpointDecision: nil),
      StoppedRecoveryDecision(save: true, suppressRestart: false)
    )
    XCTAssertEqual(
      state.resolvedEndDate(
        startedAt: Date(timeIntervalSince1970: 1_700_000_000),
        fallback: Date(timeIntervalSince1970: 1_700_001_000),
        observation: truncatedFinished
      ),
      Date(timeIntervalSince1970: 1_700_000_600)
    )
  }

  func testOlderPhoneBuildLegacyReplyResolvesRecoveryWithoutAutoStarting() {
    var state = StrengthSessionState()
    let olderActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: nil, isReady: true, freshness: .legacyReply
    )
    XCTAssertEqual(state.action(for: olderActive, isForeground: true, sessionBusy: false), .none)

    state.markRecovered(workoutId: workout1, scope: scopeA)
    let olderPhoneFinished = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: nil, isReady: true, freshness: .legacyReply
    )
    XCTAssertEqual(state.action(for: olderPhoneFinished, isForeground: false, sessionBusy: true), .end(save: true))
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: olderPhoneFinished, checkpointDecision: nil),
      StoppedRecoveryDecision(save: true, suppressRestart: false)
    )

    let olderPhoneSignedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .legacyReply
    )
    XCTAssertEqual(
      state.action(for: olderPhoneSignedOut, isForeground: false, sessionBusy: true),
      .end(save: true, suppressRestart: true)
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: olderPhoneSignedOut, checkpointDecision: nil),
      StoppedRecoveryDecision(save: true, suppressRestart: true)
    )
  }

  func testPersistedSuppressionSurvivesCachedAndLegacySnapshotsUntilConfirmedTransition() {
    var state = StrengthSessionState(suppressedWorkoutId: workout1)
    let cachedIdle = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .cached
    )
    let cachedSignedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .cached
    )
    let cachedOther = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [], isReady: true, freshness: .cached
    )
    let legacyOther = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: nil, isReady: true, freshness: .legacyReply
    )
    let active1 = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    let active2 = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [workout1], isReady: true, freshness: .confirmed
    )

    state.syncIdentity(from: cachedIdle)
    state.syncIdentity(from: cachedSignedOut)
    state.syncIdentity(from: cachedOther)
    state.syncIdentity(from: legacyOther)
    XCTAssertEqual(state.suppressedWorkoutId, workout1)

    state.syncIdentity(from: active1)
    XCTAssertEqual(state.action(for: active1, isForeground: true, sessionBusy: false), .none)

    state.allowRestart(for: workout1)
    XCTAssertEqual(
      state.action(for: active1, isForeground: true, sessionBusy: false),
      .start(workoutId: workout1, scope: scopeA)
    )

    state.suppress(workoutId: workout1)
    let pendingReplacement = StrengthSnapshotObservation(
      scope: scopeA,
      workoutId: workout2,
      finishedWorkoutIds: [],
      pendingWorkoutIds: [workout1, workout2],
      isReady: true,
      freshness: .confirmed
    )
    state.syncIdentity(from: pendingReplacement)
    XCTAssertEqual(state.suppressedWorkoutId, workout1)

    state.syncIdentity(from: active2)
    XCTAssertNil(state.suppressedWorkoutId)
    XCTAssertEqual(
      state.action(for: active2, isForeground: true, sessionBusy: false),
      .start(workoutId: workout2, scope: scopeA)
    )
  }

  func testRecoveredSessionWithoutWorkoutIdNeverAdoptsAnotherWorkout() {
    var state = StrengthSessionState()
    state.markRecovered(workoutId: nil, scope: nil)

    let activeOther = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: activeOther)
    XCTAssertNil(state.activeWorkoutId)
    XCTAssertEqual(state.action(for: activeOther, isForeground: true, sessionBusy: true), .end(save: true))

    let booting = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .confirmed
    )
    XCTAssertEqual(state.action(for: booting, isForeground: false, sessionBusy: true), .none)
    let idle = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(state.action(for: idle, isForeground: false, sessionBusy: true), .end(save: true))
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .confirmed
    )
    XCTAssertEqual(
      state.action(for: signedOut, isForeground: false, sessionBusy: true), .end(save: true, suppressRestart: true)
    )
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
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .cached
    )
    let loading = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .confirmed
    )
    let liveActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    let finished = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [workout1], isReady: true, freshness: .confirmed
    )
    let discarded = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .confirmed
    )

    XCTAssertEqual(
      state.recoveredStoppedDecision(for: finished, checkpointDecision: .discard),
      StoppedRecoveryDecision(save: false, suppressRestart: false)
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: nil, checkpointDecision: .save),
      StoppedRecoveryDecision(save: true, suppressRestart: false)
    )

    XCTAssertNil(state.recoveredStoppedDecision(for: nil, checkpointDecision: nil))
    XCTAssertNil(state.recoveredStoppedDecision(for: cachedActive, checkpointDecision: nil))
    XCTAssertNil(state.recoveredStoppedDecision(for: loading, checkpointDecision: nil))

    XCTAssertEqual(
      state.recoveredStoppedDecision(for: liveActive, checkpointDecision: nil),
      StoppedRecoveryDecision(save: true, suppressRestart: true)
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: finished, checkpointDecision: nil),
      StoppedRecoveryDecision(save: true, suppressRestart: false)
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: discarded, checkpointDecision: nil),
      StoppedRecoveryDecision(save: false, suppressRestart: false)
    )
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: signedOut, checkpointDecision: nil),
      StoppedRecoveryDecision(save: true, suppressRestart: true)
    )
    // A finish or discard still waiting on the iPhone waits for the next
    // sign-in, or for the person to choose on the Watch.
    XCTAssertNil(state.recoveredStoppedDecision(for: signedOut, checkpointDecision: nil, fromPendingFinish: true))
    XCTAssertEqual(
      state.recoveredStoppedDecision(for: finished, checkpointDecision: nil, fromPendingFinish: true),
      StoppedRecoveryDecision(save: true, suppressRestart: false)
    )
  }

  func testCheckpointReplayPreservesManualDiscardSuppressionWhileWorkoutActive() {
    var state = StrengthSessionState(suppressedWorkoutId: workout1)
    state.markRecovered(workoutId: workout1, scope: scopeA)
    let liveActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )

    let fromCheckpointFlag = state.recoveredStoppedDecision(
      for: liveActive, checkpointDecision: .discard, fromPendingFinish: false, checkpointSuppressRestart: true
    )
    XCTAssertEqual(fromCheckpointFlag, StoppedRecoveryDecision(save: false, suppressRestart: true))

    let fromPersistedSuppression = state.recoveredStoppedDecision(
      for: liveActive, checkpointDecision: .discard, fromPendingFinish: false, checkpointSuppressRestart: false
    )
    XCTAssertEqual(fromPersistedSuppression, StoppedRecoveryDecision(save: false, suppressRestart: true))

    state.markEnded(suppressCurrent: true)
    XCTAssertEqual(state.action(for: liveActive, isForeground: true, sessionBusy: false), .none)

    var pendingFinishState = StrengthSessionState()
    pendingFinishState.markRecovered(workoutId: workout1, scope: scopeA)
    XCTAssertEqual(
      pendingFinishState.recoveredStoppedDecision(
        for: liveActive, checkpointDecision: .save, fromPendingFinish: true, checkpointSuppressRestart: true
      ),
      StoppedRecoveryDecision(save: true, suppressRestart: true)
    )
  }

  func testWatchRefreshTrackerAcceptsLatePushOnlyInSameEpoch() {
    var tracker = WatchRefreshTracker()
    let epoch = tracker.beginRefresh(token: "tok-1")
    XCTAssertEqual(epoch, 0)

    // Timed-out direct reply keeps token alive for the delayed iPhone confirmation push.
    tracker.completeDirectReply(token: "tok-1", keepForLatePush: true)
    XCTAssertTrue(tracker.acceptLatePush(token: "tok-1"))
    // Consumed token cannot confirm twice.
    XCTAssertFalse(tracker.acceptLatePush(token: "tok-1"))

    // Non-timeout direct reply removes the token immediately.
    _ = tracker.beginRefresh(token: "tok-2")
    tracker.completeDirectReply(token: "tok-2", keepForLatePush: false)
    XCTAssertFalse(tracker.acceptLatePush(token: "tok-2"))

    // Epoch invalidation (reachability loss or re-foreground) rejects delayed pushes from earlier epochs.
    _ = tracker.beginRefresh(token: "tok-3")
    tracker.completeDirectReply(token: "tok-3", keepForLatePush: true)
    tracker.invalidate()
    XCTAssertEqual(tracker.epoch, 1)
    XCTAssertFalse(tracker.acceptLatePush(token: "tok-3"))
  }

  func testNeedsPendingLookupRestartsExactCheckWhenPendingDiscardClearsUnderTruncatedHistory() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)

    let stillPending = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], finishedWorkoutsTruncated: true,
      pendingWorkoutIds: [workout1], isReady: true, isCloudLoaded: true, freshness: .confirmed
    )
    XCTAssertFalse(state.needsPendingLookup(for: stillPending))

    let syncedWithoutDisposition = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], finishedWorkoutsTruncated: true,
      pendingWorkoutIds: [], isReady: true, isCloudLoaded: true, freshness: .confirmed
    )
    XCTAssertTrue(state.needsPendingLookup(for: syncedWithoutDisposition))

    let syncedWithDisposition = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], finishedWorkoutsTruncated: true,
      pendingWorkoutIds: [], checkedDisposition: WorkoutDisposition(workoutId: workout1, finished: false),
      isReady: true, isCloudLoaded: true, freshness: .confirmed
    )
    XCTAssertFalse(state.needsPendingLookup(for: syncedWithDisposition))

    // If sync settles while the final retry attempt is in flight, preserve the signal and
    // run one follow-up pass when the active pass finishes, without looping on cached failures.
    var retry = PendingLookupRetry()
    XCTAssertTrue(retry.beginPass(needsLookup: state.needsPendingLookup(for: stillPending)))
    XCTAssertFalse(retry.noteDelivery(needsLookup: state.needsPendingLookup(for: stillPending)))
    XCTAssertFalse(retry.noteDelivery(needsLookup: state.needsPendingLookup(for: syncedWithoutDisposition)))
    XCTAssertTrue(retry.finishPass(stillNeedsLookup: state.needsPendingLookup(for: syncedWithoutDisposition)))
    XCTAssertTrue(retry.beginPass(needsLookup: state.needsPendingLookup(for: syncedWithoutDisposition)))
    XCTAssertFalse(retry.noteDelivery(needsLookup: state.needsPendingLookup(for: syncedWithoutDisposition)))
    XCTAssertFalse(retry.finishPass(stillNeedsLookup: state.needsPendingLookup(for: syncedWithoutDisposition)))

    // A rolled-back active workout later discarded on another device mid-pass also queues a follow-up.
    let rolledBackActive = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], finishedWorkoutsTruncated: true,
      pendingWorkoutIds: [], isReady: true, isCloudLoaded: true, freshness: .confirmed
    )
    retry.reset()
    XCTAssertTrue(retry.beginPass(needsLookup: state.needsPendingLookup(for: rolledBackActive)))
    XCTAssertFalse(retry.noteDelivery(needsLookup: state.needsPendingLookup(for: rolledBackActive)))
    XCTAssertFalse(retry.noteDelivery(needsLookup: state.needsPendingLookup(for: syncedWithoutDisposition)))
    XCTAssertTrue(retry.finishPass(stillNeedsLookup: state.needsPendingLookup(for: syncedWithoutDisposition)))
  }
}

// Workouts an older build started under upper-case IDs.
extension StrengthSessionStateTests {
  func testKeepsAndSavesAnUpperCaseWorkoutOnceFitnessReturnsItInLowerCase() {
    let upper = "0A1B2C3D-4E5F-4A6B-8C7D-8E9FA0B1C2D3"
    let lower = upper.lowercased()
    var state = StrengthSessionState()
    state.markStarted(workoutId: upper, scope: scopeA)

    let synced = StrengthSnapshotObservation(
      scope: scopeA, workoutId: lower, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(state.action(for: synced, isForeground: true, sessionBusy: false), .none)

    let pendingFinish = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], pendingWorkoutIds: [upper],
      isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(state.action(for: pendingFinish, isForeground: true, sessionBusy: false), .stopAndAwaitConfirmation)

    let finished = StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [lower], isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(state.action(for: finished, isForeground: true, sessionBusy: false), .end(save: true))

    var recovered = StrengthSessionState(suppressedWorkoutId: upper)
    recovered.allowRestart(for: lower)
    XCTAssertNil(recovered.suppressedWorkoutId)
  }
}

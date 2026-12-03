import XCTest
@testable import FitnessRunProgress

/// How the Watch's Apple Health strength recording behaves when the iPhone's sign-in ends or changes.
final class StrengthSignOutTests: XCTestCase {
  private let scopeA = "scope-a"
  private let scopeB = "scope-b"
  private let workout1 = "workout-1"
  private let workout2 = "workout-2"

  func testARecordingSavedAtSignOutDoesNotRestartWhenTheSameWorkoutReturns() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .confirmed
    )
    guard case .end(save: true, suppressRestart: true) = state.action(
      for: signedOut, isForeground: true, sessionBusy: true
    ) else { return XCTFail("Signing out should save and suppress the recording.") }
    state.markEnded(suppressCurrent: true)
    state.syncIdentity(from: signedOut)
    XCTAssertEqual(state.suppressedWorkoutId, workout1)

    let signedInAgain = StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: signedInAgain)
    XCTAssertEqual(state.action(for: signedInAgain, isForeground: true, sessionBusy: false), .none)
    // Record to Apple Health starts it again on request.
    state.allowRestart(for: workout1)
    XCTAssertEqual(
      state.action(for: signedInAgain, isForeground: true, sessionBusy: false),
      .start(workoutId: workout1, scope: scopeB)
    )
  }

  func testAWorkoutKeptAtSignOutStaysStoppedWhenItsIdComesBackInLowerCase() {
    var state = StrengthSessionState(keptAtSignOut: ["WORKOUT-1"])
    let lowerCase = StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: lowerCase)
    XCTAssertEqual(state.action(for: lowerCase, isForeground: true, sessionBusy: false), .none)
    state.allowRestart(for: "Workout-1")
    XCTAssertEqual(state.keptAtSignOut, [])
  }

  func testSwitchingAccountsDoesNotRestartARecordingSavedAtSignOut() {
    var state = StrengthSessionState()
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .confirmed
    )
    // Account A's workout is saved at sign-out.
    state.markStarted(workoutId: workout1, scope: scopeA)
    state.keepAtSignOut(workout1)
    state.markEnded(suppressCurrent: true)
    // Account B records its own workout, then signs out too.
    let accountB = StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout2, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: accountB)
    XCTAssertEqual(
      state.action(for: accountB, isForeground: true, sessionBusy: false), .start(workoutId: workout2, scope: scopeB)
    )
    state.markStarted(workoutId: workout2, scope: scopeB)
    state.keepAtSignOut(workout2)
    state.markEnded(suppressCurrent: true)
    state.syncIdentity(from: signedOut)
    // Account A returns with its workout still open.
    let accountA = StrengthSnapshotObservation(
      scope: "scope-a2", workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: accountA)
    XCTAssertEqual(state.action(for: accountA, isForeground: true, sessionBusy: false), .none)
    // Finishing it removes it from the list.
    let finishedA = StrengthSnapshotObservation(
      scope: "scope-a2", workoutId: nil, finishedWorkoutIds: [workout1], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: finishedA)
    XCTAssertEqual(state.keptAtSignOut, [workout2])
  }

  func testARecordingSavedAfterAnAccountSwitchDoesNotRestartWhenTheFirstAccountReturns() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)
    // The Watch first hears from account B, so it asks what to do with A's recording.
    let accountB = StrengthSnapshotObservation(
      scope: scopeB, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(state.action(for: accountB, isForeground: true, sessionBusy: true), .stopAndAwaitConfirmation)
    // The person chooses Save to Apple Health while B is signed in.
    state.suppressAfterRecovery(observation: accountB)
    state.markEnded(suppressCurrent: true)
    // B starts its own workout, which ends the single suppression.
    let accountBWorking = StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout2, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: accountBWorking)
    XCTAssertNil(state.suppressedWorkoutId)
    // Account A signs in again with its workout still open.
    let accountA = StrengthSnapshotObservation(
      scope: "scope-a2", workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: accountA)
    XCTAssertEqual(state.action(for: accountA, isForeground: true, sessionBusy: false), .none)
  }

  func testARecordingResolvedInTheSameSignInCanStartAgainLater() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)
    let sameAccount = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.suppressAfterRecovery(observation: sameAccount)
    XCTAssertEqual(state.suppressedWorkoutId, workout1)
    XCTAssertTrue(state.keptAtSignOut.isEmpty)
  }

  func testARecordingStoppedByAnotherAccountStaysStoppedWhenItsAccountReturnsBeforeTheChoice() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)
    let accountB = StrengthSnapshotObservation(
      scope: scopeB, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    XCTAssertEqual(state.action(for: accountB, isForeground: true, sessionBusy: true), .stopAndAwaitConfirmation)
    state.noteStop(observation: accountB)
    // Account A signs in again, with a new scope, before the person chooses.
    let accountA = StrengthSnapshotObservation(
      scope: "scope-a2", workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.syncIdentity(from: accountA)
    state.suppressAfterRecovery(observation: accountA)
    state.markEnded(suppressCurrent: true)
    // Account B's own workout ends the single suppression; A's workout still doesn't restart.
    state.syncIdentity(from: StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout2, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    ))
    XCTAssertNil(state.suppressedWorkoutId)
    state.syncIdentity(from: accountA)
    XCTAssertEqual(state.action(for: accountA, isForeground: true, sessionBusy: false), .none)
  }

  func testARecordingRecoveredWithoutItsSignInIsKeptWhenSavedSignedOut() {
    var state = StrengthSessionState()
    // Recovered from Apple Health's metadata, with no checkpoint naming the sign-in.
    state.markRecovered(workoutId: workout1, scope: nil)
    let signedOut = StrengthSnapshotObservation(
      scope: nil, workoutId: nil, finishedWorkoutIds: nil, isReady: false, freshness: .confirmed
    )
    state.suppressAfterRecovery(observation: signedOut)
    XCTAssertEqual(state.keptAtSignOut, [workout1])
  }

  func testAStopInTheSameSignInIsNotKept() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)
    state.noteStop(observation: StrengthSnapshotObservation(
      scope: scopeA, workoutId: nil, finishedWorkoutIds: [], pendingWorkoutIds: [workout1], isReady: true,
      freshness: .confirmed
    ))
    XCTAssertTrue(state.keptAtSignOut.isEmpty)
  }

  func testARecoveredRecordingWaitingWhileAnotherAccountIsSignedInStaysStopped() {
    var state = StrengthSessionState()
    // The Watch app relaunches with A's recording already stopped, from its checkpoint.
    state.markRecovered(workoutId: workout1, scope: scopeA)
    let cachedB = StrengthSnapshotObservation(
      scope: scopeB, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .cached
    )
    state.noteStop(observation: cachedB)
    XCTAssertTrue(state.keptAtSignOut.isEmpty)
    let accountB = StrengthSnapshotObservation(
      scope: scopeB, workoutId: nil, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.noteStop(observation: accountB)
    // A returns with a new scope before the person chooses Save to Apple Health.
    let accountA = StrengthSnapshotObservation(
      scope: "scope-a2", workoutId: workout1, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    )
    state.noteStop(observation: accountA)
    state.syncIdentity(from: accountA)
    state.suppressAfterRecovery(observation: accountA)
    state.markEnded(suppressCurrent: true)
    state.syncIdentity(from: StrengthSnapshotObservation(
      scope: scopeB, workoutId: workout2, finishedWorkoutIds: [], isReady: true, freshness: .confirmed
    ))
    state.syncIdentity(from: accountA)
    XCTAssertEqual(state.action(for: accountA, isForeground: true, sessionBusy: false), .none)
  }
}

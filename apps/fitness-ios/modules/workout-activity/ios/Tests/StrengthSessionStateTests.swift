import XCTest
@testable import FitnessRunProgress

final class StrengthSessionStateTests: XCTestCase {
  private let scopeA = "scope-a"
  private let scopeB = "scope-b"
  private let workout1 = "workout-1"
  private let workout2 = "workout-2"

  func testStartsInForegroundAndKeepsRecordingWhileWorkoutActive() {
    var state = StrengthSessionState()
    let active = StrengthSnapshotObservation(scope: scopeA, workoutId: workout1, finishedWorkoutIds: [])

    XCTAssertEqual(state.action(for: active, isForeground: false, hasActiveRun: false), .none)
    XCTAssertEqual(state.action(for: active, isForeground: true, hasActiveRun: true), .none)
    XCTAssertEqual(
      state.action(for: active, isForeground: true, hasActiveRun: false),
      .start(workoutId: workout1, scope: scopeA)
    )

    state.markStarted(workoutId: workout1, scope: scopeA)
    XCTAssertEqual(state.action(for: active, isForeground: false, hasActiveRun: false), .none)
    XCTAssertEqual(state.action(for: nil, isForeground: false, hasActiveRun: false), .none)
  }

  func testSavesWhenFinishedAndDiscardsWhenDeletedOrSignedOut() {
    var state = StrengthSessionState()
    state.markStarted(workoutId: workout1, scope: scopeA)

    let finished = StrengthSnapshotObservation(scope: scopeA, workoutId: nil, finishedWorkoutIds: [workout1])
    XCTAssertEqual(state.action(for: finished, isForeground: false, hasActiveRun: false), .end(save: true))

    let startedAnotherAfterFinish = StrengthSnapshotObservation(
      scope: scopeA, workoutId: workout2, finishedWorkoutIds: [workout1]
    )
    XCTAssertEqual(
      state.action(for: startedAnotherAfterFinish, isForeground: false, hasActiveRun: false),
      .end(save: true)
    )

    let discarded = StrengthSnapshotObservation(scope: scopeA, workoutId: nil, finishedWorkoutIds: [])
    XCTAssertEqual(state.action(for: discarded, isForeground: false, hasActiveRun: false), .end(save: false))

    let signedOut = StrengthSnapshotObservation(scope: nil, workoutId: nil, finishedWorkoutIds: [workout1])
    XCTAssertEqual(state.action(for: signedOut, isForeground: false, hasActiveRun: false), .end(save: false))

    let switchedAccount = StrengthSnapshotObservation(scope: scopeB, workoutId: workout1, finishedWorkoutIds: [workout1])
    XCTAssertEqual(state.action(for: switchedAccount, isForeground: false, hasActiveRun: false), .end(save: false))
  }

  func testSuppressionPreventsAutoRestartUntilManualRetryOrNextWorkout() {
    var state = StrengthSessionState()
    let active1 = StrengthSnapshotObservation(scope: scopeA, workoutId: workout1, finishedWorkoutIds: [])
    let active2 = StrengthSnapshotObservation(scope: scopeA, workoutId: workout2, finishedWorkoutIds: [workout1])

    state.markStarted(workoutId: workout1, scope: scopeA)
    state.markEnded(suppressCurrent: true)

    XCTAssertEqual(state.action(for: active1, isForeground: true, hasActiveRun: false), .none)
    XCTAssertEqual(
      state.action(for: active2, isForeground: true, hasActiveRun: false),
      .start(workoutId: workout2, scope: scopeA)
    )

    state.allowRestart(for: workout1)
    XCTAssertEqual(
      state.action(for: active1, isForeground: true, hasActiveRun: false),
      .start(workoutId: workout1, scope: scopeA)
    )
  }

  func testPhoneLaunchAllowsBackgroundStart() {
    let state = StrengthSessionState()
    let active = StrengthSnapshotObservation(scope: scopeA, workoutId: workout1, finishedWorkoutIds: [])
    XCTAssertEqual(
      state.action(for: active, isForeground: false, hasActiveRun: false, allowBackgroundStart: true),
      .start(workoutId: workout1, scope: scopeA)
    )
  }

  func testRecoveredSessionWithoutCheckpointAdoptsOrSaves() {
    var state = StrengthSessionState()
    state.markRecovered(workoutId: nil, scope: nil)

    let active = StrengthSnapshotObservation(scope: scopeA, workoutId: workout1, finishedWorkoutIds: [])
    state.adoptIfUnlinked(from: active)
    XCTAssertEqual(state.activeWorkoutId, workout1)
    XCTAssertEqual(state.action(for: active, isForeground: true, hasActiveRun: false), .none)

    var unlinked = StrengthSessionState()
    unlinked.markRecovered(workoutId: nil, scope: nil)
    let idle = StrengthSnapshotObservation(scope: scopeA, workoutId: nil, finishedWorkoutIds: [])
    XCTAssertEqual(unlinked.action(for: idle, isForeground: false, hasActiveRun: false), .end(save: true))
    let signedOut = StrengthSnapshotObservation(scope: nil, workoutId: nil, finishedWorkoutIds: [])
    XCTAssertEqual(unlinked.action(for: signedOut, isForeground: false, hasActiveRun: false), .end(save: false))
  }
}

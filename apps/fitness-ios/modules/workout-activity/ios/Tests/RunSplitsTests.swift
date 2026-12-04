import Foundation
import XCTest

@testable import FitnessRunProgress

final class RunSplitsTests: XCTestCase {
  /// Runs at a steady pace, sampling every 2 seconds, and collects announced splits.
  private func run(
    _ splits: inout RunSplits, from start: Double, to end: Double, secondsPerKm: Double,
    plannedCueIn: (Double) -> Double? = { _ in nil }
  ) -> [RunSplits.Split] {
    var announced: [RunSplits.Split] = []
    var seconds = start
    while seconds <= end {
      let metres = seconds * 1000 / secondsPerKm
      if let split = splits.update(seconds: seconds, metres: metres, plannedCueIn: plannedCueIn(seconds)) {
        announced.append(split)
      }
      seconds += 2
    }
    return announced
  }

  func testAnnouncesEachKilometreWithItsPace() {
    var splits = RunSplits()
    let announced = run(&splits, from: 0, to: 1_100, secondsPerKm: 345)
    XCTAssertEqual(announced.map(\.kilometres), [1, 2, 3])
    XCTAssertEqual(announced.map(\.secondsPerKilometre), [345, 345, 345])
    XCTAssertEqual(announced[0].announcement, "1 kilometre at 5 minutes 45 seconds per kilometre.")
    XCTAssertEqual(announced[1].announcement, "2 kilometres at 5 minutes 45 seconds per kilometre.")
  }

  func testInterpolatesTheCrossingBetweenSparseDistanceSamples() {
    var splits = RunSplits()
    XCTAssertNil(splits.update(seconds: 290, metres: 950, plannedCueIn: nil))
    // 1 km fell halfway between the two samples, at 295 seconds.
    let split = splits.update(seconds: 300, metres: 1_050, plannedCueIn: nil)
    XCTAssertEqual(split, RunSplits.Split(kilometres: 1, secondsPerKilometre: 295))
    // The second kilometre starts at the interpolated crossing.
    _ = splits.update(seconds: 600, metres: 1_990, plannedCueIn: nil)
    let next = splits.update(seconds: 604, metres: 2_010, plannedCueIn: nil)
    XCTAssertEqual(next, RunSplits.Split(kilometres: 2, secondsPerKilometre: 307))
  }

  func testPlannedCueJustBeforeTheSplitCarriesIt() {
    var splits = RunSplits()
    _ = run(&splits, from: 0, to: 290, secondsPerKm: 300)
    // 10 seconds before 1 km.
    let split = splits.combine(seconds: 290, metres: 966.7)
    XCTAssertEqual(split?.kilometres, 1)
    XCTAssertEqual(split?.secondsPerKilometre, 300)
    // The runner hasn't reached it yet.
    XCTAssertEqual(split?.announcement, "Almost 1 kilometre at 5 minutes per kilometre.")
    // The crossing itself doesn't repeat it.
    XCTAssertEqual(run(&splits, from: 292, to: 400, secondsPerKm: 300), [])
  }

  func testRunEndingWhileASplitWaitsStillAnnouncesIt() {
    var splits = RunSplits()
    // A step ends at 310 seconds, so the 1 km split waits for it.
    XCTAssertEqual(run(&splits, from: 0, to: 304, secondsPerKm: 300) { 310 - $0 }, [])
    XCTAssertEqual(
      splits.flush(seconds: 305, metres: 1_016.7), [RunSplits.Split(kilometres: 1, secondsPerKilometre: 300)])
    XCTAssertEqual(splits.flush(seconds: 305, metres: 1_016.7), [])
    XCTAssertEqual(run(&splits, from: 306, to: 400, secondsPerKm: 300), [])
  }

  func testPlannedCueJustAfterAnUnrecordedSplitAnnouncesItAsReached() {
    var splits = RunSplits()
    _ = splits.update(seconds: 299.4, metres: 998, plannedCueIn: nil)
    let split = splits.combine(seconds: 300.3, metres: 1_001)
    XCTAssertEqual(split, RunSplits.Split(kilometres: 1, secondsPerKilometre: 300))
    XCTAssertEqual(split?.announcement, "1 kilometre at 5 minutes per kilometre.")
  }

  func testRunEndingJustAfterASplitAnnouncesIt() {
    var splits = RunSplits()
    _ = splits.update(seconds: 299.4, metres: 998, plannedCueIn: nil)
    XCTAssertEqual(
      splits.flush(seconds: 300.3, metres: 1_001), [RunSplits.Split(kilometres: 1, secondsPerKilometre: 300)])
  }

  func testRunEndingAcrossAnotherSplitKeepsTheWaitingOne() {
    var splits = RunSplits()
    _ = splits.update(seconds: 299.4, metres: 998, plannedCueIn: nil)
    // A step ends 10 seconds after 1 km, so that split waits for it.
    XCTAssertNil(splits.update(seconds: 300.3, metres: 1_001, plannedCueIn: 10))
    // The final totals cross 2 km as well.
    XCTAssertEqual(
      splits.flush(seconds: 600.3, metres: 2_001).map(\.kilometres), [1, 2])
  }

  func testPlannedCueWellBeforeTheSplitLeavesItAlone() {
    var splits = RunSplits()
    _ = run(&splits, from: 0, to: 200, secondsPerKm: 300)
    XCTAssertNil(splits.combine(seconds: 200, metres: 666.7))
    XCTAssertEqual(run(&splits, from: 202, to: 310, secondsPerKm: 300).map(\.kilometres), [1])
  }

  func testSplitWaitsForAPlannedCueExpectedSoonAfterIt() {
    var splits = RunSplits()
    // A step ends at 310 seconds, 10 seconds after the 1 km split.
    let announced = run(&splits, from: 0, to: 308, secondsPerKm: 300) { 310 - $0 }
    XCTAssertEqual(announced, [])
    let split = splits.combine(seconds: 310, metres: 1_033.3)
    XCTAssertEqual(split, RunSplits.Split(kilometres: 1, secondsPerKilometre: 300))
    XCTAssertEqual(run(&splits, from: 312, to: 400, secondsPerKm: 300), [])
  }

  func testWaitingSplitSpeaksAloneWhenThePlannedCueRunsLate() {
    var splits = RunSplits()
    // The planned cue keeps predicting 5 seconds away, as with a stalled distance step.
    let announced = run(&splits, from: 0, to: 340, secondsPerKm: 300) { _ in 5 }
    XCTAssertEqual(announced.map(\.kilometres), [1])
  }

  func testPlannedCueFarAfterTheSplitDoesNotDelayIt() {
    var splits = RunSplits()
    let announced = run(&splits, from: 0, to: 302, secondsPerKm: 300) { _ in 60 }
    XCTAssertEqual(announced.map(\.kilometres), [1])
  }

  func testDistanceJumpAnnouncesOnlyTheLatestKilometre() {
    var splits = RunSplits()
    _ = splits.update(seconds: 300, metres: 900, plannedCueIn: nil)
    let split = splits.update(seconds: 302, metres: 2_100, plannedCueIn: nil)
    XCTAssertEqual(split?.kilometres, 2)
    XCTAssertNil(splits.update(seconds: 304, metres: 2_110, plannedCueIn: nil))
  }

  func testRecoveryDoesNotRepeatEarlierSplits() throws {
    var splits = RunSplits()
    _ = run(&splits, from: 0, to: 700, secondsPerKm: 300)
    let data = try JSONEncoder().encode(splits)
    var recovered = try JSONDecoder().decode(RunSplits.self, from: data)
    XCTAssertEqual(recovered.announced, 2)
    XCTAssertEqual(run(&recovered, from: 702, to: 910, secondsPerKm: 300).map(\.kilometres), [3])

    var fresh = RunSplits(seconds: 700, metres: 2_333)
    XCTAssertEqual(fresh.announced, 2)
    XCTAssertEqual(run(&fresh, from: 702, to: 910, secondsPerKm: 300).map(\.kilometres), [3])
  }

  func testEstimatesTimeToCoverDistanceFromTheCurrentPace() throws {
    var splits = RunSplits()
    XCTAssertNil(splits.secondsToCover(100, seconds: 10, metres: 30))
    _ = run(&splits, from: 0, to: 120, secondsPerKm: 300)
    let estimate = try XCTUnwrap(splits.secondsToCover(100, seconds: 120, metres: 400))
    XCTAssertEqual(estimate, 30, accuracy: 0.5)
  }

  func testEstimatesTheNextPlannedCue() throws {
    var splits = RunSplits()
    _ = run(&splits, from: 0, to: 120, secondsPerKm: 300)
    let timed = RunPlan.Step(name: "Warm up", metric: .time, target: 150, pace: nil)
    let distance = RunPlan.Step(name: "Easy", metric: .distance, target: 500, pace: nil)
    var progress = RunProgress()
    progress.beginRecording(at: Date(timeIntervalSince1970: 0))
    let timedEstimate = splits.plannedCueIn(step: timed, progress: progress, halfway: nil, seconds: 120, metres: 400)
    XCTAssertEqual(try XCTUnwrap(timedEstimate), 30, accuracy: 0.5)
    // 100 m of a 500 m step remain, 30 seconds at 5 minutes per kilometre.
    let distanceEstimate = splits.plannedCueIn(step: distance, progress: progress, halfway: nil, seconds: 120, metres: 400)
    XCTAssertEqual(try XCTUnwrap(distanceEstimate), 30, accuracy: 0.5)

    var halfway = HalfwayTracking(goalMetres: 900, start: Date(timeIntervalSince1970: 0))
    XCTAssertTrue(halfway.confirmLeg(0))
    // The turnaround at 450 m comes before the step ends.
    let halfwayEstimate = splits.plannedCueIn(step: timed, progress: progress, halfway: halfway, seconds: 120, metres: 400)
    XCTAssertEqual(try XCTUnwrap(halfwayEstimate), 15, accuracy: 0.5)
    XCTAssertNil(splits.plannedCueIn(step: nil, progress: progress, halfway: nil, seconds: 120, metres: 400))
  }

  func testHalfwayEstimateAllowsForDetours() throws {
    var splits = RunSplits()
    _ = run(&splits, from: 0, to: 1_485, secondsPerKm: 300)
    var halfway = HalfwayTracking(goalMetres: 10_000, start: Date(timeIntervalSince1970: 0))
    XCTAssertTrue(halfway.confirmLeg(0))
    // A detour, then back on the route.
    halfway.togglePause(at: Date(timeIntervalSince1970: 1_000))
    XCTAssertTrue(halfway.confirmLeg(1))
    halfway.togglePause(at: Date(timeIntervalSince1970: 1_030))
    XCTAssertTrue(halfway.confirmLeg(2))
    // 4,850 m on the route and a 100 m detour: the turnaround comes at 5,050 m.
    let legs: [HalfwayTracking.LegDistance] = [
      .init(number: 0, metres: 4_850), .init(number: 1, metres: 100), .init(number: 2, metres: 0),
    ]
    XCTAssertEqual(halfway.turnaroundMetres(legs: legs), 5_050)
    let estimate = splits.plannedCueIn(
      step: nil, progress: RunProgress(), halfway: halfway, legs: legs, seconds: 1_485, metres: 4_950)
    XCTAssertEqual(try XCTUnwrap(estimate), 30, accuracy: 0.5)
    // HealthKit's leg totals can trail the workout total: a turnaround reached but not
    // yet confirmed is due now, so a split waiting for it keeps waiting.
    let reached = splits.plannedCueIn(
      step: nil, progress: RunProgress(), halfway: halfway, legs: legs, seconds: 1_515, metres: 5_050)
    XCTAssertEqual(reached, 0)
  }

  func testPlanKeepsTheWatchSilentOnlyWhenAsked() throws {
    func plan(_ extra: String) throws -> RunPlan {
      let json = """
        {"scope":"s","day":"2026-12-04","expiresAt":0,"run":{"name":"Easy","steps":[]}\(extra)}
        """
      return try JSONDecoder().decode(RunPlan.self, from: Data(json.utf8))
    }
    XCTAssertTrue(try plan("").speaksOnWatch)
    XCTAssertTrue(try plan(",\"watchSpeech\":true").speaksOnWatch)
    XCTAssertFalse(try plan(",\"watchSpeech\":false").speaksOnWatch)
  }

  func testSpokenPaceUnderOneMinute() {
    XCTAssertEqual(RunPlan.Step.spokenPace(45), "45 seconds")
    XCTAssertEqual(RunPlan.Step.spokenPace(300), "5 minutes")
    XCTAssertEqual(RunPlan.Step.spokenPace(361), "6 minutes 1 second")
  }
}

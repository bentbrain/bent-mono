import Foundation
import XCTest

@testable import FitnessRunProgress

final class RunSegmentsTests: XCTestCase {
  private let start = Date(timeIntervalSince1970: 1_000)

  func testRecordsEveryPerformedStepAndKeepsATurnaroundDetourWithinItsStep() {
    var progress = RunProgress()
    progress.beginRecording(at: start)
    progress.advance(at: start.addingTimeInterval(60), seconds: 60, metres: 180, ending: .targetReached)

    var halfway = HalfwayTracking(goalMetres: 5_000, start: start)
    XCTAssertTrue(halfway.confirmLeg(0))
    halfway.togglePause(at: start.addingTimeInterval(75))
    XCTAssertTrue(halfway.confirmLeg(1))
    halfway.togglePause(at: start.addingTimeInterval(95))
    XCTAssertTrue(halfway.confirmLeg(2))
    progress.advance(at: start.addingTimeInterval(120), seconds: 110, metres: 400, ending: .runnerAdvanced)

    progress.endStep(at: start.addingTimeInterval(150), seconds: 140, metres: 500, ending: .runEnded)

    XCTAssertEqual(progress.segments.map(\.index), [0, 1, 2])
    XCTAssertEqual(progress.segments.map(\.seconds), [60, 50, 30])
    XCTAssertEqual(progress.segments.map(\.metres), [180, 220, 100])
    XCTAssertEqual(progress.segments.map(\.ending), [.targetReached, .runnerAdvanced, .runEnded])
    XCTAssertEqual(progress.segments[1].interval, DateInterval(
      start: start.addingTimeInterval(60), end: start.addingTimeInterval(120)))
  }

  func testWorkoutRecoveryKeepsOriginalStepStartAndDoesNotCloseItTwice() throws {
    var progress = RunProgress()
    progress.beginRecording(at: start)
    progress.advance(at: start.addingTimeInterval(60), seconds: 60, metres: 180, ending: .targetReached)
    let data = try JSONEncoder().encode(progress)
    var recovered = try JSONDecoder().decode(RunProgress.self, from: data)
    recovered.beginRecording(at: start.addingTimeInterval(100), seconds: 100, metres: 380)
    recovered.endStep(at: start.addingTimeInterval(120), seconds: 110, metres: 410, ending: .runEnded)

    let final = try XCTUnwrap(recovered.segments.last)
    XCTAssertEqual(final.interval.start, start.addingTimeInterval(60))
    XCTAssertEqual(final.seconds, 50)
    XCTAssertEqual(final.metres, 230)

    recovered.beginRecording(at: start.addingTimeInterval(120), seconds: 110, metres: 410)
    recovered.endStep(at: start.addingTimeInterval(150), seconds: 140, metres: 510, ending: .runEnded)
    XCTAssertEqual(recovered.segments.count, 2)
  }

  func testAnUnperformedStepDoesNotProduceASegment() {
    var progress = RunProgress()
    progress.beginRecording(at: start)
    progress.advance(at: start, seconds: 0, metres: 0, ending: .runnerAdvanced)
    progress.endStep(at: start.addingTimeInterval(30), seconds: 0, metres: 0, ending: .runEnded)
    XCTAssertTrue(progress.segments.isEmpty)
  }
}

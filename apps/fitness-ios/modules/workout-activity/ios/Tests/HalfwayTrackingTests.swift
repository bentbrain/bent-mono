import Foundation
import XCTest

@testable import FitnessRunProgress

final class HalfwayTrackingTests: XCTestCase {
  private let start = Date(timeIntervalSince1970: 1_000)

  private func at(_ seconds: TimeInterval) -> Date { start.addingTimeInterval(seconds) }

  private func sample(_ from: TimeInterval, _ to: TimeInterval, metres: Double) -> RunDistanceSample {
    .init(id: UUID(), start: at(from), end: at(to), metres: metres)
  }

  func testDetourCountsOnceTowardTotal() {
    var tracker = HalfwayTracking(goalMetres: 5_000, start: start)
    tracker.observe([sample(0, 500, metres: 1_900)], deleted: [])
    tracker.togglePause(at: at(500))
    tracker.observe([sample(500, 800, metres: 1_000)], deleted: [])
    XCTAssertEqual(tracker.turnaround(at: .init(date: at(800), elapsed: 800, metres: 2_900)), .ahead)
    tracker.togglePause(at: at(800))

    tracker.observe([sample(800, 825, metres: 100)], deleted: [])
    let turnaround = HalfwayTracking.WorkoutReading(date: at(825), elapsed: 825, metres: 3_000)
    XCTAssertEqual(tracker.turnaround(at: turnaround), .reached)
    tracker.markAnnounced()
    XCTAssertEqual(tracker.turnaround(at: turnaround), .ahead)
  }

  func testNewMainRouteSamplesCannotSettleMissingDetour() {
    var tracker = HalfwayTracking(goalMetres: 5_000, start: start)
    tracker.observe([sample(0, 500, metres: 1_900)], deleted: [])
    tracker.togglePause(at: at(500))
    tracker.togglePause(at: at(800))
    tracker.observe([sample(800, 980, metres: 600)], deleted: [])

    let reading = HalfwayTracking.WorkoutReading(date: at(980), elapsed: 980, metres: 3_500)
    XCTAssertEqual(tracker.turnaround(at: reading), .awaitingDistance)
    tracker.observe([sample(980, 1_250, metres: 1_000)], deleted: [])
    XCTAssertEqual(tracker.turnaround(at: reading), .awaitingDistance)

    tracker.observe([sample(500, 800, metres: 1_000)], deleted: [])
    XCTAssertEqual(tracker.turnaround(at: reading), .reached)
  }

  func testRecoveryUsesPauseTimestampAndReclassifiesPreviouslyObservedDistance() throws {
    var tracker = HalfwayTracking(goalMetres: 5_000, start: start)
    let firstLeg = sample(0, 600, metres: 2_400)
    tracker.observe([firstLeg, sample(600, 620, metres: 100)], deleted: [])
    let checkpoint = try JSONEncoder().encode(tracker)
    var recovered = try JSONDecoder().decode(HalfwayTracking.self, from: checkpoint)

    let reading = HalfwayTracking.WorkoutReading(date: at(640), elapsed: 620, metres: 2_500)
    XCTAssertEqual(recovered.turnaround(at: reading), .ahead, "Wait for the missing pause events")
    recovered.recordWorkoutPauses([.init(date: at(620), paused: false), .init(date: at(600), paused: true)])
    recovered.observe([firstLeg], deleted: [])
    XCTAssertEqual(recovered.turnaround(at: reading), .ahead, "Exclude movement while the workout was paused")
    recovered.observe([sample(620, 640, metres: 100)], deleted: [])
    XCTAssertEqual(recovered.turnaround(at: reading), .reached)
  }

  func testAStationaryDetourDoesNotDelayTheTurnaround() {
    var tracker = HalfwayTracking(goalMetres: 5_000, start: start)
    tracker.togglePause(at: at(500))
    tracker.togglePause(at: at(520))
    tracker.observe([sample(0, 500, metres: 2_000), sample(520, 650, metres: 500)], deleted: [])
    XCTAssertEqual(tracker.turnaround(at: .init(date: at(650), elapsed: 650, metres: 2_500)), .reached)
  }

  func testSampleSpanningBothTypesOfPauseIsSplitByTimestamp() {
    var tracker = HalfwayTracking(goalMetres: 1_000, start: start)
    tracker.togglePause(at: at(10))
    tracker.togglePause(at: at(20))
    tracker.observe([sample(0, 6, metres: 420), sample(6, 22, metres: 160)], deleted: [])
    tracker.recordWorkoutPauses([.init(date: at(12), paused: true), .init(date: at(18), paused: false)])

    // 60 m main route, 40 m detour and 60 m while the workout was paused.
    let reading = HalfwayTracking.WorkoutReading(date: at(22), elapsed: 16, metres: 520)
    XCTAssertEqual(tracker.turnaround(at: reading), .reached)
  }
}

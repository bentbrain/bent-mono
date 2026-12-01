import Foundation
import XCTest

@testable import FitnessRunProgress

final class HalfwayTrackingTests: XCTestCase {
  private let start = Date(timeIntervalSince1970: 1_000)

  private func trackingAfterDetour() -> HalfwayTracking {
    var tracking = HalfwayTracking(goalMetres: 5_000, start: start)
    XCTAssertTrue(tracking.confirmLeg(0))
    tracking.togglePause(at: start.addingTimeInterval(500))
    XCTAssertTrue(tracking.confirmLeg(1))
    tracking.togglePause(at: start.addingTimeInterval(800))
    XCTAssertTrue(tracking.confirmLeg(2))
    return tracking
  }

  func testDetourCountsOnceTowardTotal() {
    var tracking = trackingAfterDetour()
    let outbound = HalfwayTracking.LegDistance(number: 0, metres: 1_900)
    let detour = HalfwayTracking.LegDistance(number: 1, metres: 1_000)
    XCTAssertFalse(tracking.hasReachedTurnaround(workoutMetres: 2_999, legs: [outbound, detour, .init(number: 2, metres: 99)]))
    let legs = [outbound, detour, .init(number: 2, metres: 100)]
    XCTAssertTrue(tracking.hasReachedTurnaround(workoutMetres: 3_000, legs: legs))
    tracking.markAnnounced()
    XCTAssertFalse(tracking.hasReachedTurnaround(workoutMetres: 3_000, legs: legs))
  }

  func testNewMainRouteDistanceCannotCoverAnUnreportedDetour() {
    let tracking = trackingAfterDetour()
    let outbound = HalfwayTracking.LegDistance(number: 0, metres: 1_900)
    let resumed = HalfwayTracking.LegDistance(number: 2, metres: 600)
    XCTAssertFalse(tracking.hasReachedTurnaround(workoutMetres: 3_500, legs: [outbound, resumed]))
    let incomplete = [outbound, .init(number: 1, metres: 0), resumed]
    XCTAssertFalse(tracking.hasReachedTurnaround(workoutMetres: 3_500, legs: incomplete))

    // HealthKit has now attributed the full aggregate to the two activities.
    let complete = [outbound, .init(number: 1, metres: 1_000), resumed]
    XCTAssertTrue(tracking.hasReachedTurnaround(workoutMetres: 3_500, legs: complete))
  }

  func testStationaryDetourCountsAsZeroWhenAllWorkoutDistanceIsAttributed() {
    let tracking = trackingAfterDetour()
    let legs: [HalfwayTracking.LegDistance] = [
      .init(number: 0, metres: 2_000),
      .init(number: 1, metres: 0),
      .init(number: 2, metres: 500),
    ]
    XCTAssertTrue(tracking.hasReachedTurnaround(workoutMetres: 2_500, legs: legs))
  }

  func testRetryCanSplitOneDetourAcrossTwoActivities() {
    let tracking = trackingAfterDetour()
    let legs: [HalfwayTracking.LegDistance] = [
      .init(number: 0, metres: 1_900),
      .init(number: 1, metres: 100),
      .init(number: 1, metres: 900),
      .init(number: 2, metres: 100),
    ]
    XCTAssertTrue(tracking.hasReachedTurnaround(workoutMetres: 3_000, legs: legs))
  }

  func testRecoveryPreservesPendingDetourUntilHealthKitConfirmsItsLeg() throws {
    var tracking = HalfwayTracking(goalMetres: 5_000, start: start)
    XCTAssertTrue(tracking.confirmLeg(0))
    let detourStart = start.addingTimeInterval(600)
    tracking.togglePause(at: detourStart)
    let checkpoint = try JSONEncoder().encode(tracking)
    var recovered = try JSONDecoder().decode(HalfwayTracking.self, from: checkpoint)

    XCTAssertTrue(recovered.paused)
    XCTAssertEqual(recovered.pendingLeg?.date, detourStart)
    XCTAssertFalse(recovered.confirmLeg(0))
    XCTAssertFalse(recovered.hasReachedTurnaround(workoutMetres: 2_500, legs: [.init(number: 0, metres: 2_500)]))
    XCTAssertTrue(recovered.confirmLeg(1))
    XCTAssertTrue(recovered.paused)
    XCTAssertNil(recovered.pendingLeg)
  }

  func testRecoveryPreservesAnAlreadyAnnouncedCue() throws {
    var tracking = HalfwayTracking(goalMetres: 5_000, start: start)
    XCTAssertTrue(tracking.confirmLeg(0))
    let legs: [HalfwayTracking.LegDistance] = [.init(number: 0, metres: 2_500)]
    XCTAssertTrue(tracking.hasReachedTurnaround(workoutMetres: 2_500, legs: legs))
    tracking.markAnnounced()
    let checkpoint = try JSONEncoder().encode(tracking)
    let recovered = try JSONDecoder().decode(HalfwayTracking.self, from: checkpoint)
    XCTAssertFalse(recovered.hasReachedTurnaround(workoutMetres: 2_500, legs: legs))
  }
}

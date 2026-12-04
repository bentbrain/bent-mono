import XCTest

@testable import FitnessRunProgress

final class RunEffortTests: XCTestCase {
  func testBandsCoverEachScoreOnceInOrder() {
    let scores = RunEffort.Band.allCases.flatMap(\.levels).map(\.score)
    XCTAssertEqual(scores, Array(1...10))
  }

  func testBandsMatchAppleFitness() {
    XCTAssertEqual(RunEffort.Band.easy.range, "1–3")
    XCTAssertEqual(RunEffort.Band.moderate.range, "4–6")
    XCTAssertEqual(RunEffort.Band.hard.range, "7–10")
  }

  func testLabelsAreDistinct() {
    let labels = RunEffort.Band.allCases.flatMap(\.levels).map(\.label)
    XCTAssertEqual(Set(labels).count, labels.count)
  }
}

final class PendingEffortTests: XCTestCase {
  func testAsksForTwelveHoursAfterTheRun() {
    let end = Date(timeIntervalSince1970: 1_000_000)
    let pending = PendingEffort(start: end.addingTimeInterval(-1_800), end: end)
    XCTAssertTrue(pending.isCurrent(at: end))
    XCTAssertTrue(pending.isCurrent(at: end.addingTimeInterval(11 * 3600)))
    XCTAssertFalse(pending.isCurrent(at: end.addingTimeInterval(12 * 3600)))
    XCTAssertFalse(pending.isCurrent(at: end.addingTimeInterval(-3_600)))
  }

  func testSurvivesTheAppClosingUntilCleared() throws {
    let defaults = try XCTUnwrap(UserDefaults(suiteName: "PendingEffortTests"))
    defer { defaults.removePersistentDomain(forName: "PendingEffortTests") }
    let pending = PendingEffort(start: Date(timeIntervalSince1970: 100), end: Date(timeIntervalSince1970: 1_900))
    pending.save(to: defaults)
    XCTAssertEqual(PendingEffort.load(from: defaults), pending)
    PendingEffort.clear(from: defaults)
    XCTAssertNil(PendingEffort.load(from: defaults))
  }
}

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

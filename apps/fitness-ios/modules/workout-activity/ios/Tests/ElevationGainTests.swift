import Foundation
import XCTest

@testable import FitnessRunProgress

final class ElevationGainTests: XCTestCase {
  func testCountsClimbsAndIgnoresDescents() {
    var gain = ElevationGain()
    for altitude in [0.0, 2, 5, 10, 4, 1, 3, 8] { gain.record(altitude) }
    // 0 → 10 climbs 10 m, then 1 → 8 climbs 7 m.
    XCTAssertEqual(gain.ascended, 17, accuracy: 0.001)
  }

  func testIgnoresPressureNoiseOnFlatGround() {
    var gain = ElevationGain()
    for index in 0..<200 { gain.record(index.isMultiple(of: 2) ? 0.6 : -0.6) }
    XCTAssertEqual(gain.ascended, 0)
  }

  func testCountsAGentleClimbOnceItPassesTheThreshold() {
    var gain = ElevationGain()
    for step in 0...10 { gain.record(Double(step) * 0.4) }
    // 1.6 m and 3.2 m pass the threshold; the last 0.8 m waits for more climbing.
    XCTAssertEqual(gain.ascended, 3.2, accuracy: 0.001)
  }

  func testRestartKeepsTheTotalAndTakesANewBaseline() throws {
    var gain = ElevationGain()
    gain.record(0)
    gain.record(6)
    let data = try JSONEncoder().encode(gain)
    var recovered = try JSONDecoder().decode(ElevationGain.self, from: data)
    recovered.restart()
    // Relative altitude starts from zero again after a pause.
    recovered.record(0)
    recovered.record(4)
    XCTAssertEqual(recovered.ascended, 10, accuracy: 0.001)
  }
}

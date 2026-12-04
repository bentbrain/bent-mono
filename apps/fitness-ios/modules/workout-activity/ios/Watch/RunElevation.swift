import Foundation

/// Totals the height climbed from barometric altitude readings. A rise counts once
/// it reaches `threshold` metres above the lowest reading since the last counted climb,
/// so pressure noise on flat ground doesn't add up.
struct ElevationGain: Codable {
  static let threshold = 1.5

  private(set) var ascended = 0.0
  private var reference: Double?

  mutating func record(_ altitude: Double) {
    guard let reference else {
      self.reference = altitude
      return
    }
    if altitude < reference {
      self.reference = altitude
    } else if altitude - reference >= Self.threshold {
      ascended += altitude - reference
      self.reference = altitude
    }
  }

  /// Relative altitude starts again from zero after a pause or recovery.
  mutating func restart() {
    reference = nil
  }
}

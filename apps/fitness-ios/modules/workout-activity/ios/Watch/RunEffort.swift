import Foundation

/// Apple's workout effort scale, chosen in two taps at the end of a run: a band, then a score.
/// The bands match how Apple Fitness groups the scores.
enum RunEffort {
  struct Level: Equatable, Identifiable {
    let score: Int
    let label: String

    var id: Int { score }
  }

  enum Band: String, CaseIterable, Identifiable {
    case easy = "Easy"
    case moderate = "Moderate"
    case hard = "Hard"

    var id: String { rawValue }

    var levels: [Level] {
      switch self {
      case .easy:
        [Level(score: 1, label: "Very easy"), Level(score: 2, label: "Easy"), Level(score: 3, label: "Somewhat easy")]
      case .moderate:
        [Level(score: 4, label: "Steady"), Level(score: 5, label: "Moderate"), Level(score: 6, label: "Somewhat hard")]
      case .hard:
        [
          Level(score: 7, label: "Hard"), Level(score: 8, label: "Very hard"),
          Level(score: 9, label: "Near max"), Level(score: 10, label: "All out"),
        ]
      }
    }

    /// The scores in this band, such as "1–3".
    var range: String {
      "\(levels.first?.score ?? 0)–\(levels.last?.score ?? 0)"
    }
  }
}

/// A saved run still waiting for its effort score. It outlasts the app closing, and
/// Apple Health finds the workout by its dates once the Watch is unlocked.
struct PendingEffort: Codable, Equatable {
  static let key = "pendingRunEffort"
  /// Seconds after a run ends that the Watch still asks about it.
  static let lifetime: TimeInterval = 12 * 3600

  let start: Date
  let end: Date

  func isCurrent(at now: Date = .now) -> Bool {
    now >= start && now.timeIntervalSince(end) < Self.lifetime
  }

  static func load(from defaults: UserDefaults = .standard) -> PendingEffort? {
    defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(PendingEffort.self, from: $0) }
  }

  func save(to defaults: UserDefaults = .standard) {
    if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
  }

  static func clear(from defaults: UserDefaults = .standard) {
    defaults.removeObject(forKey: key)
  }
}

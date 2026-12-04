import CoreLocation
import HealthKit
import WeatherKit

/// The weather where a run started, saved with the workout as Apple Workout saves it.
struct RunWeatherReading: Codable, Equatable {
  let celsius: Double
  /// Relative humidity from 0 to 100, the range Apple Workout saves.
  let humidityPercent: Double
  /// An `HKWeatherCondition` raw value.
  let condition: Int?

  init(celsius: Double, humidityPercent: Double, condition: HKWeatherCondition?) {
    self.celsius = celsius
    self.humidityPercent = humidityPercent
    self.condition = condition?.rawValue
  }

  init(_ weather: CurrentWeather) {
    self.init(
      celsius: weather.temperature.converted(to: .celsius).value,
      humidityPercent: (weather.humidity * 100).rounded(),
      condition: Self.healthCondition(weather.condition)
    )
  }

  var metadata: [String: Any] {
    var metadata: [String: Any] = [
      HKMetadataKeyWeatherTemperature: HKQuantity(unit: .degreeCelsius(), doubleValue: celsius),
      HKMetadataKeyWeatherHumidity: HKQuantity(unit: .percent(), doubleValue: humidityPercent),
    ]
    if let condition { metadata[HKMetadataKeyWeatherCondition] = condition }
    return metadata
  }

  /// The Apple Health condition closest to a WeatherKit condition. Conditions that
  /// describe only the temperature, such as hot or frigid, have none.
  static func healthCondition(_ condition: WeatherCondition) -> HKWeatherCondition? {
    healthConditions[condition]
  }

  private static let healthConditions: [WeatherCondition: HKWeatherCondition] = [
    .clear: .clear, .mostlyClear: .fair, .partlyCloudy: .partlyCloudy, .mostlyCloudy: .mostlyCloudy,
    .cloudy: .cloudy, .foggy: .foggy, .haze: .haze, .smoky: .smoky, .breezy: .windy, .windy: .windy,
    .blowingDust: .dust, .drizzle: .drizzle, .sunShowers: .scatteredShowers, .rain: .showers,
    .heavyRain: .showers, .isolatedThunderstorms: .thunderstorms, .scatteredThunderstorms: .thunderstorms,
    .thunderstorms: .thunderstorms, .strongStorms: .thunderstorms, .tropicalStorm: .tropicalStorm,
    .hurricane: .hurricane, .flurries: .snow, .sunFlurries: .snow, .snow: .snow, .heavySnow: .snow,
    .blowingSnow: .snow, .blizzard: .snow, .sleet: .sleet, .freezingDrizzle: .freezingDrizzle,
    .freezingRain: .freezingRain, .hail: .hail, .wintryMix: .mixedRainAndSnow,
  ]
}

/// Asks WeatherKit for the current weather once the run has a location.
@MainActor
final class RunWeather {
  /// Seconds between attempts while WeatherKit can't answer.
  static let retrySeconds = 60.0
  /// Attempts during the run. One more follows when the run ends.
  static let maximumAttempts = 5
  /// Seconds the final attempt can hold up saving the run.
  static let finalWaitSeconds = 5.0

  private(set) var reading: RunWeatherReading?
  private var lastAttempt: Date?
  private var attempts = 0
  private var request: Task<Void, Never>?
  private let didRead: () -> Void

  init(reading: RunWeatherReading? = nil, didRead: @escaping () -> Void = {}) {
    self.reading = reading
    self.didRead = didRead
  }

  var metadata: [String: Any] { reading?.metadata ?? [:] }

  func update(near location: CLLocation?, now: Date = .now) {
    guard reading == nil, request == nil, attempts < Self.maximumAttempts, let location else { return }
    if let lastAttempt, now.timeIntervalSince(lastAttempt) < Self.retrySeconds { return }
    lastAttempt = now
    attempts += 1
    ask(at: location)
  }

  /// Asks once more as the run ends, even after the attempts during the run have
  /// run out, and waits a few seconds for an answer.
  func finish(near location: CLLocation?) async {
    guard reading == nil else { return }
    if request == nil, let location { ask(at: location) }
    guard let pending = request else { return }
    let wait = Self.finalWaitSeconds
    await withTaskGroup(of: Void.self) { group in
      group.addTask { await pending.value }
      group.addTask { try? await Task.sleep(for: .seconds(wait)) }
      await group.next()
      group.cancelAll()
    }
    cancel()
  }

  private func ask(at location: CLLocation) {
    request = Task { [weak self] in
      let current = try? await WeatherService.shared.weather(for: location, including: .current)
      guard let self else { return }
      self.request = nil
      guard let current, !Task.isCancelled else { return }
      self.reading = RunWeatherReading(current)
      self.didRead()
    }
  }

  func cancel() {
    request?.cancel()
    request = nil
  }
}

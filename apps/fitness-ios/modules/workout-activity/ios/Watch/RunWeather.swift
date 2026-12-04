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

/// The weather and where the run started, kept in the run checkpoint.
struct RunWeatherState: Codable, Equatable {
  var reading: RunWeatherReading?
  var latitude: Double?
  var longitude: Double?
}

/// Asks WeatherKit for the weather where the run started.
@MainActor
final class RunWeather {
  /// Seconds between attempts while WeatherKit can't answer.
  static let retrySeconds = 60.0
  /// Attempts during the run. One more follows when the run ends.
  static let maximumAttempts = 5
  /// Seconds the final attempt can hold up saving the run.
  static let finalWaitSeconds = 5.0

  private(set) var state: RunWeatherState
  private var lastAttempt: Date?
  private var attempts = 0
  private var request: Task<Void, Never>?
  private var waiter: CheckedContinuation<Void, Never>?
  private let didChange: () -> Void

  init(state: RunWeatherState = RunWeatherState(), didChange: @escaping () -> Void = {}) {
    self.state = state
    self.didChange = didChange
  }

  var reading: RunWeatherReading? { state.reading }
  var metadata: [String: Any] { state.reading?.metadata ?? [:] }

  /// The run's first recorded location. Retries ask about the start, not where the runner is now.
  private var origin: CLLocation? {
    guard let latitude = state.latitude, let longitude = state.longitude else { return nil }
    return CLLocation(latitude: latitude, longitude: longitude)
  }

  func update(near location: CLLocation?, now: Date = .now) {
    remember(location)
    guard state.reading == nil, request == nil, attempts < Self.maximumAttempts, let origin else { return }
    if let lastAttempt, now.timeIntervalSince(lastAttempt) < Self.retrySeconds { return }
    lastAttempt = now
    attempts += 1
    ask(at: origin)
  }

  /// Asks once more as the run ends, even after the attempts during the run have
  /// run out, and waits up to `finalWaitSeconds` for an answer.
  func finish(near location: CLLocation?) async {
    remember(location)
    guard state.reading == nil else { return }
    if request == nil, let origin { ask(at: origin) }
    guard request != nil else { return }
    let wait = Self.finalWaitSeconds
    var timer: Task<Void, Never>?
    await withCheckedContinuation { continuation in
      waiter = continuation
      timer = Task { [weak self] in
        try? await Task.sleep(for: .seconds(wait))
        guard !Task.isCancelled else { return }
        self?.cancel()
      }
    }
    timer?.cancel()
    // An answer after the deadline is ignored.
    cancel()
  }

  func cancel() {
    request?.cancel()
    request = nil
    wake()
  }

  private func remember(_ location: CLLocation?) {
    guard state.latitude == nil, let location else { return }
    state.latitude = location.coordinate.latitude
    state.longitude = location.coordinate.longitude
    didChange()
  }

  private func ask(at location: CLLocation) {
    request = Task { [weak self] in
      let current = try? await WeatherService.shared.weather(for: location, including: .current)
      guard let self, !Task.isCancelled else { return }
      self.request = nil
      if let current {
        self.state.reading = RunWeatherReading(current)
        self.didChange()
      }
      self.wake()
    }
  }

  private func wake() {
    waiter?.resume()
    waiter = nil
  }
}

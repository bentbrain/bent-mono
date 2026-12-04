import CoreLocation
import HealthKit
import WeatherKit
import XCTest

@testable import FitnessRunProgress

final class RunWeatherTests: XCTestCase {
  func testSavesTemperatureHumidityAndCondition() throws {
    let reading = RunWeatherReading(celsius: 18.5, humidityPercent: 62, condition: .partlyCloudy)
    let metadata = reading.metadata
    let temperature = try XCTUnwrap(metadata[HKMetadataKeyWeatherTemperature] as? HKQuantity)
    XCTAssertEqual(temperature.doubleValue(for: .degreeCelsius()), 18.5, accuracy: 0.001)
    let humidity = try XCTUnwrap(metadata[HKMetadataKeyWeatherHumidity] as? HKQuantity)
    XCTAssertEqual(humidity.doubleValue(for: .percent()), 62, accuracy: 0.001)
    XCTAssertEqual(metadata[HKMetadataKeyWeatherCondition] as? Int, HKWeatherCondition.partlyCloudy.rawValue)
  }

  func testLeavesOutAConditionHealthCantShow() {
    let reading = RunWeatherReading(celsius: 38, humidityPercent: 20, condition: RunWeatherReading.healthCondition(.hot))
    XCTAssertNil(reading.metadata[HKMetadataKeyWeatherCondition])
    XCTAssertEqual(reading.metadata.count, 2)
  }

  func testMapsWeatherKitConditions() {
    XCTAssertEqual(RunWeatherReading.healthCondition(.mostlyClear), .fair)
    XCTAssertEqual(RunWeatherReading.healthCondition(.heavyRain), .showers)
    XCTAssertEqual(RunWeatherReading.healthCondition(.scatteredThunderstorms), .thunderstorms)
    XCTAssertEqual(RunWeatherReading.healthCondition(.blizzard), .snow)
    XCTAssertNil(RunWeatherReading.healthCondition(.frigid))
  }

  func testReadingAndStartSurviveACheckpoint() throws {
    let reading = RunWeatherReading(celsius: 4, humidityPercent: 90, condition: .foggy)
    let state = RunWeatherState(reading: reading, latitude: -27.47, longitude: 153.02)
    let data = try JSONEncoder().encode(state)
    XCTAssertEqual(try JSONDecoder().decode(RunWeatherState.self, from: data), state)
  }

  @MainActor
  func testKeepsTheFirstLocationAndSavesItOnce() {
    var saves = 0
    let weather = RunWeather(state: RunWeatherState(reading: RunWeatherReading(
      celsius: 20, humidityPercent: 50, condition: .clear))) { saves += 1 }
    weather.update(near: CLLocation(latitude: -27.47, longitude: 153.02))
    weather.update(near: CLLocation(latitude: -27.50, longitude: 153.10))
    XCTAssertEqual(weather.state.latitude, -27.47)
    XCTAssertEqual(weather.state.longitude, 153.02)
    XCTAssertEqual(saves, 1)
  }

  @MainActor
  func testFinishReturnsAtOnceWithAReading() async {
    let reading = RunWeatherReading(celsius: 20, humidityPercent: 50, condition: .clear)
    let weather = RunWeather(state: RunWeatherState(reading: reading))
    await weather.finish(near: CLLocation(latitude: -27.47, longitude: 153.02))
    XCTAssertEqual(weather.reading, reading)
  }
}

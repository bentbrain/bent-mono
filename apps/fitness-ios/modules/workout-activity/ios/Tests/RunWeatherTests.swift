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

  func testReadingSurvivesACheckpoint() throws {
    let reading = RunWeatherReading(celsius: 4, humidityPercent: 90, condition: .foggy)
    let data = try JSONEncoder().encode(reading)
    XCTAssertEqual(try JSONDecoder().decode(RunWeatherReading.self, from: data), reading)
  }
}

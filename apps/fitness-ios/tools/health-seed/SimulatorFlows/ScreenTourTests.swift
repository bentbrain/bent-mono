import UIKit
import XCTest

/// Signs in to a development build through the local harness and captures
/// each screen of the app. `FITNESS_SIM_ORIGIN` names the harness and
/// `FITNESS_TOUR_DIR` the folder for the PNGs; without them the tour is
/// skipped. Seed the harness with `POST /__seed` first for a full account.
@MainActor
final class ScreenTourTests: XCTestCase {
  private var folder: URL!
  private var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = true
    let environment = ProcessInfo.processInfo.environment
    guard environment["FITNESS_SIM_ORIGIN"] != nil, let dir = environment["FITNESS_TOUR_DIR"] else {
      throw XCTSkip("Set FITNESS_SIM_ORIGIN and FITNESS_TOUR_DIR to capture the screen tour.")
    }
    folder = URL(fileURLWithPath: dir, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    app = XCUIApplication(bundleIdentifier: "build.bent.fitness.dev")
  }

  private func capture(_ name: String) {
    sleep(1)
    let shot = app.screenshot()
    try? shot.pngRepresentation.write(to: folder.appendingPathComponent("\(name).png"))
    let attachment = XCTAttachment(screenshot: shot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  private func element(_ id: String) -> XCUIElement {
    app.descendants(matching: .any)[id].firstMatch
  }

  @discardableResult
  private func assertHeaderHasNoKet(
    control identifier: String, file: StaticString = #filePath, line: UInt = #line
  ) -> XCUIElement {
    let header = app.navigationBars.containing(.any, identifier: identifier).firstMatch
    let control = header.descendants(matching: .any)[identifier].firstMatch
    XCTAssertTrue(
      control.waitForExistence(timeout: 5),
      "The \(identifier) control is missing from the navigation bar.",
      file: file,
      line: line
    )
    let art = header.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier BEGINSWITH %@", "ket-")).firstMatch
    XCTAssertFalse(art.exists, "Ket appears in the navigation bar.", file: file, line: line)
    return control
  }

  /// Taps the element with this test ID or label, if it appears.
  @discardableResult
  private func tap(_ id: String, timeout: TimeInterval = 5) -> Bool {
    let target = element(id)
    guard target.waitForExistence(timeout: timeout) else { return false }
    if !target.isHittable { app.swipeUp() }
    target.tap()
    sleep(1)
    return true
  }

  /// Taps a chart right of its middle, so the popover for the point there
  /// shows, checks that the chart's value now reads that point, and
  /// captures the screen. `id` is a test ID or its prefix.
  private func captureChart(_ id: String, _ name: String) {
    let chart = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", id)).firstMatch
    guard chart.waitForExistence(timeout: 5) else {
      XCTFail("The chart \(id) is missing.")
      return
    }
    reveal(chart)
    let before = chart.value as? String ?? ""
    chart.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)).tap()
    let selected = NSPredicate(format: "value != %@ AND value != ''", before)
    let read = XCTNSPredicateExpectation(predicate: selected, object: chart)
    XCTAssertEqual(XCTWaiter().wait(for: [read], timeout: 3), .completed, "Tapping \(id) selected no point.")
    capture(name)
  }

  /// Scrolls to a section that shows only for some accounts and captures it when it is there.
  private func captureSection(_ id: String, _ name: String) {
    let section = element(id)
    guard section.waitForExistence(timeout: 5) else { return }
    reveal(section)
    capture(name)
  }

  /// Scrolls in short steps until the element's top is in the upper part of
  /// the screen, below the navigation bar, so it and what follows it show,
  /// even with the largest text sizes.
  private func reveal(_ element: XCUIElement) {
    let window = app.windows.firstMatch.frame
    let top = window.minY + 120
    let bottom = window.minY + window.height * 0.4
    for _ in 0..<20 {
      let frame = element.frame
      if frame.minY >= top && frame.minY <= bottom { return }
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: frame.minY > bottom ? 0.3 : 0.7))
      start.press(forDuration: 0.05, thenDragTo: end)
      sleep(1)
    }
  }

  private func back() {
    let button = app.navigationBars.buttons.firstMatch
    if button.exists { button.tap() }
    sleep(1)
  }

  private func dismissSheet() {
    app.swipeDown(velocity: .fast)
    sleep(1)
  }

  private func openTab(_ label: String) {
    let tab = app.tabBars.buttons[label]
    if tab.waitForExistence(timeout: 20) { tab.tap() }
    sleep(2)
  }

  /// Captures the whole Simulator screen, such as the Home Screen with the
  /// Dynamic Island.
  private func captureScreen(_ name: String) {
    sleep(1)
    let shot = XCUIScreen.main.screenshot()
    try? shot.pngRepresentation.write(to: folder.appendingPathComponent("\(name).png"))
    let attachment = XCTAttachment(screenshot: shot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  /// The first element whose test ID ends with `suffix`, scrolled into view.
  private func scrollTo(suffix: String) -> XCUIElement? {
    let target = app.descendants(matching: .any).matching(NSPredicate(format: "identifier ENDSWITH %@", suffix)).firstMatch
    for _ in 0..<12 {
      if target.exists && target.isHittable { return target }
      app.swipeUp()
    }
    return target.exists ? target : nil
  }

  /// Allows notifications when iOS asks, as it does for the first rest or hold.
  private func allowNotifications() {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let allow = springboard.alerts.buttons["Allow"]
    if allow.waitForExistence(timeout: 4) { allow.tap() }
  }

  /// The hold timer, the rest timer and the workout Live Activity on the
  /// Home Screen.
  func testWorkoutActivityTour() throws {
    app.launch()
    if element("sign-in").waitForExistence(timeout: 30) { element("sign-in").tap() }
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    sleep(3)
    app.swipeUp()
    guard tap("start-workout") || tap("plan-start-workout") || tap("resume-workout") else {
      XCTFail("No workout to start.")
      return
    }
    sleep(2)
    // The harness seed makes today Strength A, which ends with a plank.
    guard let hold = scrollTo(suffix: "-start-hold") else {
      XCTFail("Today's workout has no hold to start.")
      return
    }
    do {
      capture("activity-01-hold-button")
      hold.tap()
      allowNotifications()
      capture("activity-02-hold-ready")
      sleep(5)
      capture("activity-03-holding")
      XCUIDevice.shared.press(.home)
      captureScreen("activity-04-island-hold")
      app.activate()
      sleep(2)
      if let stop = scrollTo(suffix: "-hold-stop") { stop.tap() }
    }
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)
    XCTAssertTrue(tap("set-0-0-done"), "The first set could not be marked Done.")
    do {
      allowNotifications()
      app.swipeDown(velocity: .fast)
      capture("activity-05-rest")
      XCUIDevice.shared.press(.home)
      captureScreen("activity-06-island-rest")
      app.activate()
      sleep(2)
    }
    if let discard = scrollTo(suffix: "discard-workout") {
      discard.tap()
      let confirm = app.alerts.buttons["Discard draft"]
      if confirm.waitForExistence(timeout: 5) { confirm.tap() }
    }
  }

  /// Settings → Appearance: the opposite of the device's appearance applies
  /// at once, from the first screen after a relaunch and on the sign-in
  /// screen, and System follows the device again. It suits a light or a dark
  /// Simulator of an iPhone with Face ID, whose clock sits at the top left.
  func testAppearanceTour() throws {
    let screen = XCUIScreen.main.screenshot().image.size
    XCTAssertGreaterThan(screen.height / screen.width, 2, "Run this tour on an iPhone with Face ID.")
    let deviceDark = XCUIDevice.shared.appearance == .dark
    let other = deviceDark ? "Light" : "Dark"
    app.launch()
    if element("sign-in").waitForExistence(timeout: 30) { element("sign-in").tap() }
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    openTab("Settings")
    if let section = scrollTo(suffix: "appearance") { reveal(section) }
    // Start from System, whatever an earlier run left.
    if app.buttons["System"].firstMatch.waitForExistence(timeout: 5) { app.buttons["System"].firstMatch.tap() }
    sleep(1)
    capture("appearance-01-system")
    assertAppearance(dark: deviceDark, "System should follow the device")
    let choice = app.buttons[other].firstMatch
    XCTAssertTrue(choice.waitForExistence(timeout: 5), app.debugDescription)
    choice.tap()
    sleep(1)
    capture("appearance-02-\(other.lowercased())")
    assertAppearance(dark: !deviceDark, "\(other) should apply at once")
    app.terminate()
    app.launch()
    // The first app screen that shows: the launch view or the tabs.
    let first = try XCTUnwrap(firstAppScreen(), "Neither the launch view nor the tabs showed after a relaunch.")
    try first.pngRepresentation.write(to: folder.appendingPathComponent("appearance-03-first-screen.png"))
    assertAppearance(dark: !deviceDark, "\(other) should apply from the first screen after a relaunch", in: first)
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 30), app.debugDescription)
    capture("appearance-04-\(other.lowercased())-after-relaunch")
    assertAppearance(dark: !deviceDark, "\(other) should stay on the tabs after a relaunch")
    // The sign-in screen shows before the tabs' native screens, and stays,
    // so it checks the status bar outside them every time.
    openTab("Settings")
    let signOut = try XCTUnwrap(scrollTo(suffix: "sign-out"), "Settings has no Sign out row.")
    signOut.tap()
    let confirm = app.alerts.buttons["Sign out"]
    XCTAssertTrue(confirm.waitForExistence(timeout: 5), app.debugDescription)
    confirm.tap()
    XCTAssertTrue(element("sign-in").waitForExistence(timeout: 30), app.debugDescription)
    sleep(1)
    capture("appearance-05-sign-in")
    assertAppearance(dark: !deviceDark, "\(other) should apply to the sign-in screen")
    // Signing in again in the same process leaves XCUITest's queries spinning
    // in UIKit's navigation bar accessibility (#246), so relaunch, which also
    // checks that signing out kept the saved choice. tap() scrolls to Sign in.
    app.terminate()
    app.launch()
    XCTAssertTrue(element("sign-in").waitForExistence(timeout: 30), app.debugDescription)
    assertAppearance(dark: !deviceDark, "\(other) should stay saved after signing out and relaunching")
    XCTAssertTrue(tap("sign-in"), "The sign-in screen has no Sign in button.")
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    openTab("Settings")
    if let section = scrollTo(suffix: "appearance") { reveal(section) }
    let system = app.buttons["System"].firstMatch
    XCTAssertTrue(system.waitForExistence(timeout: 5), app.debugDescription)
    system.tap()
    sleep(1)
    capture("appearance-06-system")
    assertAppearance(dark: deviceDark, "System should follow the device again")
  }

  /// The Week tab and the screens it opens: the week, a strength day and
  /// its plan, a run day and its run, and a workout with a rest and a hold
  /// running, for checking layout in light and dark.
  func testWeekTour() throws {
    app.launch()
    if element("sign-in").waitForExistence(timeout: 30) {
      element("sign-in").tap()
      // The account's first load shows the Week screen's skeleton.
      let loading = element("screen-loading")
      if loading.waitForExistence(timeout: 30) {
        let shot = app.screenshot()
        try? shot.pngRepresentation.write(to: folder.appendingPathComponent("week-00-loading.png"))
      }
    }
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    sleep(3)
    capture("week-01-top")
    if let panel = scrollTo(suffix: "day-panel") { reveal(panel) }
    capture("week-02-today")
    app.swipeUp()
    capture("week-03-totals")
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)

    let days = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "week-day-"))
    var sawPlan = false
    var sawRun = false
    for index in 0..<min(days.count, 7) where !(sawPlan && sawRun) {
      let day = days.element(boundBy: index)
      guard day.exists else { continue }
      day.tap()
      sleep(1)
      if !sawRun, element("record-run").exists {
        sawRun = true
        capture("week-04-run-day")
        tap("record-run")
        capture("week-05-run")
        app.swipeUp()
        capture("week-06-run-form")
        back()
      } else if !sawPlan, element("view-plan").exists, !element("start-workout").exists {
        sawPlan = true
        capture("week-07-strength-day")
        tap("view-plan")
        capture("week-08-plan")
        app.swipeUp()
        capture("week-09-plan-exercises")
        back()
      }
    }
    tap("date-today", timeout: 2)
    app.swipeUp()
    guard tap("start-workout") || tap("resume-workout") else {
      XCTFail("No workout to start.")
      return
    }
    sleep(2)
    capture("week-10-workout")
    XCTAssertTrue(tap("set-0-0-done"), "The first set could not be marked Done.")
    allowNotifications()
    app.swipeDown(velocity: .fast)
    capture("week-11-workout-rest")
    app.swipeUp()
    capture("week-12-workout-sets")
    if tap("exercise-0-guide") {
      capture("week-13-guide")
      dismissSheet()
    }
    if let hold = scrollTo(suffix: "-start-hold") {
      hold.tap()
      allowNotifications()
      sleep(6)
      capture("week-14-hold")
      if let stop = scrollTo(suffix: "-hold-stop") { stop.tap() }
    }
    if let discard = scrollTo(suffix: "discard-workout") {
      capture("week-15-workout-end")
      discard.tap()
      let confirm = app.alerts.buttons["Discard draft"]
      if confirm.waitForExistence(timeout: 5) { confirm.tap() }
    }
  }

  /// Settings with the Reminders row and the Reminders screen off and on.
  /// Run `testRemindersDelivery` next, after restarting the Simulator.
  func testRemindersTour() throws {
    app.launch()
    if element("sign-in").waitForExistence(timeout: 30) { element("sign-in").tap() }
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    sleep(3)
    openTab("Settings")
    capture("reminders-01-settings")
    XCTAssertTrue(tap("open-reminders"), "Settings has no Reminders row.")
    capture("reminders-02-off")
    let toggle = app.switches["reminders-enabled"]
    XCTAssertTrue(toggle.waitForExistence(timeout: 5), "The Reminders screen has no switch.")
    toggle.tap()
    // On a newly booted Simulator the permission alert can take most of a
    // minute to appear. It shows from SpringBoard, or in the app's window.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    for _ in 0..<60 {
      if let allow = [app.buttons["Allow"], springboard.buttons["Allow"]].first(where: { $0.exists }) {
        allow.tap()
        break
      }
      sleep(1)
    }
    XCTAssertTrue(element("reminders-next").waitForExistence(timeout: 20), "Turning reminders on shows no next reminder.")
    capture("reminders-03-on")
    let restDays = app.switches["reminders-rest-days"]
    if restDays.exists {
      restDays.tap()
      capture("reminders-04-rest-days")
      restDays.tap()
    }
  }

  /// Reminders delivered a few minutes ahead: one banner tapped while the
  /// app is in the background, and one tapped after the app was closed, each
  /// opening the Week tab at its day. Run it after `testRemindersTour` and a
  /// Simulator restart: SpringBoard delivers an app's local notifications
  /// only once it has started with the app's permission in place.
  func testRemindersDelivery() throws {
    app.launch()
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    sleep(3)
    openTab("Settings")
    if !element("reminders-time").waitForExistence(timeout: 3) { tap("open-reminders") }
    let toggle = app.switches["reminders-enabled"]
    XCTAssertTrue(toggle.waitForExistence(timeout: 5), "The Reminders screen has no switch.")
    XCTAssertEqual(toggle.value as? String, "1", "Reminders were not on after a restart.")

    // A tap on the banner while the app is in the background.
    guard let first = remindSoon() else { return }
    capture("reminders-05-time")
    XCUIDevice.shared.press(.home)
    guard waitForReminder(first) else { return }
    captureScreen("reminders-06-banner")
    shownReminder().tap()
    assertWeekShowsToday("reminders-07-opened-week")

    // A tap on the banner that launches the app. A tap in Notification
    // Center doesn't open apps in the iOS 27 Simulator, so the tour taps banners.
    openTab("Settings")
    if !element("reminders-time").waitForExistence(timeout: 3) { tap("open-reminders") }
    guard let second = remindSoon() else { return }
    XCUIDevice.shared.press(.home)
    app.terminate()
    guard waitForReminder(second) else { return }
    captureScreen("reminders-08-banner-closed-app")
    shownReminder().tap()
    assertWeekShowsToday("reminders-09-cold-launch-week")
  }

  func testHeaderControls() throws {
    app.launch()
    if element("sign-in").waitForExistence(timeout: 30) { element("sign-in").tap() }
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    XCTAssertTrue(element("day-panel").waitForExistence(timeout: 20), "The Today card is missing.")
    assertHeaderHasNoKet(control: "sync-status")
    let weekTitle = element("page-title")
    assertTitleHasKet("Your week", in: weekTitle)
    let initialTitleTop = weekTitle.frame.minY
    let cardKet = element("day-panel").descendants(matching: .any)
      .matching(NSPredicate(format: "identifier BEGINSWITH %@", "ket-")).firstMatch
    XCTAssertFalse(cardKet.exists, "Ket appears in the Today card.")
    capture("header-week")
    let week = scrollView(for: "screen-week")
    let weekBar = app.navigationBars.containing(.any, identifier: "sync-status").firstMatch
    let compactWeek = weekBar.descendants(matching: .any)["compact-page-title"].firstMatch
    week.swipeUp()
    let compactWeekButton = assertCompactTitleHasKet("Your week", in: weekBar)
    capture("header-week-scrolled")
    compactWeekButton.tap()
    XCTAssertTrue(compactWeek.waitForNonExistence(timeout: 5), "Tapping the compact Week title should scroll to top.")
    let atTop = NSPredicate { _, _ in abs(weekTitle.frame.minY - initialTitleTop) <= 4 }
    let settled = XCTNSPredicateExpectation(predicate: atTop, object: weekTitle)
    XCTAssertEqual(XCTWaiter().wait(for: [settled], timeout: 5), .completed, "Week title should return to top.")
    assertTitleHasKet("Your week", in: weekTitle)

    openTab("Food")
    let addFood = assertHeaderHasNoKet(control: "food-add")
    assertTitleHasKet("Food", in: element("page-title"))
    capture("header-food")
    scrollView(for: "screen-food").swipeUp()
    let foodBar = app.navigationBars.containing(.any, identifier: "food-add").firstMatch
    _ = assertCompactTitleHasKet("Food", in: foodBar)
    capture("header-food-scrolled")
    guard addFood.exists else { return }
    addFood.tap()
    assertHeaderHasNoKet(control: "meal-cancel")
    capture("header-add-food")
  }

  func testScreenTour() throws {
    app.launch()
    if element("sign-in").waitForExistence(timeout: 30) {
      capture("01-sign-in")
      element("sign-in").tap()
    }
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), app.debugDescription)
    sleep(3)

    capture("02-week")
    app.swipeUp()
    capture("03-week-day")
    if tap("start-workout") || tap("plan-start-workout") {
      sleep(2)
      capture("04-workout")
      app.swipeUp()
      capture("05-workout-sets")
      tap("discard-workout")
      let discard = app.alerts.buttons["Discard draft"]
      if discard.waitForExistence(timeout: 5) { discard.tap() }
      sleep(2)
    }

    openTab("Exercises")
    capture("06-exercises")
    if tap("exercise-row-squat") {
      capture("07-exercise")
      back()
    }

    openTab("Food")
    capture("08-food")
    app.swipeUp()
    capture("09-food-week")
    captureChart("food-week-chart", "09-food-week-popover")
    if tap("food-add") {
      capture("10-food-add")
      if !tap("meal-cancel") { dismissSheet() }
    }

    openTab("Progress")
    capture("11-progress")
    captureChart("progress-week-chart", "11-progress-weeks-popover")
    captureChart("progress-weight-chart", "11-progress-weight-popover")
    app.swipeUp()
    capture("12-progress-strength")
    captureChart("progress-strength-chart-", "12-progress-strength-popover")
    app.swipeDown()
    if tap("progress-open-history") {
      capture("13-history")
      back()
    }
    if tap("progress-open-body") {
      capture("14-bodyweight")
      captureChart("body-trend", "14-bodyweight-popover")
      back()
    }

    openTab("Settings")
    capture("15-settings")
    if tap("open-profile") {
      capture("16-profile")
      app.swipeUp()
      capture("16-profile-nutrients")
      back()
    }
    if tap("open-plan-settings") {
      capture("17-repeating-week")
      captureSection("watch-speech", "17-repeating-week-run-cues")
      back()
    }
    if tap("open-equipment") {
      capture("18-equipment")
      back()
    }
    if tap("open-health") {
      capture("19-apple-health")
      back()
    }
    if tap("sync-status") {
      capture("20-sync")
      dismissSheet()
    }
  }
}

private extension ScreenTourTests {
  func scrollView(for id: String) -> XCUIElement {
    let direct = app.scrollViews[id]
    if direct.exists { return direct }
    let nested = app.descendants(matching: .any)[id].scrollViews.firstMatch
    return nested.exists ? nested : app.scrollViews.firstMatch
  }

  func assertTitleHasKet(
    _ title: String, in row: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertTrue(row.waitForExistence(timeout: 5), "The \(title) title row is missing.", file: file, line: line)
    let predicate = NSPredicate(format: "label == %@", title)
    let heading = app.staticTexts.matching(predicate).allElementsBoundByIndex.first { $0.frame.intersects(row.frame) }
      ?? row.staticTexts[title]
    let ketQuery = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "ket-"))
    let art = ketQuery.allElementsBoundByIndex.first { $0.frame.intersects(row.frame) }
      ?? row.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "ket-")).firstMatch
    XCTAssertTrue(heading.waitForExistence(timeout: 5), "The \(title) heading is missing.", file: file, line: line)
    XCTAssertTrue(art.exists, "Ket is missing from \(title).", file: file, line: line)
    XCTAssertLessThan(art.frame.maxX, heading.frame.minX, "Ket should sit to the left of \(title).", file: file, line: line)
  }

  func assertCompactTitleHasKet(
    _ title: String, in bar: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) -> XCUIElement {
    let row = bar.descendants(matching: .any)["compact-page-title"].firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 5), "The compact \(title) title is missing.", file: file, line: line)
    let predicate = NSPredicate(format: "label == %@", title)
    let button = bar.buttons.matching(predicate).allElementsBoundByIndex.first { $0.frame.intersects(row.frame) }
      ?? bar.buttons[title]
    let ketQuery = bar.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "ket-"))
    let art = ketQuery.allElementsBoundByIndex.first { $0.frame.intersects(row.frame) }
      ?? row.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "ket-")).firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 5), "The compact \(title) button is missing.", file: file, line: line)
    XCTAssertTrue(art.exists, "Ket is missing from compact \(title).", file: file, line: line)
    XCTAssertLessThan(art.frame.maxX, button.frame.minX, "Ket should sit to the left of \(title).", file: file, line: line)
    return button
  }

  /// Turns a picker wheel towards `target`. A wheel can stop a row away
  /// from the value asked for, so it is read back and turned again.
  func turn(_ wheel: XCUIElement, to target: String) {
    for _ in 0..<5 {
      wheel.adjust(toPickerWheelValue: target)
      let shown = (wheel.value as? String) ?? ""
      if shown == target || shown.hasPrefix("\(target) ") || shown.lowercased() == target.lowercased() { return }
    }
  }

  /// The leading number a wheel shows, such as 1 for "1 o'clock".
  func number(_ wheel: XCUIElement) -> Int? {
    Int(((wheel.value as? String) ?? "").prefix { $0.isNumber })
  }

  /// Sets the open compact time picker as close to `date` as the wheels
  /// allow, and returns today at the time they show.
  func setTime(_ date: Date) -> Date? {
    let wheels = app.pickerWheels
    guard wheels.firstMatch.waitForExistence(timeout: 5) else {
      XCTFail("The time picker shows no wheels.")
      return nil
    }
    let calendar = Calendar.current
    let hour = calendar.component(.hour, from: date)
    let minute = calendar.component(.minute, from: date)
    let twelveHour = wheels.count > 2
    let shownHour = twelveHour ? (hour % 12 == 0 ? 12 : hour % 12) : hour
    var afternoon = hour >= 12
    if twelveHour {
      // The wheel lists "AM" and "PM" in the case the locale writes them.
      let period = wheels.element(boundBy: 2)
      let value = (period.value as? String) ?? ""
      let target = hour < 12 ? "AM" : "PM"
      turn(period, to: value == value.lowercased() ? target.lowercased() : target)
      afternoon = ((period.value as? String) ?? "").lowercased().hasPrefix("p")
    }
    turn(wheels.element(boundBy: 0), to: twelveHour ? "\(shownHour)" : String(format: "%02d", shownHour))
    turn(wheels.element(boundBy: 1), to: String(format: "%02d", minute))
    guard let setHour = number(wheels.element(boundBy: 0)), let setMinute = number(wheels.element(boundBy: 1)) else {
      XCTFail("The time picker's wheels can't be read.")
      return nil
    }
    let hour24 = twelveHour ? setHour % 12 + (afternoon ? 12 : 0) : setHour
    return calendar.date(bySettingHour: hour24, minute: setMinute, second: 0, of: date)
  }

  /// Sets the reminder a few minutes ahead from the Reminders screen and
  /// returns when it fires.
  func remindSoon() -> Date? {
    guard tap("reminders-time") else {
      XCTFail("The Reminders screen has no time picker.")
      return nil
    }
    let set = setTime(Date().addingTimeInterval(180))
    // Closes the picker.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
    sleep(2)
    guard let set, set.timeIntervalSinceNow > 20 else {
      XCTFail("The reminder time could not be set a few minutes ahead.")
      return nil
    }
    return set
  }

  /// The delivered reminder SpringBoard shows, as a banner or in Notification Center.
  func shownReminder() -> XCUIElement {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let views = springboard.descendants(matching: .any).matching(identifier: "NotificationShortLookView")
    let labelled = views.matching(NSPredicate(format: "label CONTAINS %@", "Today:")).firstMatch
    return labelled.exists ? labelled : views.firstMatch
  }

  /// Waits on the Home Screen until the reminder's banner shows.
  func waitForReminder(_ fireAt: Date) -> Bool {
    Thread.sleep(forTimeInterval: max(0, fireAt.timeIntervalSinceNow))
    for _ in 0..<60 {
      if shownReminder().exists { return true }
      sleep(1)
    }
    XCTFail("No reminder was delivered.")
    return false
  }

  /// Checks that the Week tab shows today, the day of the tapped reminder.
  func assertWeekShowsToday(_ name: String) {
    // Coming forward from a tap, the app answers queries only once it is in front.
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 60), "Tapping the reminder did not open the app.")
    sleep(5)
    XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 90), "The app shows no tab bar.")
    let panel = element("day-panel")
    XCTAssertTrue(panel.waitForExistence(timeout: 20), "The Week tab is not showing a day.")
    XCTAssertTrue(app.tabBars.buttons["Week"].isSelected, "The reminder did not open the Week tab.")
    // The day panel and the date bar both say "Today" for today's date.
    XCTAssertTrue(app.staticTexts["Today"].exists, "The Week tab is not showing the reminder's day.")
    capture(name)
  }

  /// Screenshots the app as soon as its launch view or its tabs show; nil if neither does.
  func firstAppScreen() -> XCUIScreenshot? {
    let launch = app.descendants(matching: .any)["screen-loading"], tabs = app.tabBars.firstMatch
    let deadline = Date().addingTimeInterval(30)
    while Date() < deadline {
      if launch.exists || tabs.exists { return XCUIScreen.main.screenshot() }
      usleep(50_000)
    }
    return nil
  }

  /// Checks that the screen and the status bar's text both show the dark
  /// or the light appearance.
  func assertAppearance(
    dark: Bool, _ message: String, in shot: XCUIScreenshot? = nil, file: StaticString = #filePath, line: UInt = #line
  ) {
    let shot = shot ?? XCUIScreen.main.screenshot()
    XCTAssertEqual(shot.backgroundIsDark, dark, message, file: file, line: line)
    XCTAssertEqual(shot.statusBarTextIsLight, dark, "\(message), status bar included", file: file, line: line)
  }
}

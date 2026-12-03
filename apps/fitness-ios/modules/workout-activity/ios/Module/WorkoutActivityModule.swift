import ActivityKit
import ExpoModulesCore
import Foundation
import UserNotifications

/// The workout content JavaScript sends. Times are milliseconds since 1970.
struct ActivityContentRecord: Record {
  @Field var workoutId: String = ""
  @Field var workoutName: String = ""
  @Field var startedAt: Double = 0
  @Field var state: ActivityStateRecord = ActivityStateRecord()
  @Field var staleAt: Double?
}

struct ActivityStateRecord: Record {
  @Field var phase: String = "lift"
  @Field var title: String = ""
  @Field var exercise: String = ""
  @Field var detail: String = ""
  @Field var doneTitle: String = ""
  @Field var doneDetail: String = ""
  @Field var completed: Int = 0
  @Field var total: Int = 0
  @Field var timerStart: Double?
  @Field var timerEnd: Double?
  @Field var finalEnd: Double?

  var content: WorkoutActivityAttributes.ContentState {
    WorkoutActivityAttributes.ContentState(
      phase: phase, title: title, exercise: exercise, detail: detail, doneTitle: doneTitle, doneDetail: doneDetail,
      completed: completed, total: total, timerStart: timerStart.map(date), timerEnd: timerEnd.map(date),
      finalEnd: finalEnd.map(date))
  }
}

private func date(_ milliseconds: Double) -> Date {
  Date(timeIntervalSince1970: milliseconds / 1000)
}

/// Shows the workout Live Activity and schedules the alert for the end of a
/// rest or hold. The Live Activity has no push updates: the app updates it
/// while it runs, and its countdowns run on their own.
public final class WorkoutActivityModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WorkoutActivity")

    Function("isEnabled") { () -> Bool in
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    // Starts the activity for this workout, or updates the one already
    // showing. Activities for other workouts end. Workout IDs compare without
    // case: a workout an older build started on the Watch keeps its activity
    // when Fitness returns its ID in lower case.
    AsyncFunction("show") { (record: ActivityContentRecord) async throws in
      let state = ActivityContent(state: record.state.content, staleDate: record.staleAt.map(date))
      var current: Activity<WorkoutActivityAttributes>?
      for activity in Activity<WorkoutActivityAttributes>.activities {
        // A stale activity, one whose countdown passed its end, is updated in place.
        let live = activity.activityState == .active || activity.activityState == .stale
        if activity.attributes.workoutId.lowercased() == record.workoutId.lowercased() && current == nil && live {
          current = activity
        } else {
          await activity.end(nil, dismissalPolicy: .immediate)
        }
      }
      if let current {
        await current.update(state)
        return
      }
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
      let attributes = WorkoutActivityAttributes(
        workoutId: record.workoutId, workoutName: record.workoutName, startedAt: date(record.startedAt))
      _ = try Activity.request(attributes: attributes, content: state, pushType: nil)
    }

    // Ends every workout activity, or only the one for `workoutId`.
    AsyncFunction("end") { (workoutId: String?) async in
      for activity in Activity<WorkoutActivityAttributes>.activities
      where workoutId == nil || activity.attributes.workoutId.lowercased() == workoutId?.lowercased() {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }

    // The workout IDs with an activity showing.
    Function("showing") { () -> [String] in
      Activity<WorkoutActivityAttributes>.activities
        .filter { $0.activityState == .active || $0.activityState == .stale }
        .map { $0.attributes.workoutId }
    }

    // Replaces the pending timer alert. iOS asks for permission the first
    // time; without it, nothing is scheduled. Each schedule or cancel takes a
    // new generation and joins the queue of lookups, adds and removals as
    // it's called, so they run in the order JavaScript asked. The add joins
    // the queue after the permission prompt, and only while its generation
    // is current. An alert already scheduled or shown for the same workout,
    // wording and time, as after a relaunch, is kept, and so are alerts shown
    // for this workout.
    // `cancelled` lists the ends of rests and holds ended before their time,
    // whose alerts go even if their time has come or they've shown.
    Function("scheduleAlert") { (title: String, body: String, at: Double, workoutId: String, cancelled: [Double]) in
      TimerAlerts.schedule(title: title, body: body, at: at, workoutId: workoutId, cancelling: cancelled)
    }

    Function("cancelAlert") {
      let generation = TimerAlerts.next()
      TimerAlerts.enqueue { await TimerAlerts.remove(through: generation) }
    }

    // Cancels timer alerts still to come, and removes ones shown for workouts
    // other than `workoutId`, as when a rest is skipped or another workout starts.
    // Alerts of this workout whose time has come stay to go off, apart from the
    // ones for `cancelled`, the ends of rests and holds ended before their time.
    Function("resetAlerts") { (workoutId: String, cancelled: [Double]) in
      let generation = TimerAlerts.next()
      let requested = Date()
      TimerAlerts.enqueue {
        await TimerAlerts.remove(
          through: generation, keepingShownFor: workoutId, dueBy: requested, cancelling: cancelled)
      }
    }

    // Whether a timer alert for this workout and time was added and hasn't
    // been removed, so its banner can give the cue instead of the logger.
    Function("alertQueued") { (workoutId: String, at: Double) -> Bool in
      TimerAlerts.isQueued(workoutId: workoutId, at: at)
    }

    Function("setLoggerShowing") { (showing: Bool) in
      TimerAlerts.setLoggerShowing(showing)
    }

    // Whether a timer alert shows as a banner while the app is open: iOS
    // allows the app's notifications and shows them as banners or alerts.
    AsyncFunction("bannersShow") { () async -> Bool in
      await TimerAlerts.bannersShow()
    }
  }
}

/// The timer alert's generations. Each alert has its own identifier, so an
/// older request can never remove or replace a newer one.
enum TimerAlerts {
  private static let prefix = "build.bent.fitness.workout-timer."
  private static let lock = NSLock()
  // Starts from the clock, so generations keep rising across launches and
  // alerts left from an earlier launch are older than any new one.
  private static var generation = Int(Date().timeIntervalSince1970 * 1000)
  private static var loggerShowing = false

  /// Starts a new generation and returns it.
  static func next() -> Int {
    lock.lock()
    defer { lock.unlock() }
    generation += 1
    return generation
  }

  static func isCurrent(_ value: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return generation == value
  }

  static func identifier(_ value: Int) -> String { "\(prefix)\(value)" }

  static func bannersShow() async -> Bool {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    let allowed = settings.authorizationStatus == .authorized || settings.authorizationStatus == .ephemeral
    return allowed && settings.alertSetting == .enabled && settings.alertStyle != .none
  }

  /// Schedules a timer alert, as `scheduleAlert` describes.
  static func schedule(title: String, body: String, at: Double, workoutId: String, cancelling: [Double] = []) {
    let generation = TimerAlerts.next()
    let requested = Date()
    let lookup = TimerAlerts.enqueue {
      let same = await TimerAlerts.existing(title: title, body: body, at: at, workoutId: workoutId)
      await TimerAlerts.remove(
        through: generation - 1, except: same, keepingShownFor: workoutId, dueBy: requested, cancelling: cancelling)
      if let same { TimerAlerts.noteQueued(same, workoutId: workoutId, at: at) }
      return same != nil
    }
    Task {
      guard await !lookup.value, TimerAlerts.isCurrent(generation), date(at).timeIntervalSinceNow >= 1 else { return }
      let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
      guard granted else { return }
      await TimerAlerts.enqueue {
        // The permission prompt can take a while, so the time left is read again.
        let remaining = date(at).timeIntervalSinceNow
        guard remaining >= 1, TimerAlerts.isCurrent(generation) else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.userInfo = ["at": at, "workoutId": workoutId]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: remaining, repeats: false)
        let identifier = TimerAlerts.identifier(generation)
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: trigger)
        guard (try? await UNUserNotificationCenter.current().add(request)) != nil else { return }
        TimerAlerts.noteQueued(identifier, workoutId: workoutId, at: at)
      }.value
    }
  }

  /// Whether the workout logger is on screen, where it gives its own haptic
  /// at the end of a rest or hold.
  static func setLoggerShowing(_ showing: Bool) {
    lock.lock()
    defer { lock.unlock() }
    loggerShowing = showing
  }

  /// Whether a timer alert shows while the app is open: only when the
  /// logger isn't on screen.
  static func showsInApp(_ identifier: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return identifier.hasPrefix(prefix) && !loggerShowing
  }

  private static var queue: Task<Void, Never>?

  /// Runs `work` after every lookup and removal asked for before it, so an
  /// older removal never lands after a newer schedule kept an alert.
  @discardableResult
  static func enqueue<T: Sendable>(_ work: @escaping @Sendable () async -> T) -> Task<T, Never> {
    lock.lock()
    defer { lock.unlock() }
    let previous = queue
    let task = Task {
      await previous?.value
      return await work()
    }
    queue = Task { _ = await task.value }
    return task
  }

  /// Removes pending and delivered timer alerts from generations up to
  /// `last`, apart from `kept` and, with `workoutId`, ones shown for that
  /// workout or due by `dueBy`. That workout's alerts for the ends in
  /// `cancelling`, rests and holds ended before their time, go even when due
  /// or shown. A slow removal never touches an alert a later call scheduled.
  static func remove(
    through last: Int, except kept: String? = nil, keepingShownFor workoutId: String? = nil, dueBy: Date = Date(),
    cancelling: [Double] = []
  ) async {
    let center = UNUserNotificationCenter.current()
    let ours = { (id: String) -> Bool in
      guard id != kept, id.hasPrefix(prefix), let value = Int(id.dropFirst(prefix.count)) else { return false }
      return value <= last
    }
    // An alert of the workout whose shown alerts stay, for a timer ended early.
    let cancelled = { (request: UNNotificationRequest) -> Bool in
      guard let workoutId, TimerAlerts.same(request.content.userInfo["workoutId"], workoutId),
        let at = request.content.userInfo["at"] as? Double
      else { return false }
      return cancelling.contains(at)
    }
    let removable = { (request: UNNotificationRequest) -> Bool in
      ours(request.identifier)
        && (workoutId == nil || !TimerAlerts.same(request.content.userInfo["workoutId"], workoutId)
          || cancelled(request))
    }
    // An alert of the workout whose shown alerts stay, whose time has come
    // but which iOS hasn't shown yet, is about to go off, so it stays too.
    let due = { (request: UNNotificationRequest) -> Bool in
      guard let workoutId, TimerAlerts.same(request.content.userInfo["workoutId"], workoutId),
        let at = request.content.userInfo["at"] as? Double, !cancelled(request)
      else { return false }
      // Judged at the time the change was asked, so a skip asked before the
      // alert's time still removes it.
      return date(at) <= dueBy
    }
    // Pending alerts go first. One that goes off meanwhile is no longer
    // pending, so it's removed with the shown ones too, unless it belongs to
    // the workout whose shown alerts stay.
    let pending = await center.pendingNotificationRequests().filter { ours($0.identifier) && !due($0) }
    center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier))
    let shown = await center.deliveredNotifications().map(\.request).filter(removable)
    let removed = shown + pending.filter(removable)
    center.removeDeliveredNotifications(withIdentifiers: removed.map(\.identifier))
    forgetQueued(pending.map(\.identifier) + removed.map(\.identifier))
  }

  /// Alerts added and not removed since, by identifier.
  private static var queued: [String: (workoutId: String, at: Double)] = [:]

  static func noteQueued(_ identifier: String, workoutId: String, at: Double) {
    lock.lock()
    defer { lock.unlock() }
    queued[identifier] = (workoutId.lowercased(), at)
  }

  /// A timer alert iOS showed without a banner no longer gives the cue.
  static func shownWithoutBanner(_ identifier: String) {
    forgetQueued([identifier])
  }

  private static func forgetQueued(_ identifiers: [String]) {
    lock.lock()
    defer { lock.unlock() }
    for identifier in identifiers { queued[identifier] = nil }
  }

  /// Whether an alert for this workout and time was added and not removed.
  static func isQueued(workoutId: String, at: Double) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return queued.values.contains { $0.workoutId == workoutId.lowercased() && $0.at == at }
  }

  /// Whether an alert's workout is `workoutId`. IDs compare without case,
  /// since a workout started on the Watch can come back from Fitness in
  /// lower case.
  static func same(_ value: Any?, _ workoutId: String?) -> Bool {
    guard let value = value as? String, let workoutId else { return false }
    return value.lowercased() == workoutId.lowercased()
  }

  /// A timer alert, pending or shown, for this workout with this wording and time.
  static func existing(title: String, body: String, at: Double, workoutId: String) async -> String? {
    let center = UNUserNotificationCenter.current()
    let pending = await center.pendingNotificationRequests()
    let shown = await center.deliveredNotifications().map(\.request)
    return (pending + shown).first { request in
      let info = request.content.userInfo
      return request.identifier.hasPrefix(prefix) && request.content.title == title && request.content.body == body
        && info["at"] as? Double == at && TimerAlerts.same(info["workoutId"], workoutId)
    }?.identifier
  }
}

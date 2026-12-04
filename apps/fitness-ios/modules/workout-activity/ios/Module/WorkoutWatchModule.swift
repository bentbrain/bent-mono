import ExpoModulesCore
import Foundation
import HealthKit
import WatchConnectivity

public final class WorkoutWatchModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WorkoutWatch")
    Events("onCommand")

    OnStartObserving { [weak self] in
      WorkoutWatchBridge.shared.listen { [weak self] token, request in
        self?.sendEvent("onCommand", ["token": token, "request": request])
      }
    }
    OnStopObserving {
      WorkoutWatchBridge.shared.listen(nil)
    }
    AsyncFunction("startRun") { (day: String, sessionId: String?) async -> Bool in
      await WorkoutWatchBridge.shared.startRun(day: day, sessionId: sessionId)
    }
    AsyncFunction("startStrength") { (workoutId: String) async -> Bool in
      await WorkoutWatchBridge.shared.startStrength(workoutId: workoutId)
    }
    Function("setRunVoiceScope") { (scope: String?) in
      WorkoutWatchBridge.shared.setRunVoiceScope(scope)
    }
    Function("publish") { (snapshot: String) in
      WorkoutWatchBridge.shared.publish(snapshot)
    }
    Function("isPending") { (token: String) in
      WorkoutWatchBridge.shared.isPending(token)
    }
    Function("reply") { (token: String, message: String?, fresh: Bool?) in
      WorkoutWatchBridge.shared.reply(token, message: message, fresh: fresh ?? false)
    }
  }
}

/// Delivers wrist actions to the signed-in iPhone app and sends back its latest workout.
/// All mutable bridge state is accessed on queue.
final class WorkoutWatchBridge: NSObject, WCSessionDelegate, @unchecked Sendable {
  static let shared = WorkoutWatchBridge()

  private let queue = DispatchQueue(label: "build.bent.fitness.watch")
  private var listener: ((String, String?) -> Void)?
  private struct PendingReply {
    let reply: ([String: Any]) -> Void
    let checkedWorkoutId: String?
    let watchToken: String?
  }
  private struct ExpiredRefresh {
    let checkedWorkoutId: String?
    let watchToken: String?
    let expiresAt: Date
  }
  private var pending: [String: PendingReply] = [:]
  private var expiredRefreshes: [String: ExpiredRefresh] = [:]
  private var packet: [String: Any] = [:]
  private var snapshot = ""
  private var version = 0.0
  private let health = HKHealthStore()
  private static let voiceKey = "watchRunVoiceScope"
  private var voiceScope = UserDefaults.standard.string(forKey: voiceKey)
  private struct PublishedRun {
    let scope: String
    let day: String
    let data: Data
  }
  private struct RunStart {
    let id: UUID
    let scope: String
    let sessionId: String?
    let data: Data
    let answer: (Bool) -> Void
  }
  private struct StrengthStart {
    let workoutId: String
    let scope: String
    let expiresAt: Date
  }
  private var runStart: RunStart?
  private var strengthStart: StrengthStart?
  private let unavailable = "Open Fitness on iPhone and try again."

  func activate() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  func listen(_ listener: ((String, String?) -> Void)?) {
    queue.sync { self.listener = listener }
  }

  func setRunVoiceScope(_ scope: String?) {
    queue.sync {
      guard voiceScope != scope else { return }
      voiceScope = scope
      UserDefaults.standard.set(scope, forKey: Self.voiceKey)
      DispatchQueue.main.async { RunVoice.shared.cancel() }
    }
  }

  func publish(_ json: String) {
    queue.sync {
      guard snapshot != json else { return }
      snapshot = json
      version = max(Date().timeIntervalSince1970 * 1000, version + 1)
      var outgoing = json
      if var fields = snapshotFields(json) {
        let strippedRun = fields.removeValue(forKey: "runningOptions") != nil
        let strippedHistory = fields.removeValue(forKey: "allFinishedWorkoutIds") != nil
        let strippedTimes = fields.removeValue(forKey: "allFinishedWorkoutTimes") != nil
        if strippedRun || strippedHistory || strippedTimes,
          let data = try? JSONSerialization.data(withJSONObject: fields),
          let message = String(data: data, encoding: .utf8) {
          outgoing = message
        }
      }
      packet = ["snapshot": outgoing, "sequence": version]
      sendContext()
    }
  }

  private func snapshotFields(_ json: String) -> [String: Any]? {
    (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
  }

  private func currentRun(sessionId: String?) -> PublishedRun? {
    guard let fields = snapshotFields(snapshot),
      let scope = fields["scope"] as? String
    else { return nil }
    let options = fields["runningOptions"] as? [[String: Any]] ?? [fields["running"] as? [String: Any]].compactMap { $0 }
    guard let run = options.first(where: { ($0["planSessionId"] as? String) == sessionId }),
      let day = run["day"] as? String,
      let expiresAt = run["expiresAt"] as? Double, expiresAt > Date().timeIntervalSince1970 * 1000,
      let data = try? JSONSerialization.data(withJSONObject: run, options: .sortedKeys)
    else { return nil }
    return PublishedRun(scope: scope, day: day, data: data)
  }

  func startRun(day: String, sessionId: String?) async -> Bool {
    await withCheckedContinuation { continuation in
      queue.async {
        guard WCSession.isSupported(), WCSession.default.isWatchAppInstalled,
          self.runStart == nil, let run = self.currentRun(sessionId: sessionId), run.day == day
        else {
          continuation.resume(returning: false)
          return
        }
        let id = UUID()
        self.runStart = RunStart(id: id, scope: run.scope, sessionId: sessionId, data: run.data, answer: {
          continuation.resume(returning: $0)
        })
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .running
        configuration.locationType = .outdoor
        self.health.startWatchApp(with: configuration) { launched, _ in
          if !launched { self.queue.async { self.failRunStart(id) } }
        }
        self.queue.asyncAfter(deadline: .now() + 20) { self.failRunStart(id) }
      }
    }
  }

  private func currentStrength(workoutId: String?) -> (workoutId: String, scope: String)? {
    guard let fields = snapshotFields(snapshot),
      let scope = fields["scope"] as? String,
      let workout = fields["workout"] as? [String: Any],
      let id = workout["workoutId"] as? String,
      workoutId == nil || workoutId == id
    else { return nil }
    return (id, scope)
  }

  func startStrength(workoutId: String) async -> Bool {
    await withCheckedContinuation { continuation in
      queue.async {
        guard WCSession.isSupported(), WCSession.default.isWatchAppInstalled,
          let active = self.currentStrength(workoutId: workoutId)
        else {
          continuation.resume(returning: false)
          return
        }
        self.strengthStart = StrengthStart(
          workoutId: active.workoutId, scope: active.scope, expiresAt: Date().addingTimeInterval(30)
        )
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        self.health.startWatchApp(with: configuration) { launched, _ in
          continuation.resume(returning: launched)
        }
      }
    }
  }

  private func strengthStartReply() -> [String: Any] {
    var reply = packet
    guard let pending = strengthStart else { return reply }
    strengthStart = nil
    guard pending.expiresAt > Date(),
      let active = currentStrength(workoutId: pending.workoutId),
      active.scope == pending.scope
    else { return reply }
    reply["workoutId"] = active.workoutId
    reply["scope"] = active.scope
    return reply
  }

  private func refreshFallbackReply() -> [String: Any] {
    var response = packet
    response["fresh"] = !snapshot.isEmpty && snapshotFields(snapshot)?["scope"] == nil
    return response
  }

  private func failRunStart(_ id: UUID) {
    guard let pending = runStart, pending.id == id else { return }
    runStart = nil
    pending.answer(false)
  }

  func isPending(_ token: String) -> Bool {
    queue.sync { pending[token] != nil }
  }

  func reply(_ token: String, message: String?, fresh: Bool = false) {
    queue.async { self.complete(token, message: message, fresh: fresh) }
  }

  // Workout IDs compare without case: an older Watch build can ask about an
  // upper-case ID that Fitness stores in lower case.
  private func checkedWorkoutDisposition(_ workoutId: String) -> (finished: Bool, finishedAtMs: Double?)? {
    guard let fields = snapshotFields(snapshot) else { return nil }
    let key = workoutId.lowercased()
    let matches = { (id: String) in id.lowercased() == key }
    if let pendingIds = fields["pendingWorkoutIds"] as? [String], pendingIds.contains(where: matches) {
      return nil
    }
    let finished: Bool
    if let all = fields["allFinishedWorkoutIds"] as? [String] {
      finished = all.contains(where: matches)
    } else if let recent = fields["finishedWorkoutIds"] as? [String] {
      finished = recent.contains(where: matches)
    } else {
      return nil
    }
    guard finished else { return (false, nil) }
    let allTimes = fields["allFinishedWorkoutTimes"] as? [String: Any]
    let recentTimes = fields["finishedWorkoutTimes"] as? [String: Any]
    let time = (allTimes?.first { matches($0.key) } ?? recentTimes?.first { matches($0.key) })?.value
    let finishedAtMs = (time as? NSNumber)?.doubleValue
    return (true, finishedAtMs)
  }

  private func confirmedPayload(checkedWorkoutId: String?, watchToken: String?) -> [String: Any] {
    var response = packet
    response["fresh"] = true
    if let watchToken { response["watchToken"] = watchToken }
    if let workoutId = checkedWorkoutId, let disposition = checkedWorkoutDisposition(workoutId) {
      response["checkedWorkoutId"] = workoutId
      response["checkedWorkoutFinished"] = disposition.finished
      if let finishedAtMs = disposition.finishedAtMs, finishedAtMs.isFinite {
        response["checkedWorkoutFinishedAt"] = finishedAtMs
      }
    }
    return response
  }

  private func complete(_ token: String, message: String?, fresh: Bool = false, timedOut: Bool = false) {
    let now = Date()
    expiredRefreshes = expiredRefreshes.filter { $0.value.expiresAt > now }
    if let entry = pending.removeValue(forKey: token) {
      var response = fresh
        ? confirmedPayload(checkedWorkoutId: entry.checkedWorkoutId, watchToken: entry.watchToken)
        : packet
      if !fresh {
        response["fresh"] = false
        if timedOut {
          response["timedOut"] = true
          if expiredRefreshes.count >= 16 { expiredRefreshes.removeAll() }
          expiredRefreshes[token] = ExpiredRefresh(
            checkedWorkoutId: entry.checkedWorkoutId,
            watchToken: entry.watchToken,
            expiresAt: now.addingTimeInterval(60)
          )
        }
      }
      if let message { response["error"] = message }
      entry.reply(response)
      return
    }
    guard fresh, message == nil, let expired = expiredRefreshes.removeValue(forKey: token),
      WCSession.isSupported()
    else { return }
    let session = WCSession.default
    guard session.activationState == .activated, session.isReachable else { return }
    let response = confirmedPayload(checkedWorkoutId: expired.checkedWorkoutId, watchToken: expired.watchToken)
    session.sendMessage(response, replyHandler: nil, errorHandler: nil)
  }

  private func sendContext() {
    guard WCSession.isSupported() else { return }
    let session = WCSession.default
    guard session.activationState == .activated, session.isWatchAppInstalled, !packet.isEmpty else { return }
    try? session.updateApplicationContext(packet)
  }

  func session(
    _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?
  ) {
    queue.async { self.sendContext() }
  }

  func sessionWatchStateDidChange(_ session: WCSession) {
    queue.async { self.sendContext() }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {
    DispatchQueue.main.async { RunVoice.shared.cancel() }
  }

  func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }

  /// Answers a Watch run cue message, and returns false for any other message:
  /// - `runCueOffer`: replies `accept` at once, without speaking.
  /// - `runCueGrant`: speaks an accepted cue and replies `spoken`.
  /// - `runCueStatus`: replies `spoken` for a cue whose hand-over answer was lost,
  ///   or nothing when this iPhone can't account for the cue.
  /// - `runCue`: an empty cue stops speech. A cue from an earlier Watch release,
  ///   which leaves every cue to iPhone, plays here.
  /// Cues belong to the run the runner opened on this iPhone, so their scope must
  /// match the published snapshot.
  private func answerRunCue(
    _ message: [String: Any], session: WCSession, reply: @escaping ([String: Any]) -> Void
  ) -> Bool {
    let offer = message["runCueOffer"] as? String
    let cue = message["runCue"] as? String
    let grant = message["runCueGrant"] as? String
    let status = message["runCueStatus"] as? String
    guard offer != nil || cue != nil || grant != nil || status != nil else { return false }
    // A locked iPhone can wake in a fresh process. Use the last snapshot
    // sent to this paired Watch until the account publishes an update.
    let json = snapshot.isEmpty ? (session.applicationContext["snapshot"] as? String ?? "") : snapshot
    let scoped = voiceScope.map { scope in
      snapshotFields(json)?["voiceScope"] as? String == scope && message["scope"] as? String == scope
    } ?? false
    if let status {
      guard scoped, Self.validCueId(status) else {
        reply([:])
        return true
      }
      DispatchQueue.main.async {
        RunVoice.shared.status(id: status) { spoken in reply(spoken.map { ["spoken": $0] } ?? [:]) }
      }
      return true
    }
    if let grant {
      guard scoped, Self.validCueId(grant) else {
        reply(["spoken": false])
        return true
      }
      DispatchQueue.main.async {
        RunVoice.shared.handOver(id: grant) { spoken in reply(["spoken": spoken]) }
      }
      return true
    }
    let now = Date().timeIntervalSince1970
    let at = message["at"] as? Double ?? 0
    if let cue {
      // An earlier Watch release ignores this reply.
      reply([:])
      guard scoped, at >= now - 8, at <= now + 2, cue.utf8.count <= 512 else { return true }
      DispatchQueue.main.async {
        if cue.isEmpty {
          RunVoice.shared.cancel()
        } else {
          RunVoice.shared.speakForEarlierWatch(text: cue, at: at, halfway: message["halfway"] as? Bool == true)
        }
      }
      return true
    }
    guard let offer, scoped, at >= now - 2, at <= now + 2, !offer.isEmpty, offer.utf8.count <= 512,
      let id = message["id"] as? String, Self.validCueId(id)
    else {
      reply(["accept": false])
      return true
    }
    let announcement = message["announcement"] as? Bool == true
    let anyOutput = message["anyOutput"] as? Bool == true
    DispatchQueue.main.async {
      // The Watch keeps the cue unless this iPhone accepts it and the Watch then hands it over.
      reply([
        "accept": RunVoice.shared.offer(
          id: id, text: offer, at: at, announcement: announcement, anyOutput: anyOutput)
      ])
    }
    return true
  }

  private static func validCueId(_ id: String) -> Bool {
    !id.isEmpty && id.utf8.count <= 64
  }

  func session(
    _ session: WCSession, didReceiveMessage message: [String: Any],
    replyHandler: @escaping ([String: Any]) -> Void
  ) {
    queue.async {
      if self.answerRunCue(message, session: session, reply: replyHandler) { return }
      if message["takeStrengthStart"] as? Bool == true {
        replyHandler(self.strengthStartReply())
        return
      }
      if message["takeRunStart"] as? Bool == true {
        guard let pending = self.runStart else {
          replyHandler([:])
          return
        }
        guard let run = self.currentRun(sessionId: pending.sessionId),
          run.scope == pending.scope, run.data == pending.data else {
          self.failRunStart(pending.id)
          replyHandler([:])
          return
        }
        self.runStart = nil
        replyHandler(["run": run.data])
        pending.answer(true)
        return
      }
      let refresh = message["refresh"] as? Bool == true
      let request = message["request"] as? String
      let validCommand = request.map { !$0.isEmpty && $0.utf8.count <= 2048 } ?? false
      guard refresh || validCommand,
        let listener = self.listener, self.pending.count < 8
      else {
        replyHandler(refresh ? self.refreshFallbackReply() : ["error": self.unavailable])
        return
      }
      let token = UUID().uuidString
      let checkedWorkoutId = refresh
        ? (message["workoutId"] as? String).flatMap { !$0.isEmpty && $0.utf8.count <= 128 ? $0 : nil }
        : nil
      let watchToken = refresh
        ? (message["watchToken"] as? String).flatMap { !$0.isEmpty && $0.utf8.count <= 128 ? $0 : nil }
        : nil
      self.pending[token] = PendingReply(
        reply: replyHandler, checkedWorkoutId: checkedWorkoutId, watchToken: watchToken
      )
      listener(token, refresh ? nil : request)
      self.queue.asyncAfter(deadline: .now() + (refresh ? 3.5 : 4)) {
        self.complete(token, message: refresh ? nil : self.unavailable, timedOut: refresh)
      }
    }
  }
}

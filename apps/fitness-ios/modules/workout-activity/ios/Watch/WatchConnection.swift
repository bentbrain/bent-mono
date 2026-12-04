import Combine
import Foundation
import WatchConnectivity
import WatchKit

private struct PhonePacket {
  let sequence: Double
  let snapshot: WorkoutSnapshot?
  let error: String?

  init(_ fields: [String: Any]) {
    sequence = fields["sequence"] as? Double ?? 0
    error = fields["error"] as? String
    if let json = fields["snapshot"] as? String {
      snapshot = try? JSONDecoder().decode(WorkoutSnapshot.self, from: Data(json.utf8))
    } else {
      snapshot = nil
    }
  }
}

struct SnapshotDelivery {
  let snapshot: WorkoutSnapshot?
  let freshness: SnapshotFreshness
  let checkedDisposition: WorkoutDisposition?
}

/// Delivers the first answer to a run cue and ignores later ones.
@MainActor
private final class CueReply {
  private var handled: ((Bool) -> Void)?

  init(_ handled: @escaping @MainActor (Bool) -> Void) {
    self.handled = handled
  }

  func answer(_ value: Bool) {
    handled?(value)
    handled = nil
  }

  /// Takes the reply once. Later callers find it already taken.
  func claim() -> Bool {
    guard handled != nil else { return false }
    handled = nil
    return true
  }
}

/// Delivers cue answers in the order the cues were sent. A cue still waiting for
/// iPhone to accept it, for at most `WatchConnection.cueOfferSeconds`, holds back the
/// answers of later cues, so a cue the Watch speaks can't jump ahead of an earlier one.
@MainActor
private final class CueOrder {
  @MainActor
  final class Slot {
    fileprivate weak var order: CueOrder?
    fileprivate var result: Bool?
    fileprivate var handedOver = false
    fileprivate let deliver: @MainActor (Bool) -> Void

    fileprivate init(order: CueOrder, deliver: @escaping @MainActor (Bool) -> Void) {
      self.order = order
      self.deliver = deliver
    }

    /// iPhone accepted the cue, so later cues stop waiting for it.
    func handOver() {
      handedOver = true
      order?.flush()
    }

    func answer(_ value: Bool) {
      guard result == nil else { return }
      result = value
      if let order {
        order.flush()
      } else {
        deliver(value)
      }
    }
  }

  private var slots: [Slot] = []

  func slot(_ deliver: @escaping @MainActor (Bool) -> Void) -> Slot {
    let slot = Slot(order: self, deliver: deliver)
    slots.append(slot)
    return slot
  }

  fileprivate func flush() {
    while let first = slots.first, first.result != nil || first.handedOver {
      slots.removeFirst()
      first.order = nil
      if let result = first.result { first.deliver(result) }
    }
  }
}

@MainActor
final class WatchConnection: NSObject, ObservableObject, WCSessionDelegate {
  static let shared = WatchConnection()

  @Published private(set) var delivery = SnapshotDelivery(
    snapshot: nil, freshness: .cached, checkedDisposition: nil
  )
  @Published private(set) var reachable = false
  @Published private(set) var sending = false
  @Published private(set) var message: String?

  var snapshot: WorkoutSnapshot? { delivery.snapshot }
  var snapshotFreshness: SnapshotFreshness { delivery.freshness }

  private var showCommandErrors = true
  private var confirmedFresh = false
  private var refreshTracker = WatchRefreshTracker()
  private var freshnessEpoch: Int { refreshTracker.epoch }
  private var sequence = 0.0
  private var retry: WorkoutRequest?
  private var refreshing = false
  private var refreshingEpoch = 0
  private var refreshingWorkoutId: String?
  private var refreshWaiters: [(Bool) -> Void] = []
  private let disconnected = "Open Fitness on iPhone and try again."

  override init() {
    super.init()
    guard WCSession.isSupported() else { return }
    let session = WCSession.default
    session.delegate = self
    session.activate()
  }

  func invalidateFreshness() {
    refreshTracker.invalidate()
    confirmedFresh = false
    guard delivery.freshness != .cached || delivery.checkedDisposition != nil else { return }
    delivery = SnapshotDelivery(snapshot: delivery.snapshot, freshness: .cached, checkedDisposition: nil)
  }

  private nonisolated static func disposition(from fields: [String: Any]) -> WorkoutDisposition? {
    (fields["checkedWorkoutId"] as? String).flatMap { id in
      (fields["checkedWorkoutFinished"] as? Bool).map {
        WorkoutDisposition(
          workoutId: id,
          finished: $0,
          finishedAtMs: (fields["checkedWorkoutFinishedAt"] as? NSNumber)?.doubleValue
        )
      }
    }
  }

  private func apply(
    _ packet: PhonePacket,
    freshness: SnapshotFreshness,
    checkedDisposition: WorkoutDisposition? = nil
  ) {
    guard packet.sequence >= sequence, let next = packet.snapshot, next.version == 1 else { return }
    if snapshot?.scope != next.scope { retry = nil }
    sequence = packet.sequence
    if freshness == .confirmed {
      confirmedFresh = true
    } else if freshness == .cached {
      confirmedFresh = false
    }
    delivery = SnapshotDelivery(snapshot: next, freshness: freshness, checkedDisposition: checkedDisposition)
  }

  private func replyFreshness(for packet: PhonePacket, explicitFresh: Bool?) -> SnapshotFreshness {
    guard packet.snapshot != nil, packet.error == nil else { return .cached }
    if let explicitFresh {
      return explicitFresh ? .confirmed : .cached
    }
    return .legacyReply
  }

  /// Seconds iPhone has to accept a cue before this Watch keeps it.
  static let cueOfferSeconds = 3.0
  /// Offers waiting for iPhone's answer, by cue ID.
  private var pendingCues: [String: (offer: CueReply, reply: CueReply)] = [:]
  /// Counts cancels. A cue sent before the latest cancel is never spoken here.
  private var cueGeneration = 0
  private let cueOrder = CueOrder()

  /// Offers a cue to iPhone, hands it over when iPhone accepts in time, and answers
  /// whether iPhone took it. Each cue has one owner: iPhone speaks only a cue this
  /// Watch handed over, so a late answer can't make both devices speak. When the
  /// answer to a hand-over is lost, the Watch asks iPhone what became of the cue.
  /// With `anyOutput`, iPhone speaks through its speaker when no headphones are connected.
  func runCue(
    _ text: String, scope: String, announcement: Bool = false, anyOutput: Bool = false,
    handled: @escaping @MainActor (Bool) -> Void = { _ in }
  ) {
    let session = WCSession.default
    let generation = cueGeneration
    // A cue returned after a pause or Voice off stays silent, even once the run resumes.
    let slot = cueOrder.slot { [weak self] spoken in handled(spoken || self?.cueGeneration != generation) }
    guard session.activationState == .activated, session.isReachable else {
      slot.answer(false)
      return
    }
    let reply = CueReply { spoken in slot.answer(spoken) }
    // The first of iPhone's answer, an error, the time limit or a cancel decides the offer.
    let offer = CueReply { _ in }
    let id = UUID().uuidString
    pendingCues[id] = (offer, reply)
    session.sendMessage(
      [
        "runCueOffer": text, "id": id, "scope": scope, "at": Date().timeIntervalSince1970,
        "announcement": announcement, "anyOutput": anyOutput,
      ],
      replyHandler: { fields in
        // An iPhone from an earlier release doesn't know offers and never accepts one.
        let accepted = fields["accept"] as? Bool == true
        Task { @MainActor in
          WatchConnection.shared.pendingCues[id] = nil
          guard offer.claim() else { return }
          if accepted {
            slot.handOver()
            Self.followUp(id, scope: scope, grant: true, reply: reply)
          } else {
            reply.answer(false)
          }
        }
      },
      errorHandler: { _ in
        Task { @MainActor in
          WatchConnection.shared.pendingCues[id] = nil
          if offer.claim() { reply.answer(false) }
        }
      }
    )
    Task { @MainActor in
      try? await Task.sleep(for: .seconds(Self.cueOfferSeconds))
      pendingCues[id] = nil
      if offer.claim() { reply.answer(false) }
    }
  }

  /// Stops any cue iPhone is speaking or holding for this run. Offers still waiting
  /// for an answer are never handed over, and neither device speaks them.
  func cancelRunCues(scope: String) {
    cueGeneration += 1
    for (offer, reply) in pendingCues.values where offer.claim() { reply.answer(true) }
    pendingCues = [:]
    let session = WCSession.default
    guard session.activationState == .activated, session.isReachable else { return }
    // iPhone answers messages through its reply handler, so this asks for an answer it ignores.
    session.sendMessage(
      ["runCue": "", "scope": scope, "at": Date().timeIntervalSince1970], replyHandler: { _ in }, errorHandler: nil)
  }

  /// Errors Watch Connectivity reports for a message that never reached iPhone.
  private static let undelivered: Set<WCError.Code> = [
    .notReachable, .sessionNotActivated, .sessionInactive, .sessionNotSupported, .sessionMissingDelegate,
    .deviceNotPaired, .companionAppNotInstalled, .watchAppNotInstalled, .payloadUnsupportedTypes,
    .payloadTooLarge, .invalidParameter, .deliveryFailed,
  ]

  /// Hands an accepted cue to iPhone (`grant`), or asks what became of one whose
  /// answer was lost. This Watch speaks the cue only when iPhone says it can't play
  /// it, or when the hand-over never reached iPhone. Any other outcome is unknown,
  /// and the cue stays with iPhone rather than risk being spoken twice.
  private static func followUp(_ id: String, scope: String, grant: Bool, reply: CueReply) {
    WCSession.default.sendMessage(
      [grant ? "runCueGrant" : "runCueStatus": id, "scope": scope],
      replyHandler: { fields in
        let spoken = fields["spoken"] as? Bool != false
        Task { @MainActor in reply.answer(spoken) }
      },
      errorHandler: { error in
        let undelivered = (error as? WCError).map { undelivered.contains($0.code) } ?? false
        Task { @MainActor in
          if grant && undelivered {
            reply.answer(false)
          } else if grant {
            followUp(id, scope: scope, grant: false, reply: reply)
          } else {
            reply.answer(true)
          }
        }
      }
    )
  }

  func takeRunStart() async -> RunPlan? {
    let session = WCSession.default
    // HealthKit can launch the companion before WatchConnectivity activates.
    for _ in 0..<40 {
      if reachable {
        return await withCheckedContinuation { continuation in
          session.sendMessage(
            ["takeRunStart": true],
            replyHandler: { fields in
              let run = (fields["run"] as? Data).flatMap { try? JSONDecoder().decode(RunPlan.self, from: $0) }
              continuation.resume(returning: run)
            },
            errorHandler: { _ in continuation.resume(returning: nil) }
          )
        }
      }
      try? await Task.sleep(for: .milliseconds(250))
    }
    return nil
  }

  func takeStrengthStart() async -> (workoutId: String, scope: String)? {
    let session = WCSession.default
    for _ in 0..<40 {
      if reachable {
        let epoch = freshnessEpoch
        return await withCheckedContinuation { continuation in
          session.sendMessage(
            ["takeStrengthStart": true],
            replyHandler: { [weak self] fields in
              let packet = PhonePacket(fields)
              let workoutId = fields["workoutId"] as? String
              let scope = fields["scope"] as? String
              let matched = workoutId != nil && scope != nil
              Task { @MainActor in
                let confirmed = matched && self?.freshnessEpoch == epoch
                self?.apply(packet, freshness: confirmed ? .confirmed : .cached)
                if confirmed, let workoutId, let scope {
                  continuation.resume(returning: (workoutId, scope))
                } else {
                  continuation.resume(returning: nil)
                }
              }
            },
            errorHandler: { _ in continuation.resume(returning: nil) }
          )
        }
      }
      try? await Task.sleep(for: .milliseconds(250))
    }
    return nil
  }

  func refresh() {
    Task { _ = await fetchFreshSnapshot() }
  }

  /// Requests the latest snapshot from iPhone and returns true if iPhone replied.
  func fetchFreshSnapshot(workoutId: String? = nil) async -> Bool {
    let session = WCSession.default
    guard reachable, !sending else { return false }
    if refreshing {
      let matchesRequest =
        refreshingEpoch == freshnessEpoch && (workoutId == nil || refreshingWorkoutId == workoutId)
      let result = await withCheckedContinuation { continuation in
        refreshWaiters.append { continuation.resume(returning: $0) }
      }
      if matchesRequest { return result }
      guard reachable, !sending else { return false }
      return await fetchFreshSnapshot(workoutId: workoutId)
    }
    refreshing = true
    let watchToken = UUID().uuidString
    let epoch = refreshTracker.beginRefresh(token: watchToken)
    refreshingEpoch = epoch
    refreshingWorkoutId = workoutId
    var payload: [String: Any] = ["refresh": true, "watchToken": watchToken]
    if let workoutId { payload["workoutId"] = workoutId }
    return await withCheckedContinuation { continuation in
      refreshWaiters.append { continuation.resume(returning: $0) }
      session.sendMessage(
        payload,
        replyHandler: { [weak self] fields in
          let packet = PhonePacket(fields)
          let explicitFresh = fields["fresh"] as? Bool
          let timedOut = fields["timedOut"] as? Bool == true
          let checked = Self.disposition(from: fields)
          Task { @MainActor in
            guard let self else { return }
            self.refreshing = false
            self.refreshingWorkoutId = nil
            let sameEpoch = epoch == self.freshnessEpoch
            let freshness: SnapshotFreshness =
              sameEpoch ? self.replyFreshness(for: packet, explicitFresh: explicitFresh) : .cached
            self.refreshTracker.completeDirectReply(
              token: watchToken, keepForLatePush: sameEpoch && timedOut && freshness == .cached
            )
            if !(timedOut && sameEpoch && self.confirmedFresh && packet.sequence <= self.sequence) {
              self.apply(packet, freshness: freshness, checkedDisposition: freshness == .confirmed ? checked : nil)
            }
            let waiters = self.refreshWaiters
            self.refreshWaiters.removeAll()
            for waiter in waiters { waiter(freshness != .cached) }
          }
        },
        errorHandler: { [weak self] _ in
          Task { @MainActor in
            guard let self else { return }
            self.refreshing = false
            self.refreshingWorkoutId = nil
            self.refreshTracker.completeDirectReply(token: watchToken, keepForLatePush: false)
            let waiters = self.refreshWaiters
            self.refreshWaiters.removeAll()
            for waiter in waiters { waiter(false) }
          }
        }
      )
    }
  }

  func dismissCommandErrors() {
    showCommandErrors = false
    message = nil
  }

  func send(_ command: WorkoutCommand, from shown: WorkoutSnapshot) {
    guard !sending, let scope = shown.scope, let identity = shown.identity,
      scope == snapshot?.scope, identity == snapshot?.identity
    else { return }
    showCommandErrors = true
    guard reachable else {
      message = disconnected
      return
    }
    let request: WorkoutRequest
    if let retry, retry.scope == scope, retry.identity == identity, retry.command == command {
      request = retry
    } else {
      request = WorkoutRequest(scope: scope, identity: identity, command: command)
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    guard let data = try? encoder.encode(request), let json = String(data: data, encoding: .utf8) else { return }
    retry = request
    message = nil
    sending = true
    let epoch = freshnessEpoch
    WCSession.default.sendMessage(
      ["request": json],
      replyHandler: { [weak self] fields in
        let packet = PhonePacket(fields)
        Task { @MainActor in
          guard let self else { return }
          let freshness: SnapshotFreshness =
            packet.error == nil && epoch == self.freshnessEpoch && self.confirmedFresh ? .confirmed : .cached
          self.apply(packet, freshness: freshness)
          self.sending = false
          if self.showCommandErrors { self.message = packet.error }
          if packet.error == nil {
            self.retry = nil
            WKInterfaceDevice.current().play(.success)
          }
          if freshness == .cached { self.refresh() }
        }
      },
      errorHandler: { [weak self] _ in
        Task { @MainActor in
          guard let self else { return }
          self.sending = false
          if self.showCommandErrors { self.message = self.disconnected }
          self.refresh()
        }
      }
    )
  }

  nonisolated func session(
    _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?
  ) {
    let packet = PhonePacket(session.receivedApplicationContext)
    let reachable = session.isReachable
    Task { @MainActor in
      apply(packet, freshness: .cached)
      self.reachable = reachable
      refresh()
    }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    let reachable = session.isReachable
    Task { @MainActor in
      self.reachable = reachable
      if reachable {
        refresh()
      } else {
        invalidateFreshness()
      }
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    let packet = PhonePacket(message)
    let explicitFresh = message["fresh"] as? Bool == true
    let watchToken = message["watchToken"] as? String
    let checked = Self.disposition(from: message)
    Task { @MainActor in
      if explicitFresh, packet.error == nil, refreshTracker.acceptLatePush(token: watchToken) {
        apply(packet, freshness: .confirmed, checkedDisposition: checked)
      } else {
        apply(packet, freshness: confirmedFresh ? .confirmed : .cached)
      }
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    let packet = PhonePacket(applicationContext)
    Task { @MainActor in
      let freshness: SnapshotFreshness = confirmedFresh ? .confirmed : .cached
      apply(packet, freshness: freshness)
      if freshness == .cached { refresh() }
    }
  }
}

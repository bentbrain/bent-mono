import Foundation

enum WatchSessionOwner: Equatable, Sendable {
  case recovering
  case run
  case strength
}

/// Exclusive ownership of watchOS's single HKWorkoutSession across startup
/// recovery, run workouts, and strength workouts.
struct WatchSessionLock: Equatable, Sendable {
  private(set) var owner: WatchSessionOwner?

  var isBusy: Bool { owner != nil }

  mutating func begin(_ candidate: WatchSessionOwner) -> Bool {
    guard owner == nil else { return false }
    owner = candidate
    return true
  }

  /// Atomically transfers ownership from recovery to a concrete workout owner
  /// without leaving an unlocked window in between.
  mutating func handoffRecovery(to next: WatchSessionOwner) -> Bool {
    guard owner == .recovering, next != .recovering else { return false }
    owner = next
    return true
  }

  mutating func end(_ current: WatchSessionOwner) {
    if owner == current {
      owner = nil
    }
  }
}

/// Shared main-actor coordinator ensuring recovery, run sessions, and strength
/// sessions never compete for watchOS's single active HKWorkoutSession.
@MainActor
final class WatchSessionCoordinator {
  private var lock = WatchSessionLock()
  private var idleHandlers: [() -> Void] = []

  var isBusy: Bool { lock.isBusy }

  func onIdle(_ handler: @escaping () -> Void) {
    idleHandlers.append(handler)
  }

  func begin(_ owner: WatchSessionOwner) -> Bool {
    lock.begin(owner)
  }

  func handoffRecovery(to next: WatchSessionOwner) -> Bool {
    lock.handoffRecovery(to: next)
  }

  func end(_ owner: WatchSessionOwner) {
    let wasBusy = lock.isBusy
    lock.end(owner)
    if wasBusy && !lock.isBusy {
      for handler in idleHandlers { handler() }
    }
  }
}

/// Tracks Watch refresh tokens within the current freshness epoch so a delayed
/// iPhone reconciliation push can confirm the session without letting stale
/// pushes across reachability loss or re-foregrounding confirm a newer epoch.
struct WatchRefreshTracker: Equatable, Sendable {
  private(set) var epoch = 0
  private var tokens: [String: Int] = [:]

  mutating func beginRefresh(token: String) -> Int {
    if tokens.count >= 16 { tokens.removeAll() }
    tokens[token] = epoch
    return epoch
  }

  mutating func completeDirectReply(token: String, keepForLatePush: Bool) {
    if !keepForLatePush { tokens.removeValue(forKey: token) }
  }

  mutating func acceptLatePush(token: String?) -> Bool {
    guard let token, let tokenEpoch = tokens.removeValue(forKey: token) else { return false }
    return tokenEpoch == epoch
  }

  mutating func invalidate() {
    epoch += 1
    tokens.removeAll()
  }
}

/// Tracks bounded disposition-lookup passes so a snapshot that newly makes an exact
/// lookup necessary while a pass is already in flight triggers one follow-up pass on
/// exit without looping on repeated deliveries of the same state.
struct PendingLookupRetry: Equatable, Sendable {
  private(set) var running = false
  private(set) var queuedFollowUp = false
  private var lastNeededLookup = false

  mutating func beginPass(needsLookup: Bool) -> Bool {
    guard !running else { return false }
    running = true
    queuedFollowUp = false
    lastNeededLookup = needsLookup
    return true
  }

  /// Records a snapshot delivery; returns true if a new lookup pass should start now.
  mutating func noteDelivery(needsLookup: Bool) -> Bool {
    let newlyNeeded = !lastNeededLookup && needsLookup
    lastNeededLookup = needsLookup
    guard needsLookup else { return false }
    if running {
      if newlyNeeded { queuedFollowUp = true }
      return false
    }
    running = true
    queuedFollowUp = false
    return true
  }

  /// Marks the active pass complete; returns true if a queued follow-up pass should start.
  mutating func finishPass(stillNeedsLookup: Bool) -> Bool {
    running = false
    let shouldRestart = queuedFollowUp && stillNeedsLookup
    queuedFollowUp = false
    return shouldRestart
  }

  mutating func reset() {
    running = false
    queuedFollowUp = false
    lastNeededLookup = false
  }
}

enum StrengthTerminalDecision: String, Codable, Equatable, Sendable {
  case save
  case discard
}

enum StrengthStartMode: Equatable, Sendable {
  case automatic
  case phoneLaunch
  case manual
}

struct StrengthCheckpoint: Codable, Equatable, Sendable {
  let startedAt: Date
  let workoutId: String
  let scope: String
  let terminalDecision: StrengthTerminalDecision?
  let fromPendingFinish: Bool?
  let suppressRestart: Bool?
  let endDate: Date?
}

enum SnapshotFreshness: Equatable, Sendable {
  /// Cached launch context or an explicitly unconfirmed fallback (`fresh == false`).
  case cached
  /// Non-error reply from an older iPhone build that omits the `fresh` key.
  case legacyReply
  /// Explicitly confirmed fresh reply (`fresh == true`) or post-confirmation live push.
  case confirmed
}

/// Workout UUIDs compare without case: an older iPhone build queued Watch starts
/// under upper-case IDs, which Fitness stores and returns in lower case.
func workoutIdentity(_ workoutId: String) -> String {
  workoutId.lowercased()
}

struct WorkoutDisposition: Equatable, Sendable {
  let workoutId: String
  let finished: Bool
  let finishedAtMs: Double?

  init(workoutId: String, finished: Bool, finishedAtMs: Double? = nil) {
    self.workoutId = workoutIdentity(workoutId)
    self.finished = finished
    self.finishedAtMs = finishedAtMs
  }
}

struct StrengthSnapshotObservation: Equatable, Sendable {
  let scope: String?
  let workoutId: String?
  /// Present (possibly empty) from current iPhone builds; nil from older builds
  /// or unready startup snapshots.
  let finishedWorkoutIds: Set<String>?
  /// Finish timestamps (epoch ms) for recent finished workouts.
  let finishedWorkoutEndMs: [String: Double]
  /// True when the iPhone omitted older finished workout IDs from the Watch snapshot.
  let finishedWorkoutsTruncated: Bool
  /// Workout IDs with unconfirmed queued changes or conflicts on iPhone.
  let pendingWorkoutIds: Set<String>
  /// Exact phone lookup for a specific workout ID when history is truncated.
  let checkedDisposition: WorkoutDisposition?
  /// False for brief startup snapshots sent while the iPhone app is still loading.
  let isReady: Bool
  /// True once iPhone has completed a cloud load in this session (or on older builds that omit it).
  let isCloudLoaded: Bool
  /// Freshness of this snapshot from WatchConnectivity.
  let freshness: SnapshotFreshness

  init(
    scope: String?,
    workoutId: String?,
    finishedWorkoutIds: Set<String>?,
    finishedWorkoutEndMs: [String: Double] = [:],
    finishedWorkoutsTruncated: Bool = false,
    pendingWorkoutIds: Set<String> = [],
    checkedDisposition: WorkoutDisposition? = nil,
    isReady: Bool,
    isCloudLoaded: Bool = true,
    freshness: SnapshotFreshness = .confirmed
  ) {
    self.scope = scope
    self.workoutId = workoutId.map(workoutIdentity)
    self.finishedWorkoutIds = finishedWorkoutIds.map { Set($0.map(workoutIdentity)) }
    self.finishedWorkoutEndMs = Dictionary(
      finishedWorkoutEndMs.map { (workoutIdentity($0.key), $0.value) },
      uniquingKeysWith: { max($0, $1) }
    )
    self.finishedWorkoutsTruncated = finishedWorkoutsTruncated
    self.pendingWorkoutIds = Set(pendingWorkoutIds.map(workoutIdentity))
    self.checkedDisposition = checkedDisposition
    self.isReady = isReady
    self.isCloudLoaded = isCloudLoaded
    self.freshness = freshness
  }
}

struct StoppedRecoveryDecision: Equatable, Sendable {
  let save: Bool
  let suppressRestart: Bool
}

enum StrengthSessionAction: Equatable, Sendable {
  case none
  case start(workoutId: String, scope: String)
  case end(save: Bool, suppressRestart: Bool = false)
  case stopAndAwaitConfirmation
  case resolveDisposition(workoutId: String)
}

/// Pure lifecycle state for deciding when Apple Watch should start, keep,
/// save or discard its HealthKit strength workout session.
struct StrengthSessionState: Equatable, Sendable {
  private(set) var hasSession = false
  private(set) var activeWorkoutId: String?
  private(set) var activeScope: String?
  private(set) var suppressedWorkoutId: String?
  /// Workouts whose recording was saved when the iPhone's sign-in ended. None
  /// of them starts recording again by itself, whatever account signs in
  /// meanwhile; Record to Apple Health or a confirmed finish removes one.
  /// IDs are kept in lower case and compared without case, since a workout
  /// started on the Watch can come back from Fitness in lower case.
  private(set) var keptAtSignOut: [String]
  static let keptAtSignOutLimit = 20

  init(suppressedWorkoutId: String? = nil, keptAtSignOut: [String] = []) {
    self.suppressedWorkoutId = suppressedWorkoutId.map(workoutIdentity)
    self.keptAtSignOut = Array(keptAtSignOut.map { $0.lowercased() }.suffix(Self.keptAtSignOutLimit))
  }

  /// Records that `workoutId`'s recording was saved because the sign-in ended.
  mutating func keepAtSignOut(_ workoutId: String) {
    let workoutId = workoutId.lowercased()
    keptAtSignOut.removeAll { $0 == workoutId }
    keptAtSignOut.append(workoutId)
    keptAtSignOut = Array(keptAtSignOut.suffix(Self.keptAtSignOutLimit))
  }

  /// Stops the active workout from starting again by itself once its stopped
  /// recording is saved or discarded. A recording stopped because the iPhone
  /// signed out or changed account stays stopped until Record to Apple Health.
  mutating func suppressAfterRecovery(observation: StrengthSnapshotObservation?) {
    guard let activeWorkoutId else { return }
    suppressedWorkoutId = activeWorkoutId
    // A recording recovered without its sign-in has no scope to compare.
    if observation?.scope == nil || observation?.scope != activeScope { keepAtSignOut(activeWorkoutId) }
  }

  /// Called when the recording stops to ask what to do with it, and with each
  /// snapshot while it waits. Once a confirmed snapshot shows another sign-in,
  /// the workout is kept from starting again by itself, whatever the person
  /// chooses and whichever sign-in returns first.
  mutating func noteStop(observation: StrengthSnapshotObservation?) {
    guard let activeWorkoutId, let observation, observation.freshness == .confirmed,
      observation.scope != activeScope
    else { return }
    keepAtSignOut(activeWorkoutId)
  }

  mutating func markStarted(workoutId: String, scope: String) {
    let workoutId = workoutIdentity(workoutId)
    hasSession = true
    activeWorkoutId = workoutId
    activeScope = scope
    if suppressedWorkoutId == workoutId {
      suppressedWorkoutId = nil
    }
  }

  mutating func markRecovered(workoutId: String?, scope: String?) {
    hasSession = true
    activeWorkoutId = workoutId.map(workoutIdentity)
    activeScope = scope
  }

  mutating func markEnded(suppressCurrent: Bool) {
    if suppressCurrent, let activeWorkoutId {
      suppressedWorkoutId = activeWorkoutId
    }
    hasSession = false
    activeWorkoutId = nil
    activeScope = nil
  }

  mutating func suppress(workoutId: String) {
    suppressedWorkoutId = workoutIdentity(workoutId)
  }

  mutating func allowRestart(for workoutId: String) {
    if suppressedWorkoutId == workoutIdentity(workoutId) {
      suppressedWorkoutId = nil
    }
    keptAtSignOut.removeAll { $0 == workoutId.lowercased() }
  }

  /// Refreshes the active scope after an iPhone restart for the same workout,
  /// and clears manual-stop suppression only on confirmed live transitions.
  mutating func syncIdentity(from observation: StrengthSnapshotObservation?) {
    if let observation, observation.freshness == .confirmed, observation.isCloudLoaded,
      let finished = observation.finishedWorkoutIds {
      let done = Set(finished.map { $0.lowercased() })
      let pending = Set(observation.pendingWorkoutIds.map { $0.lowercased() })
      keptAtSignOut.removeAll { done.contains($0) && !pending.contains($0) }
    }
    if let suppressed = suppressedWorkoutId, let observation, observation.freshness == .confirmed {
      let suppressedPending = observation.pendingWorkoutIds.contains(suppressed)
      let startedOther =
        observation.isCloudLoaded && !suppressedPending
        && observation.workoutId.map { $0 != suppressed && !observation.pendingWorkoutIds.contains($0) } == true
      let confirmedFinished =
        observation.isCloudLoaded && !suppressedPending
        && observation.finishedWorkoutIds?.contains(suppressed) == true
      // A sign-out keeps the suppression: a recording saved when the sign-in
      // ended doesn't start again by itself when the same workout returns.
      if startedOther || confirmedFinished {
        suppressedWorkoutId = nil
      }
    }
    guard hasSession, observation?.freshness == .confirmed,
      let activeWorkoutId,
      let scope = observation?.scope,
      observation?.workoutId == activeWorkoutId
    else { return }
    activeScope = scope
  }

  private func shouldSaveEndedWorkout(_ activeWorkoutId: String, observation: StrengthSnapshotObservation) -> Bool? {
    guard let finishedIds = observation.finishedWorkoutIds else {
      // Older iPhone builds omit finishedWorkoutIds; save rather than discarding completed work.
      return true
    }
    if finishedIds.contains(activeWorkoutId) {
      return true
    }
    if observation.finishedWorkoutsTruncated {
      if let checked = observation.checkedDisposition, checked.workoutId == activeWorkoutId {
        return checked.finished
      }
      return nil
    }
    return false
  }

  func action(
    for observation: StrengthSnapshotObservation?,
    isForeground: Bool,
    sessionBusy: Bool
  ) -> StrengthSessionAction {
    if hasSession {
      guard let observation else { return .none }
      // A workout UUID in pendingWorkoutIds or finishedWorkoutIds can only come from a snapshot
      // after this workout was created. When it is no longer active because of a pending offline
      // finish or discard (or an unconfirmed/cached finish), stop collecting immediately and defer
      // the final save/discard decision until sync settles.
      if let activeWorkoutId,
        observation.isReady,
        observation.scope != nil,
        observation.workoutId != activeWorkoutId,
        observation.pendingWorkoutIds.contains(activeWorkoutId)
          || (observation.finishedWorkoutIds?.contains(activeWorkoutId) == true
            && (observation.freshness == .cached || !observation.isCloudLoaded)) {
        return .stopAndAwaitConfirmation
      }
      // Never end or discard an active or recovered session from a cached launch context.
      guard observation.freshness != .cached else { return .none }
      // The iPhone's sign-in ended. The Apple Health recording holds no
      // Fitness account data, so it is saved rather than thrown away, and
      // isn't restarted by itself if the same workout comes back.
      guard observation.scope != nil else { return .end(save: true, suppressRestart: true) }
      if let activeWorkoutId {
        if observation.workoutId == activeWorkoutId {
          return .none
        }
        guard observation.isReady, observation.isCloudLoaded,
          !observation.pendingWorkoutIds.contains(activeWorkoutId)
        else { return .none }
        guard let save = shouldSaveEndedWorkout(activeWorkoutId, observation: observation) else {
          return .resolveDisposition(workoutId: activeWorkoutId)
        }
        // A workout missing from another sign-in's records may belong to
        // another account, so the person chooses instead of a discard.
        if !save && observation.scope != activeScope { return .stopAndAwaitConfirmation }
        return .end(save: save)
      }
      // A recovered session without a known workout ID never attaches to another
      // workout; once the phone reports live ready state, end and save it cleanly.
      guard observation.isReady, observation.isCloudLoaded else { return .none }
      return .end(save: true)
    }

    guard !sessionBusy, isForeground,
      let observation, observation.freshness == .confirmed, observation.isCloudLoaded,
      let scope = observation.scope,
      let workoutId = observation.workoutId,
      !observation.pendingWorkoutIds.contains(workoutId),
      workoutId != suppressedWorkoutId,
      !keptAtSignOut.contains(workoutId.lowercased())
    else { return .none }
    return .start(workoutId: workoutId, scope: scope)
  }

  /// Resolves the HealthKit end timestamp using the workout's recorded `finishedAt`
  /// when available, clamped to `[startedAt, fallback]`.
  func resolvedEndDate(
    startedAt: Date?,
    fallback: Date,
    observation: StrengthSnapshotObservation?
  ) -> Date {
    guard let activeWorkoutId else { return fallback }
    let checkedMs: Double? =
      observation?.checkedDisposition?.workoutId == activeWorkoutId &&
      observation?.checkedDisposition?.finished == true
      ? observation?.checkedDisposition?.finishedAtMs
      : nil
    guard let finishedMs = observation?.finishedWorkoutEndMs[activeWorkoutId] ?? checkedMs,
      finishedMs.isFinite
    else { return fallback }
    let finished = Date(timeIntervalSince1970: finishedMs / 1000)
    let clampedLow = startedAt.map { max($0, finished) } ?? finished
    return min(fallback, clampedLow)
  }

  /// Decides whether a recovered or stopped session should be saved, discarded,
  /// or wait for confirmed phone state (`nil`).
  func recoveredStoppedDecision(
    for observation: StrengthSnapshotObservation?,
    checkpointDecision: StrengthTerminalDecision?,
    fromPendingFinish: Bool = false,
    checkpointSuppressRestart: Bool = false
  ) -> StoppedRecoveryDecision? {
    if let checkpointDecision {
      let shouldSuppress =
        checkpointSuppressRestart || (activeWorkoutId != nil && suppressedWorkoutId == activeWorkoutId)
      return StoppedRecoveryDecision(save: checkpointDecision == .save, suppressRestart: shouldSuppress)
    }
    guard let observation, observation.freshness != .cached else { return nil }
    if observation.scope == nil {
      // Signed out: keep the recording. A finish or discard still waiting on
      // the iPhone can't be checked now, so it waits for the next sign-in or
      // for the person to choose on the Watch.
      return fromPendingFinish ? nil : StoppedRecoveryDecision(save: true, suppressRestart: true)
    }
    guard observation.isReady, observation.isCloudLoaded else { return nil }
    if let activeWorkoutId {
      if observation.pendingWorkoutIds.contains(activeWorkoutId) {
        return nil
      }
      if observation.workoutId != activeWorkoutId {
        guard let save = shouldSaveEndedWorkout(activeWorkoutId, observation: observation),
          save || observation.scope == activeScope
        else { return nil }
        return StoppedRecoveryDecision(save: save, suppressRestart: false)
      }
      if fromPendingFinish {
        return nil
      }
      return StoppedRecoveryDecision(save: true, suppressRestart: true)
    }
    return StoppedRecoveryDecision(save: true, suppressRestart: false)
  }

  /// Returns true when a stopped pending session still needs an exact phone lookup
  /// because history is truncated and the workout is no longer active or pending.
  func needsPendingLookup(for observation: StrengthSnapshotObservation?) -> Bool {
    guard let activeWorkoutId,
      let observation,
      observation.isReady,
      observation.isCloudLoaded,
      observation.scope != nil,
      observation.workoutId != activeWorkoutId,
      !observation.pendingWorkoutIds.contains(activeWorkoutId),
      observation.finishedWorkoutsTruncated,
      observation.finishedWorkoutIds?.contains(activeWorkoutId) != true,
      observation.checkedDisposition?.workoutId != activeWorkoutId
    else { return false }
    return true
  }
}

extension StrengthSessionState {
  private static let suppressedKey = "build.bent.fitness.suppressedStrengthWorkoutId"
  private static let keptAtSignOutKey = "build.bent.fitness.strengthWorkoutsKeptAtSignOut"

  /// The restart suppression this Watch saved.
  static func saved(in defaults: UserDefaults = .standard) -> StrengthSessionState {
    StrengthSessionState(
      suppressedWorkoutId: defaults.string(forKey: suppressedKey),
      keptAtSignOut: defaults.stringArray(forKey: keptAtSignOutKey) ?? []
    )
  }

  /// Saves the restart suppression, so it outlasts the Watch app.
  func save(in defaults: UserDefaults = .standard) {
    defaults.set(suppressedWorkoutId, forKey: Self.suppressedKey)
    defaults.set(keptAtSignOut, forKey: Self.keptAtSignOutKey)
  }
}

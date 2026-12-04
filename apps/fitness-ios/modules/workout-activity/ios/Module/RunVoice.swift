import AVFAudio
import UIKit

/// Speaks Watch run cues on this iPhone, mixing with whatever it is playing.
///
/// Each cue has one owner. The Watch first offers a cue, and this iPhone answers at
/// once whether it can play it: through headphones or other Bluetooth audio, or
/// through any output when the runner keeps the Watch silent. Only after the Watch
/// hands the cue over does this iPhone speak it, so a late or lost answer can't make
/// both devices speak. A handed-over cue goes back to the Watch only when this iPhone
/// knows it didn't play. When the Watch asks about a cue this iPhone can't account
/// for, the answer is unknown and the Watch stays quiet.
///
/// Announcements play in full and in order. Pace feedback gives way to them.
@MainActor
final class RunVoice: NSObject, AVSpeechSynthesizerDelegate {
  static let shared = RunVoice()

  private final class Cue {
    let text: String
    let announcement: Bool
    /// Plays through the speaker too, for a Watch that stays silent.
    let anyOutput: Bool
    let offeredAt: Date
    /// True once the cue played here, false once it went back to the Watch.
    private(set) var result: Bool?
    private(set) var answeredAt: Date?
    private var waiters: [(Bool) -> Void] = []

    init(text: String, announcement: Bool, anyOutput: Bool, offeredAt: Date) {
      self.text = text
      self.announcement = announcement
      self.anyOutput = anyOutput
      self.offeredAt = offeredAt
    }

    var answered: Bool { result != nil }

    /// Calls `waiter` with the result, now or once it is known.
    func wait(_ waiter: @escaping (Bool) -> Void) {
      if let result {
        waiter(result)
      } else {
        waiters.append(waiter)
      }
    }

    func answer(_ value: Bool) {
      guard result == nil else { return }
      result = value
      answeredAt = Date()
      for waiter in waiters { waiter(value) }
      waiters = []
    }
  }

  /// Records which utterances began speaking. The synthesizer reports a start on its
  /// own thread, so the record is made there, before the main actor hears about it.
  private final class StartLedger: @unchecked Sendable {
    private let lock = NSLock()
    private var started: Set<ObjectIdentifier> = []
    private var abandoned: Set<ObjectIdentifier> = []

    /// Records that speech started, unless the cue already went back to the Watch.
    func start(_ utterance: AVSpeechUtterance) -> Bool {
      lock.withLock {
        guard !abandoned.contains(ObjectIdentifier(utterance)) else { return false }
        started.insert(ObjectIdentifier(utterance))
        return true
      }
    }

    /// Settles an utterance that is being stopped. Returns true when it began
    /// speaking. Otherwise a later start report is ignored, and the cue can go back.
    func settle(_ utterance: AVSpeechUtterance) -> Bool {
      lock.withLock {
        let id = ObjectIdentifier(utterance)
        if started.contains(id) { return true }
        abandoned.insert(id)
        return false
      }
    }

    func hasStarted(_ utterance: AVSpeechUtterance) -> Bool {
      lock.withLock { started.contains(ObjectIdentifier(utterance)) }
    }

    func forget(_ utterance: AVSpeechUtterance) {
      lock.withLock {
        started.remove(ObjectIdentifier(utterance))
        abandoned.remove(ObjectIdentifier(utterance))
      }
    }
  }

  /// Seconds the speech synthesizer has to start before the cue goes back to the Watch.
  private static let startTimeout = 1.5
  /// Seconds a stopped utterance has to report a start already under way.
  private static let stopGrace = 0.25
  /// Seconds an offered cue waits for the Watch to hand it over.
  private static let offerLifetime = 10.0
  /// Seconds a settled cue's result stays available to the Watch.
  private static let resultLifetime = 60.0
  /// Outputs a runner wears or chose for their own audio. iOS reports Bluetooth
  /// earbuds and speakers alike, and cues follow the route the runner's audio uses.
  /// The built-in speaker, car audio and AirPlay play aloud, so cues go there only
  /// when the Watch stays silent.
  private static let headphonePorts: Set<AVAudioSession.Port> = [
    .headphones, .bluetoothA2DP, .bluetoothLE, .bluetoothHFP,
  ]

  private let speech = AVSpeechSynthesizer()
  private let audio = AVAudioSession.sharedInstance()
  private let ledger = StartLedger()
  private var offered: [String: Cue] = [:]
  private var handedOver: [String: Cue] = [:]
  private var current: (utterance: AVSpeechUtterance, cue: Cue)?
  private var queued: [Cue] = []
  private var backgroundTask = UIBackgroundTaskIdentifier.invalid

  private override init() {
    super.init()
    speech.delegate = self
    speech.usesApplicationAudioSession = true
  }

  private var headphonesConnected: Bool {
    audio.currentRoute.outputs.contains { Self.headphonePorts.contains($0.portType) }
  }

  /// Answers whether this iPhone can play a cue sent at `at`, no more than `maxAge`
  /// seconds ago. The Watch keeps the cue unless it then hands it over with `handOver`.
  func offer(
    id: String, text: String, at: Double, announcement: Bool, anyOutput: Bool, maxAge: Double = 2
  ) -> Bool {
    let now = Date()
    offered = offered.filter { now.timeIntervalSince($0.value.offeredAt) < Self.offerLifetime }
    // Unsettled cues stay until they play or go back.
    handedOver = handedOver.filter { entry in
      entry.value.answeredAt.map { now.timeIntervalSince($0) < Self.resultLifetime } ?? true
    }
    guard now.timeIntervalSince1970 - at < maxAge, anyOutput || headphonesConnected else { return false }
    offered[id] = Cue(text: text, announcement: announcement, anyOutput: anyOutput, offeredAt: now)
    return true
  }

  /// Takes a cue the Watch has handed over. Answers true once it starts, or when it is
  /// pace feedback that gives way to an announcement, and false when it can't play
  /// here, so the Watch speaks it.
  func handOver(id: String, spoken: @escaping (Bool) -> Void) {
    guard let cue = offered.removeValue(forKey: id),
      Date().timeIntervalSince(cue.offeredAt) < Self.offerLifetime
    else {
      spoken(false)
      return
    }
    handedOver[id] = cue
    cue.wait(spoken)
    if let current {
      if current.cue.announcement {
        if cue.announcement {
          queued.append(cue)
        } else {
          cue.answer(true)
        }
        return
      }
      // Pace feedback gives way. It counts as spoken: it began or is no longer current.
      self.current = nil
      speech.stopSpeaking(at: .immediate)
      current.cue.answer(true)
    }
    play(cue)
  }

  /// Answers what became of a cue whose hand-over answer the Watch didn't receive:
  /// true or false once known, or nil when this iPhone can't account for it, for
  /// example after it restarted. An offer still waiting can't be handed over afterwards.
  func status(id: String, spoken: @escaping (Bool?) -> Void) {
    if let cue = handedOver[id] {
      cue.wait(spoken)
    } else if offered.removeValue(forKey: id) != nil {
      spoken(false)
    } else {
      spoken(nil)
    }
  }

  /// Plays a cue from a Watch release that sends it in one message and never speaks
  /// it itself. Such cues play through any output and queue in order, as before.
  func speakForEarlierWatch(text: String, at: Double) {
    let id = UUID().uuidString
    guard offer(id: id, text: text, at: at, announcement: true, anyOutput: true, maxAge: 8) else { return }
    handOver(id: id) { _ in }
  }

  /// Stops every cue. The Watch has turned voice off or paused, so none go back to it.
  func cancel() {
    stop(returning: false)
  }

  /// Stops every cue. With `returning`, those that didn't start go back to the Watch.
  private func stop(returning: Bool) {
    offered = [:]
    let waiting = queued
    queued = []
    if let current {
      self.current = nil
      speech.stopSpeaking(at: .immediate)
      current.cue.answer(!returning || ledger.settle(current.utterance))
    }
    for cue in waiting { cue.answer(!returning) }
    releaseAudio()
  }

  private func play(_ cue: Cue) {
    do {
      // Ducking also mixes audio. Avoid interruptSpokenAudioAndMixWithOthers:
      // it pauses podcasts and audiobooks while a prompt is playing.
      try audio.setCategory(.playback, mode: .voicePrompt, options: [.mixWithOthers, .duckOthers])
      try audio.setActive(true)
    } catch {
      cue.answer(false)
      playNext()
      return
    }
    // Headphones can disconnect while a cue waits, and activation can change the route.
    guard cue.anyOutput || headphonesConnected else {
      cue.answer(false)
      playNext()
      return
    }
    if backgroundTask == .invalid {
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Run coaching") { [weak self] in
        // iOS is ending background time: the Watch speaks what didn't start.
        Task { @MainActor in self?.stop(returning: true) }
      }
    }
    let utterance = AVSpeechUtterance(string: cue.text)
    current = (utterance, cue)
    speech.speak(utterance)
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(Self.startTimeout))
      await self?.startTimedOut(utterance)
    }
  }

  /// Stops an utterance that hasn't reported a start, then hands its cue back unless
  /// speech began before it stopped.
  private func startTimedOut(_ utterance: AVSpeechUtterance) async {
    guard let current, current.utterance === utterance, !current.cue.answered, !ledger.hasStarted(utterance)
    else { return }
    speech.stopSpeaking(at: .immediate)
    try? await Task.sleep(for: .seconds(Self.stopGrace))
    guard let current = self.current, current.utterance === utterance else { return }
    self.current = nil
    let spoke = ledger.settle(utterance)
    if !spoke { ledger.forget(utterance) }
    current.cue.answer(spoke)
    playNext()
  }

  private func playNext() {
    if queued.isEmpty {
      releaseAudio()
    } else {
      play(queued.removeFirst())
    }
  }

  private func releaseAudio() {
    try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    if backgroundTask != .invalid {
      UIApplication.shared.endBackgroundTask(backgroundTask)
      backgroundTask = .invalid
    }
  }

  private func started(_ utterance: AVSpeechUtterance) {
    guard let current, current.utterance === utterance else { return }
    current.cue.answer(true)
  }

  /// A finished utterance was heard. A cancelled one counts as heard only if it started.
  private func ended(_ utterance: AVSpeechUtterance, finished: Bool) {
    let spoke = finished || ledger.settle(utterance)
    ledger.forget(utterance)
    guard let current, current.utterance === utterance else { return }
    self.current = nil
    current.cue.answer(spoke)
    playNext()
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
    guard ledger.start(utterance) else { return }
    Task { @MainActor in started(utterance) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance, finished: true) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance, finished: false) }
  }
}

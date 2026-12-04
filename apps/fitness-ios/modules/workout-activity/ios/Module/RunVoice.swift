import AVFAudio
import UIKit

/// Speaks Watch run cues on this iPhone, mixing with whatever it is playing.
///
/// Each cue has one owner. The Watch first offers a cue, and this iPhone answers at
/// once whether it can play it: through headphones or other Bluetooth audio, or
/// through any output when the runner keeps the Watch silent. Only after the Watch
/// hands the cue over does this iPhone speak it, so a late or lost answer can't make
/// both devices speak. A handed-over cue that can't start goes back to the Watch, and
/// the Watch can ask what became of a cue whose answer it didn't receive.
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
    /// True once the cue started here, false once it went back to the Watch.
    private(set) var result: Bool?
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
      for waiter in waiters { waiter(value) }
      waiters = []
    }
  }

  /// Decides between speech starting and the start timeout, whichever comes first.
  /// The synthesizer reports a start on its own thread, so the decision can't wait
  /// for the main actor.
  private final class StartLedger: @unchecked Sendable {
    private let lock = NSLock()
    private var started: Set<ObjectIdentifier> = []
    private var abandoned: Set<ObjectIdentifier> = []

    /// Records that speech started. False when the cue had already gone back to the Watch.
    func start(_ utterance: AVSpeechUtterance) -> Bool {
      lock.withLock {
        guard !abandoned.contains(ObjectIdentifier(utterance)) else { return false }
        started.insert(ObjectIdentifier(utterance))
        return true
      }
    }

    /// Gives up on a cue that hasn't started. False when speech started first.
    func abandon(_ utterance: AVSpeechUtterance) -> Bool {
      lock.withLock {
        guard !started.contains(ObjectIdentifier(utterance)) else { return false }
        abandoned.insert(ObjectIdentifier(utterance))
        return true
      }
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
  /// Seconds an offered cue waits for the Watch to hand it over.
  private static let offerLifetime = 10.0
  /// Seconds a handed-over cue's result stays available to the Watch.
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

  /// Answers whether this iPhone can play a cue sent at `at`. The Watch keeps the cue
  /// unless it then hands it over with `handOver`.
  func offer(
    id: String, text: String, at: Double, announcement: Bool, anyOutput: Bool
  ) -> Bool {
    let now = Date()
    offered = offered.filter { now.timeIntervalSince($0.value.offeredAt) < Self.offerLifetime }
    handedOver = handedOver.filter { now.timeIntervalSince($0.value.offeredAt) < Self.resultLifetime }
    guard now.timeIntervalSince1970 - at < 2, anyOutput || headphonesConnected else { return false }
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
      self.current = nil
      current.cue.answer(true)
      speech.stopSpeaking(at: .immediate)
    }
    play(cue)
  }

  /// Answers what became of a cue whose hand-over answer the Watch didn't receive.
  /// A cue this iPhone never took can't be handed over afterwards.
  func status(id: String, spoken: @escaping (Bool) -> Void) {
    if let cue = handedOver[id] {
      cue.wait(spoken)
    } else {
      offered.removeValue(forKey: id)
      spoken(false)
    }
  }

  /// Plays a cue from a Watch that sends it in one message, as earlier releases do.
  func speak(text: String, at: Double, announcement: Bool, anyOutput: Bool, spoken: @escaping (Bool) -> Void) {
    let id = UUID().uuidString
    if offer(id: id, text: text, at: at, announcement: announcement, anyOutput: anyOutput) {
      handOver(id: id, spoken: spoken)
    } else {
      spoken(false)
    }
  }

  /// Stops every cue. The Watch has turned voice off or paused, so none go back to it.
  func cancel() {
    stop(returning: false)
  }

  /// Stops every cue. With `returning`, those that haven't started go back to the Watch.
  private func stop(returning: Bool) {
    offered = [:]
    let unplayed = queued + [current?.cue].compactMap { $0 }
    queued = []
    if current != nil {
      current = nil
      speech.stopSpeaking(at: .immediate)
    }
    // A cue that already started keeps its answer.
    for cue in unplayed { cue.answer(!returning) }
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
        // iOS is ending background time: the Watch speaks what hasn't started.
        Task { @MainActor in self?.stop(returning: true) }
      }
    }
    let utterance = AVSpeechUtterance(string: cue.text)
    current = (utterance, cue)
    speech.speak(utterance)
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(Self.startTimeout))
      guard let self, let current = self.current, current.utterance === utterance, !current.cue.answered
      else { return }
      guard self.ledger.abandon(utterance) else {
        // Speech started and its report is still on the way.
        current.cue.answer(true)
        return
      }
      // Speech hasn't started on this iPhone: hand the cue back to the Watch.
      self.current = nil
      current.cue.answer(false)
      self.speech.stopSpeaking(at: .immediate)
      self.playNext()
    }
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

  private func ended(_ utterance: AVSpeechUtterance) {
    ledger.forget(utterance)
    guard let current, current.utterance === utterance else { return }
    self.current = nil
    current.cue.answer(false)
    playNext()
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
    guard ledger.start(utterance) else { return }
    Task { @MainActor in started(utterance) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }
}

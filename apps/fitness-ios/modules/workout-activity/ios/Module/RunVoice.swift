import AVFAudio
import UIKit

/// Speaks Watch run cues through headphones connected to this iPhone, mixing with
/// whatever it is playing. Announcements play in full and in order; pace feedback
/// gives way to them. The Watch speaks any cue this iPhone doesn't handle, unless the
/// runner keeps it silent: then this iPhone also speaks through its speaker.
@MainActor
final class RunVoice: NSObject, AVSpeechSynthesizerDelegate {
  static let shared = RunVoice()

  private final class Cue {
    let text: String
    let announcement: Bool
    /// Plays through the speaker too, for a Watch that stays silent.
    let anyOutput: Bool
    /// The latest moment speech can start here. The Watch speaks the cue itself after that.
    let deadline: Date
    private var handled: ((Bool) -> Void)?

    init(text: String, announcement: Bool, anyOutput: Bool, deadline: Date, handled: @escaping (Bool) -> Void) {
      self.text = text
      self.announcement = announcement
      self.anyOutput = anyOutput
      self.deadline = deadline
      self.handled = handled
    }

    var answered: Bool { handled == nil }

    func answer(_ value: Bool) {
      handled?(value)
      handled = nil
    }
  }

  /// Seconds the speech synthesizer has to start before the Watch speaks instead.
  private static let startTimeout = 1.5
  /// Seconds after a cue arrives that it can still start here. The Watch accepts a
  /// reply for 5 seconds after sending, and this iPhone takes cues up to 2 seconds
  /// old, so every answer reaches the Watch before it speaks the cue itself.
  private static let startWindow = 2.5
  /// Outputs only the runner hears. Car audio, AirPlay and the speaker play aloud.
  private static let headphonePorts: Set<AVAudioSession.Port> = [
    .headphones, .bluetoothA2DP, .bluetoothLE, .bluetoothHFP,
  ]

  private let speech = AVSpeechSynthesizer()
  private let audio = AVAudioSession.sharedInstance()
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

  /// Answers true once the cue starts playing here, and false when the Watch should speak it.
  /// Pace feedback that arrives during an announcement is answered true and dropped, so
  /// neither device speaks it. `anyOutput` accepts the cue without headphones, for a
  /// Watch that stays silent.
  func receive(
    _ text: String, at: Double, announcement: Bool, anyOutput: Bool = false, handled: @escaping (Bool) -> Void
  ) {
    let now = Date()
    guard now.timeIntervalSince1970 - at < 2, anyOutput || headphonesConnected else {
      handled(false)
      return
    }
    let cue = Cue(
      text: text, announcement: announcement, anyOutput: anyOutput,
      deadline: now.addingTimeInterval(Self.startWindow), handled: handled)
    if let current {
      if current.cue.announcement {
        guard announcement else {
          cue.answer(true)
          return
        }
        queued.append(cue)
        Task { [weak self] in
          try? await Task.sleep(for: .seconds(Self.startWindow))
          self?.expire(cue)
        }
        return
      }
      self.current = nil
      current.cue.answer(true)
      speech.stopSpeaking(at: .immediate)
    }
    play(cue)
  }

  func cancel() {
    for cue in queued { cue.answer(true) }
    queued = []
    guard let current else { return }
    self.current = nil
    current.cue.answer(true)
    speech.stopSpeaking(at: .immediate)
    releaseAudio()
  }

  /// Hands a queued cue back to the Watch once it can no longer start in time.
  private func expire(_ cue: Cue) {
    guard let index = queued.firstIndex(where: { $0 === cue }) else { return }
    queued.remove(at: index)
    cue.answer(false)
  }

  private func play(_ cue: Cue) {
    // Headphones can disconnect while a cue waits, and a late cue belongs to the Watch.
    let remaining = cue.deadline.timeIntervalSinceNow
    guard remaining > 0, cue.anyOutput || headphonesConnected else {
      cue.answer(false)
      playNext()
      return
    }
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
    if backgroundTask == .invalid {
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Run coaching") { [weak self] in
        Task { @MainActor in self?.cancel() }
      }
    }
    let utterance = AVSpeechUtterance(string: cue.text)
    current = (utterance, cue)
    speech.speak(utterance)
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(min(Self.startTimeout, remaining)))
      guard let self, let current = self.current, current.utterance === utterance, !current.cue.answered
      else { return }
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
    guard let current, current.utterance === utterance else { return }
    self.current = nil
    current.cue.answer(false)
    playNext()
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
    Task { @MainActor in started(utterance) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }
}

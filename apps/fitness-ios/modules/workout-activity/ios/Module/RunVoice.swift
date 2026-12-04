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
    private var handled: ((Bool) -> Void)?

    init(text: String, announcement: Bool, handled: @escaping (Bool) -> Void) {
      self.text = text
      self.announcement = announcement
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
  private static let headphonePorts: Set<AVAudioSession.Port> = [
    .headphones, .bluetoothA2DP, .bluetoothLE, .bluetoothHFP, .carAudio, .airPlay, .usbAudio,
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

  /// Answers true once the cue is playing or queued here, and false when the Watch should speak it.
  /// `anyOutput` accepts the cue without headphones, for a Watch that stays silent.
  func receive(
    _ text: String, at: Double, announcement: Bool, anyOutput: Bool = false, handled: @escaping (Bool) -> Void
  ) {
    guard Date().timeIntervalSince1970 - at < 2, anyOutput || headphonesConnected else {
      handled(false)
      return
    }
    let cue = Cue(text: text, announcement: announcement, handled: handled)
    if let current {
      if current.cue.announcement {
        // Pace feedback is dropped while an announcement plays.
        if announcement { queued = Array((queued + [cue]).suffix(2)) }
        cue.answer(true)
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
    if backgroundTask == .invalid {
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Run coaching") { [weak self] in
        Task { @MainActor in self?.cancel() }
      }
    }
    let utterance = AVSpeechUtterance(string: cue.text)
    current = (utterance, cue)
    speech.speak(utterance)
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(Self.startTimeout))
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

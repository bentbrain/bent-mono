import AVFAudio

/// Speaks run cues on Apple Watch, through headphones connected to it or its speaker.
/// Other audio lowers while a cue plays. Announcements play in full and in order;
/// pace feedback gives way to them.
@MainActor
final class RunSpeech: NSObject, AVSpeechSynthesizerDelegate {
  static let shared = RunSpeech()

  private let speech = AVSpeechSynthesizer()
  private let audio = AVAudioSession.sharedInstance()
  private var current: (utterance: AVSpeechUtterance, announcement: Bool)?
  private var queued: [String] = []

  private override init() {
    super.init()
    speech.delegate = self
  }

  func speak(_ text: String, announcement: Bool) {
    if let current {
      if current.announcement {
        if announcement { queued = Array((queued + [text]).suffix(2)) }
        return
      }
      self.current = nil
      speech.stopSpeaking(at: .immediate)
    }
    play(text, announcement: announcement)
  }

  func cancel() {
    queued = []
    guard current != nil else { return }
    current = nil
    speech.stopSpeaking(at: .immediate)
    release()
  }

  private func play(_ text: String, announcement: Bool) {
    do {
      // Ducking keeps an audiobook or podcast playing quietly under the cue.
      try audio.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers])
      try audio.setActive(true)
    } catch {
      current = nil
      queued = []
      return
    }
    let utterance = AVSpeechUtterance(string: text)
    current = (utterance, announcement)
    speech.speak(utterance)
  }

  private func release() {
    try? audio.setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func ended(_ utterance: AVSpeechUtterance) {
    guard current?.utterance === utterance else { return }
    current = nil
    if queued.isEmpty {
      release()
    } else {
      play(queued.removeFirst(), announcement: true)
    }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }
}

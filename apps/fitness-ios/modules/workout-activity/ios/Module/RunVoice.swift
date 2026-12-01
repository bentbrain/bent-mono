import AVFAudio
import UIKit

/// Speaks through the iPhone's current route, mixing with whatever it is playing.
@MainActor
final class RunVoice: NSObject, AVSpeechSynthesizerDelegate {
  static let shared = RunVoice()

  private let speech = AVSpeechSynthesizer()
  private let audio = AVAudioSession.sharedInstance()
  private var current: AVSpeechUtterance?
  private var speakingHalfway = false
  private var latestStep: (text: String, at: Double)?
  private var backgroundTask = UIBackgroundTaskIdentifier.invalid

  private override init() {
    super.init()
    speech.delegate = self
    speech.usesApplicationAudioSession = true
  }

  func receive(_ text: String, at: Double, halfway: Bool) {
    guard Date().timeIntervalSince1970 - at < 8 else { return }
    if speakingHalfway {
      if !halfway { latestStep = (text, at) }
      return
    }
    if current != nil { cancel() }
    do {
      // Ducking also mixes audio. Avoid interruptSpokenAudioAndMixWithOthers:
      // it pauses podcasts and audiobooks while a prompt is playing.
      try audio.setCategory(.playback, mode: .voicePrompt, options: [.mixWithOthers, .duckOthers])
      try audio.setActive(true)
    } catch {
      return
    }
    backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Run coaching") { [weak self] in
      Task { @MainActor in self?.cancel() }
    }
    let utterance = AVSpeechUtterance(string: text)
    current = utterance
    speakingHalfway = halfway
    speech.speak(utterance)
  }

  func cancel() {
    latestStep = nil
    speakingHalfway = false
    guard current != nil else { return }
    current = nil
    speech.stopSpeaking(at: .immediate)
    releaseAudio()
  }

  private func releaseAudio() {
    try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    if backgroundTask != .invalid {
      UIApplication.shared.endBackgroundTask(backgroundTask)
      backgroundTask = .invalid
    }
  }

  private func ended(_ utterance: AVSpeechUtterance) {
    guard current === utterance else { return }
    current = nil
    speakingHalfway = false
    let next = latestStep
    latestStep = nil
    releaseAudio()
    if let next { receive(next.text, at: next.at, halfway: false) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in ended(utterance) }
  }
}

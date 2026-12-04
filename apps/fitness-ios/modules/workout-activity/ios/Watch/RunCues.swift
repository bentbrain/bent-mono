import WatchKit

extension RunWorkout {
  func announceStep() {
    guard let step else { return }
    instruction(step.instruction)
  }

  /// Speaks a planned cue, followed by a kilometre split that falls close to it.
  func instruction(_ text: String) {
    var announcement = text
    if let split = splits.combine(seconds: seconds, metres: metres) {
      announcement += " " + split.announcement
      saveCheckpoint()
    }
    announce(announcement)
  }

  func announce(_ text: String) {
    lastInstructionSeconds = seconds
    WKInterfaceDevice.current().play(.notification)
    say(text, announcement: true)
  }

  /// Speaks through headphones connected to iPhone when it can, and otherwise on this Watch.
  /// When the runner keeps this Watch silent, iPhone speaks through any output and
  /// a cue it can't play is only felt as the tap.
  func say(_ text: String, announcement: Bool = false) {
    guard voice else { return }
    let speaksOnWatch = plan?.speaksOnWatch ?? true
    guard let scope = plan?.voiceScope else {
      if speaksOnWatch { RunSpeech.shared.speak(text, announcement: announcement) }
      return
    }
    WatchConnection.shared.runCue(
      text, scope: scope, announcement: announcement, anyOutput: !speaksOnWatch
    ) { [weak self] handled in
      guard !handled, speaksOnWatch, let self, self.voice, !self.paused else { return }
      RunSpeech.shared.speak(text, announcement: announcement)
    }
  }

  func cancelCue() {
    RunSpeech.shared.cancel()
    guard let scope = plan?.voiceScope else { return }
    WatchConnection.shared.runCue("", scope: scope)
  }
}

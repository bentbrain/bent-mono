import WatchKit

extension RunWorkout {
  var step: RunPlan.Step? {
    guard let steps = plan?.run.steps, steps.indices.contains(progress.index) else { return nil }
    return steps[progress.index]
  }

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
  /// a cue it can't play is only felt as the tap. A `final` cue ends the run, so it
  /// plays even when the run was paused.
  func say(_ text: String, announcement: Bool = false, final: Bool = false) {
    guard voice else { return }
    let speaksOnWatch = plan?.speaksOnWatch ?? true
    guard let scope = plan?.voiceScope else {
      if speaksOnWatch { RunSpeech.shared.speak(text, announcement: announcement) }
      return
    }
    // A late answer belongs to the run that sent the cue, not one started since.
    let run = cueRun
    WatchConnection.shared.runCue(
      text, scope: scope, announcement: announcement, anyOutput: !speaksOnWatch
    ) { [weak self] handled in
      guard !handled, speaksOnWatch, let self, self.cueRun == run, self.voice, final || !self.paused else { return }
      RunSpeech.shared.speak(text, announcement: announcement)
    }
  }

  func cancelCue() {
    RunSpeech.shared.cancel()
    guard let scope = plan?.voiceScope else { return }
    WatchConnection.shared.cancelRunCues(scope: scope)
  }

  func showSaveResult(
    segmentsSaved: Bool, routeResult: RunRoute.SaveResult, waitingSplits: [RunSplits.Split] = []
  ) {
    var details = ["Run saved to Apple Health."]
    if !segmentsSaved { details.append("Run steps could not be saved.") }
    details.append(routeSaveMessage(routeResult))
    report(details.joined(separator: " "))
    let fullySaved = segmentsSaved && routeResult == .saved
    WKInterfaceDevice.current().play(fullySaved ? .success : .notification)
    let summary = fullySaved ? "Run complete." : "Run saved. Check your Watch for details."
    // Kilometres still waiting for a planned cue follow the summary.
    say(([summary] + waitingSplits.map(\.announcement)).joined(separator: " "), announcement: true, final: true)
  }

  func routeSaveMessage(_ result: RunRoute.SaveResult) -> String {
    switch result {
    case .saved: "GPS route saved."
    case .partial: "GPS route saved. Some locations may be missing."
    case .notRecorded: "No GPS route was recorded."
    case .failed: "The GPS route could not be saved."
    }
  }
}

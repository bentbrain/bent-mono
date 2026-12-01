import ExpoModulesCore
import Foundation
import WatchConnectivity

public final class WorkoutWatchModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WorkoutWatch")
    Events("onCommand")

    OnStartObserving { [weak self] in
      WorkoutWatchBridge.shared.listen { [weak self] token, request in
        self?.sendEvent("onCommand", ["token": token, "request": request])
      }
    }
    OnStopObserving {
      WorkoutWatchBridge.shared.listen(nil)
    }
    Function("publish") { (snapshot: String) in
      WorkoutWatchBridge.shared.publish(snapshot)
    }
    Function("isPending") { (token: String) in
      WorkoutWatchBridge.shared.isPending(token)
    }
    Function("reply") { (token: String, message: String?) in
      WorkoutWatchBridge.shared.reply(token, message: message)
    }
  }
}

/// Delivers wrist actions to the signed-in iPhone app and sends back its latest workout.
final class WorkoutWatchBridge: NSObject, WCSessionDelegate {
  static let shared = WorkoutWatchBridge()

  private let queue = DispatchQueue(label: "build.bent.fitness.watch")
  private var listener: ((String, String?) -> Void)?
  private var pending: [String: ([String: Any]) -> Void] = [:]
  private var packet: [String: Any] = [:]
  private var snapshot = ""
  private var version = 0.0
  private let unavailable = "Open Fitness on iPhone and try again."

  func activate() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  func listen(_ listener: ((String, String?) -> Void)?) {
    queue.sync { self.listener = listener }
  }

  func publish(_ json: String) {
    queue.sync {
      guard snapshot != json else { return }
      snapshot = json
      version = max(Date().timeIntervalSince1970 * 1000, version + 1)
      packet = ["snapshot": json, "sequence": version]
      sendContext()
    }
  }

  func isPending(_ token: String) -> Bool {
    queue.sync { pending[token] != nil }
  }

  func reply(_ token: String, message: String?) {
    queue.async { self.complete(token, message: message) }
  }

  private func complete(_ token: String, message: String?) {
    guard let callback = pending.removeValue(forKey: token) else { return }
    var response = packet
    if let message { response["error"] = message }
    callback(response)
  }

  private func sendContext() {
    guard WCSession.isSupported() else { return }
    let session = WCSession.default
    guard session.activationState == .activated, session.isWatchAppInstalled, !packet.isEmpty else { return }
    try? session.updateApplicationContext(packet)
  }

  func session(
    _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?
  ) {
    queue.async { self.sendContext() }
  }

  func sessionWatchStateDidChange(_ session: WCSession) {
    queue.async { self.sendContext() }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {}

  func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }

  func session(
    _ session: WCSession, didReceiveMessage message: [String: Any],
    replyHandler: @escaping ([String: Any]) -> Void
  ) {
    queue.async {
      let refresh = message["refresh"] as? Bool == true
      let request = message["request"] as? String
      let validCommand = request.map { !$0.isEmpty && $0.utf8.count <= 2048 } ?? false
      guard refresh || validCommand,
        let listener = self.listener, self.pending.count < 8
      else {
        replyHandler(refresh ? self.packet : ["error": self.unavailable])
        return
      }
      let token = UUID().uuidString
      self.pending[token] = replyHandler
      listener(token, refresh ? nil : request)
      self.queue.asyncAfter(deadline: .now() + (refresh ? 1.5 : 4)) {
        self.complete(token, message: refresh ? nil : self.unavailable)
      }
    }
  }
}

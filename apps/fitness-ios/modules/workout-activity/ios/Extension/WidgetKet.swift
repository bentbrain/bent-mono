import SwiftUI
import UIKit
import WidgetKit

enum KetExpression: String {
  case neutral = "default"
  case nudge, focus, rest, wink, celebrate

  /// Legacy snapshots predate the expression. Keep their plan state readable.
  init(plan: TodaySnapshot.Plan) {
    if let name = plan.pebble, let expression = Self(rawValue: name) {
      self = expression
    } else {
      switch plan.state {
      case "planned": self = .nudge
      case "inProgress": self = .focus
      case "rest": self = .rest
      case "done": self = .celebrate
      default: self = .neutral
      }
    }
  }

  func artwork(monochrome: Bool = false) -> Image {
    let suffix = monochrome ? "-template" : ""
    guard let url = Bundle.main.url(forResource: "ket-\(rawValue)\(suffix)", withExtension: "png"),
          let image = UIImage(contentsOfFile: url.path)
    else { return Image(systemName: "dumbbell.fill") }
    return Image(uiImage: image).renderingMode(monochrome ? .template : .original)
  }
}

/// Ket uses a cutout face when the system tints the artwork.
struct WidgetKet: View {
  @Environment(\.widgetRenderingMode) private var renderingMode
  let expression: KetExpression
  let size: CGFloat

  var body: some View {
    expression.artwork(monochrome: renderingMode != .fullColor)
      .resizable()
      .scaledToFit()
      .frame(width: size, height: size)
      .widgetAccentable()
      .accessibilityHidden(true)
  }
}

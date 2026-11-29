import SwiftUI
import UIKit
import WidgetKit

enum PebbleExpression: String {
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
    guard let url = Bundle.main.url(forResource: "pebble-\(rawValue)", withExtension: "png"),
          let image = UIImage(contentsOfFile: url.path)
    else { return Image(systemName: "dumbbell.fill") }
    return Image(uiImage: image).renderingMode(monochrome ? .template : .original)
  }
}

/// A transparent mascot with a cutout face that reads in every widget tint.
struct WidgetPebble: View {
  @Environment(\.widgetRenderingMode) private var renderingMode
  let expression: PebbleExpression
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

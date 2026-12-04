import SwiftUI

/// The app's colour tokens from global.css for the widgets, the Live
/// Activity and the Apple Watch app. Each value names its token, and
/// tests/swift-colours.test.ts checks it against global.css. Other Swift
/// files in this module take their colours from here.
enum FitnessPalette {
  static let primaryLight = rgb(0x141612) // light --color-primary
  static let primaryDark = rgb(0xC8F53B) // dark --color-primary
  static let doneLight = rgb(0x15803D) // light --color-done
  static let doneDark = rgb(0x30D158) // dark --color-done
  static let missedLight = rgb(0xD9480F) // light --color-missed
  static let missedDark = rgb(0xFF8A4C) // dark --color-missed
  static let cardLight = rgb(0xFFFFFF) // light --color-card
  static let cardDark = rgb(0x171914) // dark --color-card
  static let trackLight = rgb(0xE2E4DC) // light --color-border
  static let trackDark = rgb(0x272A22) // dark --color-meter-track
  static let volt = rgb(0xC8F53B) // light --color-volt
  static let voltForeground = rgb(0x141612) // light --color-volt-foreground
  // The Apple Watch app is always dark.
  static let foregroundDark = rgb(0xF5F6F2) // dark --color-foreground
  static let cardAltDark = rgb(0x22251E) // dark --color-card-alt
  static let borderStrongDark = rgb(0x373B30) // dark --color-border-strong
  static let pendingDark = rgb(0xF5B83D) // dark --color-pending
  static let dangerDark = rgb(0xFF6B6B) // dark --color-danger
  static let runFastDark = rgb(0xFF5C5C) // dark --color-run-fast

  /// The heart beside a live heart rate, in Apple Health's red.
  static let heart = Color.red

  static func primary(_ scheme: ColorScheme) -> Color { scheme == .dark ? primaryDark : primaryLight }
  static func done(_ scheme: ColorScheme) -> Color { scheme == .dark ? doneDark : doneLight }
  static func missed(_ scheme: ColorScheme) -> Color { scheme == .dark ? missedDark : missedLight }
  static func card(_ scheme: ColorScheme) -> Color { scheme == .dark ? cardDark : cardLight }
  static func track(_ scheme: ColorScheme) -> Color { scheme == .dark ? trackDark : trackLight }

  private static func rgb(_ hex: UInt32) -> Color {
    Color(
      red: Double((hex >> 16) & 0xFF) / 255,
      green: Double((hex >> 8) & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255
    )
  }
}

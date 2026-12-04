import UIKit
import XCTest

/// Colours read from a screenshot, for checking which appearance it shows.
@MainActor
extension XCUIScreenshot {
  /// Whether the screen's background is dark, read from the left edge
  /// halfway down, where every screen shows its background. Nil when the
  /// screenshot can't be read.
  var backgroundIsDark: Bool? {
    let middle: CGFloat = image.size.height / 2
    guard let values = luminances(in: CGRect(x: 3, y: middle, width: 1, height: 1)) else { return nil }
    let total: Double = values.reduce(0, +)
    return total / Double(values.count) < 0.5
  }

  /// Whether the status bar's text is light, read from the left third of
  /// the status bar of an iPhone with Face ID: the clock, clear of the
  /// coloured battery. Nil when too few pixels stand out from the
  /// background or the screenshot can't be read.
  var statusBarTextIsLight: Bool? {
    let third: CGFloat = image.size.width / 3
    let area = CGRect(x: 8, y: 8, width: third - 8, height: 36)
    guard let values = luminances(in: area)?.sorted() else { return nil }
    // Most of the area is background, so the median is the background, and
    // the clock's glyphs are the pixels well apart from it.
    let background = values[values.count / 2]
    let lighter = values.filter { $0 - background > 0.3 }.count
    let darker = values.filter { background - $0 > 0.3 }.count
    guard max(lighter, darker) >= 40 else { return nil }
    return lighter > darker
  }

  /// The luminance, from 0 to 1, of each pixel in a rectangle measured in
  /// points from the top left. Nil when the rectangle leaves the screenshot
  /// or the screenshot can't be read.
  func luminances(in rect: CGRect) -> [Double]? {
    guard let cgImage = image.cgImage else { return nil }
    let scale = image.scale
    let x = Int(rect.minX * scale), y = Int(rect.minY * scale)
    let width = max(1, Int(rect.width * scale)), height = max(1, Int(rect.height * scale))
    guard x >= 0, y >= 0, x + width <= cgImage.width, y + height <= cgImage.height else { return nil }
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let drawn = pixels.withUnsafeMutableBytes { bytes -> Bool in
      guard
        let context = CGContext(
          data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return false }
      // Core Graphics measures from the bottom, so the image moves down to
      // put the rectangle's rows in the context.
      let below: Int = cgImage.height - y - height
      context.draw(cgImage, in: CGRect(x: -x, y: -below, width: cgImage.width, height: cgImage.height))
      return true
    }
    guard drawn else { return nil }
    // Typed one step at a time, which keeps the type checker quick.
    return stride(from: 0, to: pixels.count, by: 4).map { (index: Int) -> Double in
      let red: Double = 0.2126 * Double(pixels[index])
      let green: Double = 0.7152 * Double(pixels[index + 1])
      let blue: Double = 0.0722 * Double(pixels[index + 2])
      return (red + green + blue) / 255
    }
  }
}

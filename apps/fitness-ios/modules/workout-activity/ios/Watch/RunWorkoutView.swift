import SwiftUI

private let watchPause = FitnessPalette.pendingDark
private let watchFinish = FitnessPalette.dangerDark
private let watchControl = FitnessPalette.borderStrongDark
private let watchControlOff = FitnessPalette.cardAltDark
private let watchControlInk = FitnessPalette.foregroundDark

private enum RunPage {
  case controls, metrics
}

/// Follows Apple Workout: metrics first, with controls one swipe to the right.
struct RunWorkoutView: View {
  @ObservedObject var run: RunWorkout
  let plan: RunPlan
  @State private var page = RunPage.metrics

  var body: some View {
    if run.saving {
      ProgressView("Saving run…")
    } else {
      TabView(selection: $page) {
        RunControls(run: run).tag(RunPage.controls)
        RunMetrics(run: run, plan: plan).tag(RunPage.metrics)
      }
      .tabViewStyle(.page(indexDisplayMode: .automatic))
    }
  }
}

/// Sizes text from the screen height so every metric and button fits without scrolling.
func runScale(_ size: CGSize) -> CGFloat {
  min(1.25, max(0.8, min(size.height / 180, size.width / 165)))
}

private struct RunMetrics: View {
  @ObservedObject var run: RunWorkout
  let plan: RunPlan

  var body: some View {
    GeometryReader { geometry in
      let scale = runScale(geometry.size)
      VStack(alignment: .leading, spacing: 3 * scale) {
        header(scale)
        Spacer(minLength: 0)
        hero(scale)
        secondary(scale)
        footer(scale)
        Spacer(minLength: 0)
        buttons(scale)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }

  private var stepCount: Int { plan.run.steps.count }

  @ViewBuilder
  private func header(_ scale: CGFloat) -> some View {
    HStack(spacing: 4) {
      if let step = run.step {
        Text(step.name)
          .foregroundStyle(run.paused ? watchPause : watchAccent)
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 0)
        Text("\(run.progress.index + 1)/\(stepCount)")
          .foregroundStyle(.secondary)
          .fixedSize()
          .accessibilityLabel("Step \(run.progress.index + 1) of \(stepCount)")
      } else {
        Text(stepCount == 0 ? plan.run.name : "Run steps complete")
          .foregroundStyle(run.paused ? watchPause : watchAccent)
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)
      }
    }
    .font(.system(size: 16 * scale, weight: .semibold, design: .rounded))
  }

  @ViewBuilder
  private func hero(_ scale: CGFloat) -> some View {
    let big = Font.system(size: 46 * scale, weight: .semibold, design: .rounded)
    let unit = Font.system(size: 16 * scale, weight: .semibold, design: .rounded)
    Group {
      if let step = run.step {
        let remaining = Int(ceil(run.progress.remaining(step, seconds: run.seconds, metres: run.metres)))
        if step.metric == .time {
          metric(clock(remaining), unit: "left", big: big, small: unit)
            .accessibilityLabel("\(spokenDuration(remaining)) remaining")
        } else if remaining >= 1000 {
          metric(kilometres(Double(remaining)), unit: "km left", big: big, small: unit)
            .accessibilityLabel("\(kilometres(Double(remaining))) kilometres remaining")
        } else {
          metric("\(remaining)", unit: "m left", big: big, small: unit)
            .accessibilityLabel(remaining == 1 ? "1 metre remaining" : "\(remaining) metres remaining")
        }
      } else {
        metric(kilometres(run.metres), unit: "km", big: big, small: unit)
          .accessibilityLabel("\(kilometres(run.metres)) kilometres")
      }
    }
    .foregroundStyle(run.paused ? Color.secondary : Color.primary)
  }

  private func secondary(_ scale: CGFloat) -> some View {
    let value = Font.system(size: 24 * scale, weight: .semibold, design: .rounded)
    let unit = Font.system(size: 13 * scale, weight: .semibold, design: .rounded)
    return HStack(alignment: .firstTextBaseline, spacing: 6) {
      Group {
        if let pace = run.progress.averagePace(seconds: run.seconds, metres: run.metres) {
          metric(clock(Int(pace)), unit: "/km", big: value, small: unit)
            .accessibilityLabel("\(spokenDuration(Int(pace))) per kilometre")
        } else {
          metric("–:––", unit: "/km", big: value, small: unit)
            .accessibilityLabel("Pace not measured yet")
        }
      }
      .foregroundStyle(paceColor)
      Spacer(minLength: 0)
      if run.step != nil {
        metric(kilometres(run.metres), unit: "km", big: value, small: unit)
          .accessibilityLabel("\(kilometres(run.metres)) kilometres")
      } else {
        Text(clock(Int(run.seconds)))
          .font(value)
          .monospacedDigit()
          .lineLimit(1)
          .accessibilityLabel("\(spokenDuration(Int(run.seconds))) elapsed")
      }
    }
    .minimumScaleFactor(0.6)
  }

  private func footer(_ scale: CGFloat) -> some View {
    HStack(spacing: 6) {
      if run.step != nil {
        Text(clock(Int(run.seconds)))
          .monospacedDigit()
          .foregroundStyle(.secondary)
          .fixedSize()
          .accessibilityLabel("\(spokenDuration(Int(run.seconds))) elapsed")
      }
      Spacer(minLength: 0)
      if let status {
        Text(status.text)
          .foregroundStyle(status.color)
          .lineLimit(1)
          .minimumScaleFactor(0.75)
          .accessibilityHint(run.routeStatus?.guidance ?? "")
      }
    }
    .font(.system(size: 14 * scale, weight: .medium, design: .rounded))
  }

  @ViewBuilder
  private func buttons(_ scale: CGFloat) -> some View {
    let height = max(44, 46 * scale)
    HStack(spacing: 6) {
      RunButton(
        symbol: run.paused ? "play.fill" : "pause.fill",
        label: run.paused ? "Resume run" : "Pause run",
        background: run.paused ? watchAccent : watchPause,
        height: height
      ) { run.pauseOrResume() }
        .accessibilityHint("Pauses or resumes the workout, steps and GPS recording.")
      if run.progress.index + 1 < stepCount {
        RunButton(symbol: "forward.end.fill", label: "Next step", background: watchControl, ink: watchControlInk,
          height: height) { run.nextStep() }
          .disabled(run.paused)
      }
    }
  }

  private var paceColor: Color {
    guard !run.paused, let feedback = run.paceFeedback.flatMap(RunProgress.Cue.init(rawValue:)) else {
      return run.paused ? .secondary : .primary
    }
    return feedback == .onPace ? FitnessPalette.doneDark : FitnessPalette.missedDark
  }

  private var status: (text: String, color: Color)? {
    if run.paused { return ("Paused", watchPause) }
    if let halfway = run.halfway, halfway.paused, !halfway.announced { return ("Halfway paused", FitnessPalette.missedDark) }
    if let route = run.routeStatus, route.guidance != nil { return (route.rawValue, FitnessPalette.missedDark) }
    if run.step?.metric == .distance, run.seconds >= 15, run.metres == 0 { return ("Waiting for distance…", FitnessPalette.missedDark) }
    if let feedback = run.paceFeedback { return (feedback, paceColor) }
    if let route = run.routeStatus, route != .recording { return (route.rawValue, .secondary) }
    return nil
  }

  private func metric(_ value: String, unit: String, big: Font, small: Font) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 3) {
      Text(value).font(big).monospacedDigit()
      Text(unit).font(small).foregroundStyle(.secondary)
    }
    .lineLimit(1)
    .minimumScaleFactor(0.5)
    .accessibilityElement(children: .ignore)
  }
}

private struct RunControls: View {
  @ObservedObject var run: RunWorkout
  @State private var confirmFinish = false

  var body: some View {
    GeometryReader { geometry in
      let scale = runScale(geometry.size)
      Grid(horizontalSpacing: 8 * scale, verticalSpacing: 6 * scale) {
        GridRow {
          RunTile(symbol: "xmark", label: "Finish", background: watchFinish, scale: scale) {
            confirmFinish = true
          }
          .accessibilityLabel("Finish run")
          RunTile(
            symbol: run.paused ? "play.fill" : "pause.fill",
            label: run.paused ? "Resume" : "Pause",
            background: run.paused ? watchAccent : watchPause,
            scale: scale
          ) { run.pauseOrResume() }
            .accessibilityLabel(run.paused ? "Resume run" : "Pause run")
            .accessibilityHint("Pauses or resumes the workout, steps and GPS recording.")
        }
        GridRow {
          RunTile(
            symbol: run.voice ? "speaker.wave.2.fill" : "speaker.slash.fill",
            label: run.voice ? "Voice on" : "Voice off",
            background: run.voice ? watchControl : watchControlOff,
            ink: watchControlInk,
            scale: scale
          ) { run.voice.toggle() }
            .accessibilityLabel("Voice cues")
            .accessibilityValue(run.voice ? "On" : "Off")
            .accessibilityHint("Speaks steps, kilometre splits and pace feedback.")
          if let halfway = run.halfway, !halfway.announced {
            RunTile(
              symbol: halfway.paused ? "arrow.triangle.merge" : "arrow.triangle.branch",
              label: halfway.paused ? "Resume halfway" : "Pause halfway",
              background: halfway.paused ? FitnessPalette.missedDark : watchControl,
              ink: halfway.paused ? watchPrimaryInk : watchControlInk,
              scale: scale
            ) { run.toggleHalfwayTracking() }
              .disabled(run.paused || halfway.pendingLeg != nil)
              .accessibilityLabel(halfway.paused ? "Resume halfway tracking" : "Pause halfway tracking")
              .accessibilityHint("Changes the turnaround count while your workout keeps recording.")
          } else {
            Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .confirmationDialog("Finish this run?", isPresented: $confirmFinish) {
      Button("Finish run", role: .destructive) { run.finish() }
    }
  }
}

private struct RunButton: View {
  let symbol: String
  let label: String
  let background: Color
  var ink: Color = watchPrimaryInk
  let height: CGFloat
  let action: () -> Void
  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: height * 0.45, weight: .bold))
        .foregroundStyle(ink)
        .frame(maxWidth: .infinity, minHeight: height)
        .background(background, in: Capsule())
        .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityLabel(label)
  }
}

private struct RunTile: View {
  let symbol: String
  let label: String
  let background: Color
  var ink: Color = watchPrimaryInk
  let scale: CGFloat
  let action: () -> Void
  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      VStack(spacing: 4 * scale) {
        Image(systemName: symbol)
          .font(.system(size: 24 * scale, weight: .bold))
          .foregroundStyle(ink)
          .frame(maxWidth: .infinity, minHeight: 52 * scale)
          .background(background, in: RoundedRectangle(cornerRadius: 18 * scale))
        Text(label)
          .font(.system(size: 13 * scale, weight: .semibold, design: .rounded))
          .lineLimit(1)
          .minimumScaleFactor(0.7)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(.isButton)
  }
}

private func clock(_ seconds: Int) -> String {
  let pattern: Duration.TimeFormatStyle.Pattern = seconds >= 3600 ? .hourMinuteSecond : .minuteSecond
  return Duration.seconds(max(0, seconds)).formatted(.time(pattern: pattern))
}

private func kilometres(_ metres: Double) -> String {
  (metres / 1000).formatted(.number.precision(.fractionLength(2)))
}

private func spokenDuration(_ seconds: Int) -> String {
  Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
}

import SwiftUI

// Edit a headline or a duration in minutes, then run again.
private let focusTitle = "Time to focus."
private let breakTitle = "Take a break."
private let presets = [("Focus", 25), ("Short break", 5), ("Long break", 15)]
private let paper = Color(.sRGB, red: 1, green: 0.98, blue: 0.94)
private let ink = Color(.sRGB, red: 0.09, green: 0.16, blue: 0.32)
private let blue = Color(.sRGB, red: 0.12, green: 0.32, blue: 0.88)
private let sky = Color(.sRGB, red: 0.89, green: 0.92, blue: 1)
private let honey = Color(.sRGB, red: 1, green: 0.77, blue: 0.22)

struct ContentView: View {
    @State private var session = Session.load()
    @State private var now = Date().timeIntervalSince1970

    private var focus: Bool { session.index == 0 }
    private var running: Bool { session.phase == .running }
    private var active: Bool { running || session.phase == .paused }
    private var duration: Double { Double(presets[session.index].1 * 60) }
    private var remaining: Double {
        switch session.phase {
        case .ready: return duration
        case .running: return max(0, min(duration, session.end - now))
        case .paused: return session.left
        case .complete: return 0
        }
    }

    var body: some View {
        GeometryReader { area in
            let wide = area.size.width > area.size.height && area.size.width >= 460
            let short = area.size.height < (wide ? 420 : 620)
            let gap: CGFloat = short ? 12 : 24
            let side = min(320, wide ? min(area.size.height - 32, area.size.width * 0.42)
                           : min(area.size.width - 48, area.size.height - 252 - gap * 4))
            Group {
                if wide {
                    HStack(spacing: gap) {
                        clock(side)
                        VStack(spacing: gap) {
                            header
                            actions
                            totals
                        }.frame(maxWidth: 400)
                    }
                } else {
                    VStack(spacing: gap) {
                        header
                        clock(max(152, side))
                        actions
                        totals
                    }.frame(maxWidth: 420)
                }
            }
            .padding(.horizontal, short ? 14 : 22)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(paper.ignoresSafeArea())
        .onAppear { if running { startTicker() } }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(session.phase == .complete ? "Nicely done!" : focus ? focusTitle : breakTitle)
                .font(.system(size: 36, weight: .bold, design: .rounded))
                .foregroundStyle(ink).lineLimit(1).minimumScaleFactor(0.72)
            HStack(spacing: 6) {
                ForEach(presets.indices, id: \.self) { index in
                    let chosen = session.index == index
                    let (name, minutes) = presets[index]
                    Button {
                        session.index = index
                        reset()
                    } label: {
                        VStack(spacing: 3) {
                            Text(name).font(.system(size: 14, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.75)
                            Text("\(minutes) min").font(.system(size: 13))
                        }
                        .foregroundStyle(chosen ? Color.white : ink)
                        .frame(maxWidth: .infinity, minHeight: 58)
                        .background(RoundedRectangle(cornerRadius: 16).fill(chosen ? blue : sky))
                    }
                    .buttonStyle(.plain).disabled(active)
                    .accessibilityLabel("\(name), \(minutes) minutes" + (chosen ? ", selected" : ""))
                }
            }
        }
    }

    private func clock(_ side: CGFloat) -> some View {
        let seconds = Int(remaining.rounded(.up))
        let status = running ? (focus ? "Focusing" : "Resting") : session.phase.rawValue
        return ZStack {
            Dial(fraction: remaining / duration).accessibilityHidden(true)
            VStack(spacing: side * 0.015) {
                Text("\(digits(seconds / 60)):\(digits(seconds % 60))")
                    .font(.system(size: side * 0.22, weight: .bold, design: .rounded))
                    .foregroundStyle(ink)
                    .accessibilityLabel("\(seconds / 60) min, \(seconds % 60) sec remaining")
                    .accessibilityAddTraits(.updatesFrequently)
                Text(status).font(.system(size: max(13, side * 0.057), weight: .semibold))
                    .foregroundStyle(blue)
            }.offset(y: side * 0.075)
        }.frame(width: side, height: side)
    }

    private func digits(_ value: Int) -> String { value < 10 ? "0\(value)" : "\(value)" }

    private var actions: some View {
        HStack(spacing: 10) {
            Button(action: toggle) {
                Text(running ? "Pause" : active ? "Resume" : focus ? "Start focus" : "Start break")
                    .font(.system(size: 18, weight: .bold)).foregroundStyle(Color.white)
                    .frame(maxWidth: .infinity, minHeight: 54).background(Capsule().fill(blue))
            }.buttonStyle(.plain)
            if active {
                Button(action: reset) {
                    Text("Reset").font(.system(size: 18, weight: .semibold)).foregroundStyle(ink)
                        .frame(maxWidth: .infinity, minHeight: 54).background(Capsule().fill(sky))
                }.buttonStyle(.plain)
            }
        }
    }

    private var totals: some View {
        HStack(spacing: 0) {
            stat("Sessions", "Completed focus sessions", session.sessions)
            stat("Focus min", "Minutes focused", session.minutes)
            stat("Breaks", "Completed breaks", session.breaks)
        }.padding(.vertical, 12).background(RoundedRectangle(cornerRadius: 20).fill(sky))
    }

    private func stat(_ label: String, _ description: String, _ value: Int) -> some View {
        VStack(spacing: 3) {
            Text("\(value)").font(.system(size: 24, weight: .bold, design: .rounded))
            Text(label).font(.system(size: 13, weight: .medium))
        }.foregroundStyle(ink).frame(maxWidth: .infinity)
            .accessibilityElement(children: .ignore).accessibilityLabel("\(description), \(value)")
    }

    private func reset() {
        if running && Date().timeIntervalSince1970 >= session.end { return finish() }
        session.phase = .ready
        session.save()
    }

    private func toggle() {
        now = Date().timeIntervalSince1970
        if running {
            if remaining == 0 { return finish() }
            session.left = remaining
            session.phase = .paused
        } else {
            session.end = now + (active ? session.left : duration)
            session.phase = .running
            startTicker()
        }
        session.save()
    }

    // A delayed update always catches up to the original end time.
    private func startTicker() {
        let end = session.end
        Task { @MainActor in
            while running && session.end == end {
                now = Date().timeIntervalSince1970
                if remaining == 0 { return finish() }
                let nextSecond = remaining - remaining.rounded(.up) + 1
                try? await Task.sleep(for: .seconds(nextSecond))
            }
        }
    }

    private func finish() {
        if focus {
            session.sessions += 1
            session.minutes += presets[session.index].1
        } else {
            session.breaks += 1
        }
        session.phase = .complete
        session.save()
    }
}

private struct Session: Codable {
    enum Phase: String, Codable { case ready = "Ready", running, paused = "Paused", complete = "Complete" }
    var phase = Phase.ready
    var index = 0, sessions = 0, minutes = 0, breaks = 0
    var end = 0.0, left = 0.0

    #if os(WASI)
    static let file = URL(fileURLWithPath: "/data/focus.json")
    #else
    static let file = URL.documentsDirectory.appending(path: "focus.json")
    #endif

    static func load() -> Session {
        guard let data = try? Data(contentsOf: file),
              let saved = try? JSONDecoder().decode(Session.self, from: data),
              presets.indices.contains(saved.index) else { return Session() }
        return saved
    }

    func save() { try? JSONEncoder().encode(self).write(to: Self.file) }
}

// The blue arc shrinks clockwise. The little sun stays above the time.
private struct Dial: View {
    let fraction: Double

    var body: some View {
        Canvas { context, size in
            let d = size.width
            let center = CGPoint(x: d / 2, y: d / 2)
            func dot(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) -> Path {
                let box = CGRect(x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius)
                return Path(ellipseIn: box)
            }
            let ring = CGRect(origin: .zero, size: size).insetBy(dx: d * 0.035, dy: d * 0.035)
            context.stroke(Path(ellipseIn: ring), with: .color(sky), lineWidth: d * 0.05)
            var arc = Path()
            arc.addArc(center: center, radius: d * 0.465, startAngle: .degrees(270 - 360 * fraction),
                       endAngle: .degrees(270), clockwise: false)
            context.stroke(arc, with: .color(blue), style: StrokeStyle(lineWidth: d * 0.05, lineCap: .round))
            for i in 0..<12 {
                let angle = Double(i) * .pi / 6
                context.fill(dot(d * (0.5 + 0.39 * cos(angle)), d * (0.5 + 0.39 * sin(angle)), d * 0.007), with: .color(blue))
            }
            let x = d * 0.5, y = d * 0.28, r = d * 0.078
            context.fill(dot(x, y, r), with: .color(honey))
            for i in 0..<8 {
                let a = Double(i) * .pi / 4
                var ray = Path()
                ray.move(to: CGPoint(x: x + cos(a) * r * 1.25, y: y + sin(a) * r * 1.25))
                ray.addLine(to: CGPoint(x: x + cos(a) * r * 1.5, y: y + sin(a) * r * 1.5))
                context.stroke(ray, with: .color(honey), style: StrokeStyle(lineWidth: r * 0.15, lineCap: .round))
            }
            context.fill(dot(x - r * 0.32, y - r * 0.14, r * 0.085), with: .color(ink))
            context.fill(dot(x + r * 0.32, y - r * 0.14, r * 0.085), with: .color(ink))
            var smile = Path()
            smile.addArc(center: CGPoint(x: x, y: y), radius: r * 0.43,
                         startAngle: .degrees(32), endAngle: .degrees(148), clockwise: false)
            context.stroke(smile, with: .color(ink), style: StrokeStyle(lineWidth: r * 0.09, lineCap: .round))
        }
    }
}

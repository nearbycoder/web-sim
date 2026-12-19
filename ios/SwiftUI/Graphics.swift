import Foundation

public struct Font {
    public enum Weight: Int64 { case light = 300, regular = 400, medium = 500, semibold = 600, bold = 700, heavy = 800, black = 900 }
    public enum Design: Int64 { case `default`, rounded, italic }
    let size: CGFloat
    let weight: Weight
    var design: Design
    public static func system(size: CGFloat, weight: Weight = .regular, design: Design = .default) -> Font {
        Font(size: size, weight: weight, design: design)
    }
    public static let title = system(size: 28)
    public static let title2 = system(size: 22)
    public static let title3 = system(size: 20)
    public static let caption = system(size: 12)
    public func italic() -> Self { var f = self; f.design = .italic; return f }
}
public struct Color {
    public enum RGBColorSpace { case sRGB }
    let value: Int64
    init(_ value: Int64) { self.value = value }
    public init(_ space: RGBColorSpace, red: Double, green: Double, blue: Double, opacity: Double = 1) {
        func channel(_ v: Double) -> Int64 { Int64((min(1, max(0, v)) * 255).rounded()) }
        value = channel(red) << 24 | channel(green) << 16 | channel(blue) << 8 | channel(opacity)
    }
    public func opacity(_ amount: Double) -> Color { Color(value & ~255 | Int64((Double(value & 255) * amount).rounded())) }
    public static let white = Color(0xffffffff)
    public static let black = Color(0x000000ff)
    public static let clear = Color(0)
    public static let ultraThinMaterial = Color(0xffffff90)
}
extension Color: Primitive {
    public func _scene() -> Scene { Scene(Item(.shape, 0, value)) }
}
public struct Text: Primitive {
    private var raw: String
    private var ink: Color?
    private var face: Font?
    private var strong = false
    private var second: String?
    private var accent: Color?
    public init(_ value: String) { raw = value }
    public init(_ date: Date, format: Date.FormatStyle) { raw = date.formatted(format) }
    public func bold() -> Self { var copy = self; copy.strong = true; return copy }
    public func foregroundStyle(_ color: Color) -> Self {
        var copy = self
        if copy.ink == nil { copy.ink = color }
        return copy
    }
    public func font(_ font: Font) -> Self { var copy = self; copy.face = font; return copy }
    public static func + (lhs: Self, rhs: Self) -> Self {
        var copy = lhs
        copy.second = rhs.raw
        copy.accent = rhs.ink
        return copy
    }
    public func _scene() -> Scene {
        let value = raw + (second ?? "")
        let item = Item(.text, handle(value), Int64(raw.utf16.count), accent?.value ?? -1, label: value)
        if let ink { item.set(.ink, ink.value) }
        if let face {
            item.set(.font, fixed(face.size))
            item.set(.design, face.design.rawValue)
            item.set(.weight, face.weight.rawValue)
        }
        if strong { item.set(.weight, Font.Weight.bold.rawValue) }
        return Scene(item)
    }
    fileprivate func draw(at p: CGPoint) {
        let f = face ?? .system(size: 17)
        graphics(11, Double(handle(raw)), p.x, p.y, f.size, Double(f.weight.rawValue), Double(ink?.value ?? 255))
    }
}
public struct Image: Primitive {
    let value: String
    let system: Bool
    public init(_ name: String) { value = name; system = false }
    public init(systemName: String) { value = systemName; system = true }
    public func resizable() -> Self { self }
    public func scaledToFit() -> Self { self }
    public func scaledToFill() -> Self { self }
    public func _scene() -> Scene { Scene(Item(system ? .symbol : .image, handle(value))) }
}
@MainActor public func Label(_ title: String, systemImage: String) -> Scene {
    HStack(spacing: 6) { Image(systemName: systemImage); Text(title) }
}
public extension View {
    func font(_ font: Font) -> Scene {
        set(.font, fixed(font.size)).set(.weight, font.weight.rawValue).set(.design, font.design.rawValue)
    }
    func bold() -> Scene { set(.weight, 700) }
    func foregroundStyle(_ color: Color) -> Scene { set(.ink, color.value) }
    func foregroundStyle(_ first: Color, _ second: Color) -> Scene { foregroundStyle(first) }
    func multilineTextAlignment(_ alignment: Alignment) -> Scene { set(.alignment, alignment.rawValue) }
    func lineLimit(_ count: Int) -> Scene { set(.lines, Int64(count)) }
    func minimumScaleFactor(_ value: CGFloat) -> Scene { set(.minScale, fixed(value)) }
    func tracking(_ value: CGFloat) -> Scene { set(.tracking, fixed(value)) }
    func lineSpacing(_ value: CGFloat) -> Scene { set(.leading, fixed(value)) }
}

public enum CornerStyle { case continuous }
public enum LineStyle { case round, butt }
public struct StrokeStyle {
    let lineWidth: CGFloat
    let dash: [CGFloat]
    public init(lineWidth: CGFloat, lineCap: LineStyle = .butt, lineJoin: LineStyle = .round, dash: [CGFloat] = []) {
        self.lineWidth = lineWidth
        self.dash = dash
    }
}
public struct RadialGradient {
    let colors: [Color]
    public init(colors: [Color], center: Alignment, startRadius: CGFloat, endRadius: CGFloat) { self.colors = colors }
}
@MainActor public protocol Shape {
    var radius: CGFloat? { get }
    func path(in rect: CGRect) -> Path
}
public struct RoundedRectangle: Shape {
    public let radius: CGFloat?
    public init(cornerRadius: CGFloat, style: CornerStyle = .continuous) { radius = cornerRadius }
}
public struct Rectangle: Shape { public let radius: CGFloat? = 0; public init() {} }
public struct Capsule: Shape { public let radius: CGFloat? = .infinity; public init() {} }
public struct Circle: Shape {
    public let radius: CGFloat? = .infinity
    public init() {}
    public func inset(by amount: CGFloat) -> InsetCircle { InsetCircle(amount: amount) }
}
public struct InsetCircle: Shape {
    let amount: CGFloat
    public func path(in rect: CGRect) -> Path { Path(ellipseIn: rect.insetBy(dx: amount, dy: amount)) }
}
public extension Shape {
    var radius: CGFloat? { nil }
    func path(in rect: CGRect) -> Path { Path(roundedRect: rect, cornerRadius: radius ?? 0) }
    func fill(_ color: Color) -> Scene {
        if let radius { return Scene(Item(.shape, fixed(radius), color.value)) }
        return Canvas { c, size in c.fill(path(in: CGRect(origin: .zero, size: size)), with: .color(color)) }
    }
    func fill(_ gradient: RadialGradient) -> Scene {
        Scene(Item(.shape, fixed(radius ?? 0), gradient.colors.first?.value ?? 0, 0, gradient.colors.last?.value ?? 0))
    }
    func stroke(_ color: Color, lineWidth: CGFloat = 1) -> Scene { stroke(color, style: StrokeStyle(lineWidth: lineWidth)) }
    func stroke(_ color: Color, style: StrokeStyle) -> Scene {
        if let radius {
            return Scene(Item(.shape, fixed(radius), color.value, fixed(style.lineWidth),
                              fixed(style.dash.first ?? 0), fixed(style.dash.last ?? 0)))
        }
        return Canvas { c, size in c.stroke(path(in: CGRect(origin: .zero, size: size)), with: .color(color), style: style) }
    }
    func strokeBorder(_ color: Color, lineWidth: CGFloat) -> Scene { stroke(color, lineWidth: lineWidth) }
    func strokeBorder(style: StrokeStyle) -> Scene { stroke(Color(-1), style: style) }
    func strokeBorder(_ color: Color, style: StrokeStyle) -> Scene { stroke(color, style: style) }
}
public struct Glass {
    var color: Color?
    public static var regular: Self { Glass() }
    public func tint(_ value: Color) -> Self { Glass(color: value) }
    public func interactive() -> Self { self }
}
@MainActor public func GlassEffectContainer(spacing: CGFloat, @ViewBuilder content: () -> Scene) -> Scene { content() }
public extension View {
    func clipShape<S: Shape>(_ shape: S) -> Scene { effect(.clip, fixed(shape.radius ?? 0)) }
    func contentShape<S: Shape>(_ shape: S) -> Self { self }
    func glassEffect<S: Shape>(_ glass: Glass, in shape: S) -> Scene {
        background(Scene(Item(.shape, fixed(shape.radius ?? 0), glass.color?.value ?? -1)).set(.glass, 1))
    }
}

// Path commands are created by guest Swift code, including a custom Shape's
// path(in:) or Canvas closure. Send only the resulting graphics operations.
@_extern(wasm, module: "host", name: "graphics")
private func graphics(_ opcode: Int32, _ a: Double, _ b: Double, _ c: Double, _ d: Double, _ e: Double, _ f: Double)
public struct Path {
    private var commands: [(Int32, Double, Double, Double, Double, Double, Double)] = []
    public init() {}
    public init(_ build: (inout Path) -> Void) { build(&self) }
    public init(_ rect: CGRect) { self.init(roundedRect: rect, cornerRadius: 0) }
    public init(roundedRect rect: CGRect, cornerRadius: CGFloat) {
        commands.append((1, rect.minX, rect.minY, rect.width, rect.height, cornerRadius, 0))
    }
    public init(ellipseIn rect: CGRect) { commands.append((2, rect.midX, rect.midY, rect.width / 2, rect.height / 2, 0, 0)) }
    public mutating func move(to p: CGPoint) { commands.append((3, p.x, p.y, 0, 0, 0, 0)) }
    public mutating func addLine(to p: CGPoint) { commands.append((4, p.x, p.y, 0, 0, 0, 0)) }
    public mutating func addQuadCurve(to p: CGPoint, control: CGPoint) { commands.append((5, control.x, control.y, p.x, p.y, 0, 0)) }
    public mutating func addArc(center: CGPoint, radius: CGFloat, startAngle: Angle, endAngle: Angle, clockwise: Bool) {
        commands.append((6, center.x, center.y, radius, startAngle.radians, endAngle.radians, clockwise ? 1 : 0))
    }
    public mutating func addPath(_ path: Path) { commands += path.commands }
    public mutating func closeSubpath() { commands.append((7, 0, 0, 0, 0, 0, 0)) }
    fileprivate func begin() {
        graphics(0, 0, 0, 0, 0, 0, 0)
        for (op, a, b, c, d, e, f) in commands { graphics(op, a, b, c, d, e, f) }
    }
}
@MainActor public struct GraphicsContext {
    public enum Shading { case color(Color) }
    public func fill(_ path: Path, with paint: Shading) {
        if case let .color(color) = paint { path.begin(); graphics(8, Double(color.value), 0, 0, 0, 0, 0) }
    }
    public func stroke(_ path: Path, with paint: Shading, lineWidth: CGFloat) {
        stroke(path, with: paint, style: StrokeStyle(lineWidth: lineWidth))
    }
    public func stroke(_ path: Path, with paint: Shading, style: StrokeStyle) {
        if case let .color(color) = paint { path.begin(); graphics(9, Double(color.value), style.lineWidth, 0, 0, 0, 0) }
    }
    public func draw(_ text: Text, at point: CGPoint) { text.draw(at: point) }
}
@MainActor public func Canvas(_ render: @escaping (GraphicsContext, CGSize) -> Void) -> Scene {
    Window.painters.append { render(GraphicsContext(), $0) }
    return Scene(Item(.canvas, Int64(Window.painters.count)))
}

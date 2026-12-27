// Frequently used SwiftUI styles expressed with the preview renderer's primitives.
// Only the preview module compiles these declarations, never the app's Xcode target.
import Oil
import Foundation

public extension Color {
    init(red: Double, green: Double, blue: Double, opacity: Double = 1) {
        self.init(.sRGB, red: red, green: green, blue: blue, opacity: opacity)
    }
    static let red = Color(0xff3b30ff)
    static let orange = Color(0xff9500ff)
    static let yellow = Color(0xffcc00ff)
    static let green = Color(0x34c759ff)
    static let mint = Color(0x00c7beff)
    static let teal = Color(0x30b0c7ff)
    static let cyan = Color(0x32ade6ff)
    static let blue = Color(0x007affff)
    static let indigo = Color(0x5856d6ff)
    static let purple = Color(0xaf52deff)
    static let pink = Color(0xff2d55ff)
    static let brown = Color(0xa2845eff)
    static let gray = Color(0x8e8e93ff)
    static let accentColor = blue
    @MainActor static var primary: Color { metric(1) != 0 ? .white : .black }
    @MainActor static var secondary: Color { metric(1) != 0 ? Color(0xebebf599) : Color(0x3c3c4399) }
}

public extension Font {
    static let largeTitle = system(size: 34)
    static let headline = system(size: 17, weight: .semibold)
    static let subheadline = system(size: 15)
    static let body = system(size: 17)
    static let callout = system(size: 16)
    static let footnote = system(size: 13)
    static let caption2 = system(size: 11)
    func weight(_ weight: Weight) -> Self { .system(size: size, weight: weight, design: design) }
    func bold() -> Self { weight(.bold) }
}

public extension View {
    func fontWeight(_ weight: Font.Weight) -> Scene { set(.weight, weight.rawValue) }
    func foregroundColor(_ color: Color) -> Scene { foregroundStyle(color) }
    func cornerRadius(_ radius: CGFloat) -> Scene { clipShape(RoundedRectangle(cornerRadius: radius)) }
    func shadow(radius: CGFloat, x: CGFloat = 0, y: CGFloat = 0) -> Scene {
        shadow(color: Color.black.opacity(0.33), radius: radius, x: x, y: y)
    }
}

public extension Toggle {
    init(_ title: String, isOn: Binding<Bool>) { self.init(isOn: isOn) { Text(title) } }
}

@MainActor public func ForEach(_ data: Range<Int>, @ViewBuilder content: (Int) -> Scene) -> Scene {
    ForEach(data, id: \.self, content: content)
}

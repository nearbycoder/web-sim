import Foundation

// WASI sees only a read-only bundle and this app's private virtual files.
public struct AppBundle {
    public static let main = AppBundle()
    public func url(forResource name: String, withExtension suffix: String) -> URL? {
        URL(fileURLWithPath: "/bundle/\(name).\(suffix)")
    }
}

@_extern(wasm, module: "host", name: "play")
private func audio(_ ptr: UnsafeRawPointer, _ bytes: Int32)
public final class AVAudioPlayer {
    private let data: Data
    public init(data: Data) throws { self.data = data }
    public func play() { data.withUnsafeBytes { if let p = $0.baseAddress { audio(p, Int32($0.count)) } } }
}

// No native photos, haptics, Settings requests or Apple framework imports.
public enum UIApplication { public static let openSettingsURLString = "" }
public struct UINotificationFeedbackGenerator {
    public enum Feedback { case success }
    public init() {}
    public func notificationOccurred(_ feedback: Feedback) {}
}
public struct UIImpactFeedbackGenerator {
    public enum Style { case soft }
    public init(style: Style) {}
    public func impactOccurred() {}
}
public struct UIImage {
    public let size = CGSize.zero
    fileprivate init() {}
    public init?(data: Data) { return nil }
    public func jpegData(compressionQuality: CGFloat) -> Data? { nil }
    public func draw(in rect: CGRect) {}
}
public extension Image { init(uiImage: UIImage) { self.init(systemName: "photo") } }
public final class UIGraphicsImageRendererFormat { public var scale: CGFloat = 1; public init() {} }
public struct UIGraphicsImageRenderer {
    public init(size: CGSize, format: UIGraphicsImageRendererFormat) {}
    public func image(_ draw: (()) -> Void) -> UIImage { UIImage() }
}
public struct PhotosPickerItem: Equatable {
    public func loadTransferable(type: Data.Type) async throws -> Data? { nil }
}
public enum PhotosFilter { case images }
@MainActor public func PhotosPicker(selection: Binding<PhotosPickerItem?>, matching: PhotosFilter,
                                    @ViewBuilder label: () -> Scene) -> Button {
    Button(action: { Window.announce("Photos are unavailable in this preview.") }, label: label)
}

// Type-level compatibility for presentation effects. Render the settled value.
// The guest's Task.sleep and model updates run independently of these effects.
public struct CGAffineTransform { public init(translationX: CGFloat, y: CGFloat) {} }
public struct ProjectionTransform { public init(_ transform: CGAffineTransform) {} }
public protocol GeometryEffect {}
public enum Animation {
    case snappy
    case easeOut(duration: Double), easeInOut(duration: Double), spring(duration: Double)
    case linear(duration: Double), smooth(duration: Double)
    public func repeatForever(autoreverses: Bool) -> Self { self }
}
@discardableResult public func withAnimation<T>(_ animation: Animation, _ body: () -> T) -> T { body() }
public struct Transition {
    public static let opacity = Transition()
    public static func scale(scale: CGFloat, anchor: Alignment = .center) -> Self { Self() }
    public static func move(edge: Edge) -> Self { Self() }
    public static func asymmetric(insertion: Self, removal: Self) -> Self { Self() }
    public func combined(with: Self) -> Self { self }
}
public enum ContentTransition { case numericText(value: Double = 0) }
public enum SymbolEffect {
    case bounce, variableColor
    public var iterative: Self { self }
}
public enum SymbolRenderingMode { case palette }
public enum SensoryFeedback {
    public enum Weight { case light }
    case impact(weight: Weight)
}
public enum AccessibilityChildren { case ignore, combine }
public enum AccessibilityDirection { case increment, decrement }
public struct AccessibilityTraits: OptionSet {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let isSelected = Self(rawValue: 1)
    public static let updatesFrequently = Self(rawValue: 2)
}
public extension View {
    func accessibilityAddTraits(_ traits: AccessibilityTraits) -> Self { self }
    func accessibilityElement(children: AccessibilityChildren) -> Self { self }
    func accessibilityHint(_ hint: String) -> Self { self }
    func accessibilityAdjustableAction(_ action: (AccessibilityDirection) -> Void) -> Self { self }
    func animation<T>(_ animation: Animation, value: T) -> Self { self }
    func transition(_ t: Transition) -> Self { self }
    func contentTransition(_ transition: ContentTransition) -> Self { self }
    func modifier<T: GeometryEffect>(_ effect: T) -> Self { self }
    func symbolEffect<T>(_ effect: SymbolEffect, value: T) -> Self { self }
    func symbolEffect(_ effect: SymbolEffect, isActive: Bool) -> Self { self }
    func symbolRenderingMode(_ mode: SymbolRenderingMode) -> Self { self }
    func sensoryFeedback<T>(_ feedback: SensoryFeedback, trigger: T) -> Self { self }
    func glassEffectID<T>(_ value: T, in id: Namespace.ID) -> Self { self }
    func matchedGeometryEffect<T>(id: T, in namespace: Namespace.ID) -> Self { self }
}

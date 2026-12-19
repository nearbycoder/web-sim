import Foundation

public enum ButtonRole { case destructive }
public enum StandardButtonStyle { case plain, glass, bordered }
public enum ButtonBorderShape { case circle }
@MainActor public struct ButtonStyleConfiguration {
    public let label: Scene
    public let isPressed: Bool
}
@MainActor public protocol ButtonStyle {
    typealias Configuration = ButtonStyleConfiguration
    associatedtype Body: View
    @ViewBuilder func makeBody(configuration: Configuration) -> Body
}
public struct Button: Primitive {
    let action: () -> Void
    let label: Scene
    public init(role: ButtonRole? = nil, action: @escaping () -> Void, @ViewBuilder label: () -> Scene) {
        self.label = label()
        self.action = action
    }
    public init(_ title: String, role: ButtonRole? = nil, action: @escaping () -> Void) {
        self.init(role: role, action: action) { Text(title) }
    }
    private func build(_ content: Scene) -> Scene {
        var item = Item(.button, children: [content.item])
        item.button = item.node
        item.set(.action, Window.register(action))
        item.set(.label, handle(label.item.label))
        return Scene(item)
    }
    public func _scene() -> Scene { build(label) }
    public func buttonStyle<S: ButtonStyle>(_ style: S) -> Scene {
        let config = ButtonStyleConfiguration(label: label, isPressed: false)
        return build(style.makeBody(configuration: config)._scene())
    }
}
public extension View {
    func buttonStyle(_ style: StandardButtonStyle) -> Scene {
        style == .plain ? _scene() : padding(4).glassEffect(.regular, in: Circle())
    }
    func buttonBorderShape(_ shape: ButtonBorderShape) -> Self { self }
}
@MainActor public func Link(destination: URL, @ViewBuilder label: () -> Scene) -> Button {
    Button(action: { Window.announce("Opening external links is unavailable.") }, label: label)
}
@MainActor public func ProgressView() -> Scene { Image(systemName: "ellipsis")._scene() }
public struct SwitchToggleStyle {
    let tint: Color
    public init(tint: Color) { self.tint = tint }
}
public struct Toggle: Primitive {
    let isOn: Binding<Bool>
    let label: Scene
    public init(isOn: Binding<Bool>, @ViewBuilder label: () -> Scene) { self.isOn = isOn; self.label = label() }
    public func _scene() -> Scene { toggleStyle(.init(tint: Color(0x34c759ff))) }
    public func toggleStyle(_ style: SwitchToggleStyle) -> Scene {
        let active = isOn.wrappedValue
        return Button { isOn.wrappedValue.toggle() } label: {
            HStack(spacing: 12) {
                label
                Spacer(minLength: 0)
                Circle().fill(.white).frame(width: 27, height: 27)
                    .frame(width: 47, height: 27, alignment: active ? .trailing : .leading)
                    .padding(2).background(Capsule().fill(active ? style.tint : Color(0xb8bac0ff)))
            }
        }.accessibilityValue(active ? "On" : "Off")
    }
}
private struct FieldTarget { let id: UInt64 }
@MainActor public func TextField(_ title: String, text: Binding<String>, file: StaticString = #fileID, line: Int = #line) -> Scene {
    let id = Window.slot(file, line, 0)
    return Button { Window.focused = id } label: {
        Text(text.wrappedValue.isEmpty ? title : text.wrappedValue)
            .foregroundStyle(text.wrappedValue.isEmpty ? Color(0x85858bff) : Color(0x242429ff))
            .lineLimit(1).frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
            .overlay(alignment: .bottom) { if Window.focused == id { Color(0x3785faff).frame(height: 2) } }
    }.accessibilityLabel(title)
        .mapItem { var item = $0; item.payload = FieldTarget(id: id); return item }
        .observe { _ in if Window.focused == id { Window.editing = text } }
}
public enum KeyboardType { case numberPad }
public enum TextInputAutocapitalization { case words }
public enum SubmitLabel { case done }
public extension View {
    func keyboardType(_ type: KeyboardType) -> Self { self }
    func textInputAutocapitalization(_ type: TextInputAutocapitalization) -> Self { self }
    func submitLabel(_ label: SubmitLabel) -> Self { self }
    func autocorrectionDisabled() -> Self { self }
    func focused(_ binding: Binding<Bool>) -> Scene {
        let scene = _scene()
        if binding.wrappedValue, let field = scene.items.first?.payload as? FieldTarget {
            Window.focused = field.id
            binding.wrappedValue = false
        }
        return scene
    }
}

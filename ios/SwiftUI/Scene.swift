import Oil
import Foundation

// The Swift builder only binds source-level types to numeric declarations.
// All measurements, proposals, placement and clipping live in oil/swiftsource.
typealias Node = UInt64

func fixed(_ n: CGFloat) -> Int64 { n.isFinite ? Int64((n * 1000).rounded()) : 1_000_000_000 }
func points(_ n: Int64) -> CGFloat { CGFloat(n) / 1000 }
func pointSize(_ node: Node) -> CGSize { CGSize(width: points(extent(node, false)), height: points(extent(node, true))) }

// Keep these numeric tags in sync with 00-abi.oil. Color and text span
// handles are never interpreted as Swift pointers by the layout engine.
enum Kind: UInt64 {
    case text = 1, symbol, image, shape, canvas, spacer, horizontal, vertical, depth,
         grid, fits, scroll, frame, fixedSize, padding, background, overlay, layout,
         reader, button, effects, row
}
enum Field: UInt64 {
    case font = 1, weight, design, ink, lines, minScale, tracking, leading, alignment,
         opacity, x, y, scale, angle, grayscale, clip, hidden, disabled, noHit, action,
         label, inaccessible, detail, shadow, blur, dx, dy, priority, glass, escape, scrollID
}
@MainActor struct Item {
    let node: Node
    var label: String
    var button: Node?
    var payload: Any?
    init(_ kind: Kind, _ a: Int64 = 0, _ b: Int64 = 0, _ c: Int64 = 0, _ d: Int64 = 0, _ e: Int64 = 0,
         children: [Item] = [], label: String = "") {
        node = newNode(kind.rawValue, a, b, c, d, e)
        for child in children { appendChild(node, child.node) }
        self.label = label.isEmpty ? children.map(\.label).filter { !$0.isEmpty }.joined(separator: " ") : label
        switch kind {
        case .frame, .fixedSize, .effects, .padding: button = children.first?.button
        default: break
        }
    }
    func set(_ key: Field, _ value: Int64) { attribute(node, key.rawValue, value) }
    mutating func describe(_ value: String) {
        label = value
        attribute(button ?? node, Field.label.rawValue, handle(value))
    }
}

@MainActor public protocol View {
    associatedtype Body: View
    @ViewBuilder var body: Body { get }
    func _scene() -> Scene
}
public extension View { func _scene() -> Scene { body._scene() } }
public protocol Primitive: View where Body == EmptyView {}
@MainActor public extension Primitive { var body: EmptyView { EmptyView() } }
public struct EmptyView: View {
    public typealias Body = EmptyView
    public var body: EmptyView { return self }
    public init() {}
    public func _scene() -> Scene { Scene([]) }
}

@MainActor @resultBuilder public enum ViewBuilder {
    public static func buildExpression<V: View>(_ v: V) -> Scene { v._scene() }
    public static func buildBlock(_ items: Scene...) -> Scene { Scene(items.flatMap(\.items)) }
    public static func buildEither(first: Scene) -> Scene { first }
    public static func buildEither(second: Scene) -> Scene { second }
    public static func buildOptional(_ item: Scene?) -> Scene { item ?? Scene([]) }
    public static func buildArray(_ items: [Scene]) -> Scene { Scene(items.flatMap(\.items)) }
    public static func buildLimitedAvailability(_ content: Scene) -> Scene { content }
}
public struct Scene: Primitive {
    var items: [Item]
    var item: Item { items.count == 1 ? items[0] : Item(.vertical, children: items) }
    init(_ items: [Item]) { self.items = items }
    init(_ item: Item) { items = [item] }
    public func _scene() -> Scene { self }
}
public enum Axis: Int64 { case horizontal, vertical }
public enum Alignment: Int64 {
    case center, leading, trailing, top, bottom, topLeading, topTrailing, bottomTrailing, firstTextBaseline
}
public typealias HorizontalAlignment = Alignment
public typealias VerticalAlignment = Alignment
public enum Edge: Int64 { case all, horizontal, vertical, leading, trailing, top, bottom }
public struct GeometryProxy { public let size: CGSize }
public struct Angle {
    public var radians: Double
    public static func degrees(_ n: Double) -> Angle { .init(radians: n * .pi / 180) }
}

extension View {
    func mapItem(_ f: (Item) -> Item) -> Scene { Scene(_scene().items.map(f)) }
    func set(_ field: Field, _ value: Int64) -> Scene {
        mapItem { item in item.set(field, value); return item }
    }
    func effect(_ field: Field, _ value: Int64) -> Scene { wrap(.effects).set(field, value) }
    func wrap(_ kind: Kind, _ a: Int64 = 0, _ b: Int64 = 0, _ c: Int64 = 0, _ d: Int64 = 0, _ e: Int64 = 0) -> Scene {
        mapItem { Item(kind, a, b, c, d, e, children: [$0]) }
    }
    func observe(_ run: @escaping (Item) -> Void) -> Scene {
        let scene = _scene()
        for item in scene.items {
            Window.afterLayout.append(Window.capture { if present(item.node) { run(item) } })
        }
        return scene
    }
}
public extension View {
    func frame(width: CGFloat? = nil, height: CGFloat? = nil, alignment: Alignment = .center) -> Scene {
        frame(minWidth: width, maxWidth: width, minHeight: height, maxHeight: height, alignment: alignment)
    }
    func frame(minWidth: CGFloat? = nil, maxWidth: CGFloat? = nil,
               minHeight: CGFloat? = nil, maxHeight: CGFloat? = nil, alignment: Alignment = .center) -> Scene {
        wrap(.frame, minWidth.map(fixed) ?? -1, maxWidth.map(fixed) ?? -1,
             minHeight.map(fixed) ?? -1, maxHeight.map(fixed) ?? -1, alignment.rawValue)
    }
    func padding(_ amount: CGFloat = 16) -> Scene { padding(.all, amount) }
    func padding(_ edge: Edge, _ amount: CGFloat = 16) -> Scene { wrap(.padding, edge.rawValue, fixed(amount)) }
    func fixedSize(horizontal: Bool = true, vertical: Bool = true) -> Scene {
        wrap(.fixedSize, horizontal ? 1 : 0, vertical ? 1 : 0)
    }
    func layoutPriority(_ p: Double) -> Scene { set(.priority, fixed(CGFloat(p))) }
    func background<V: View>(_ content: V) -> Scene { decorated(content, .background, .center) }
    func background(_ color: Color) -> Scene { decorated(color, .background, .center) }
    func background<V: View>(@ViewBuilder content: () -> V) -> Scene { background(content()) }
    func overlay<V: View>(_ content: V) -> Scene { decorated(content, .overlay, .center) }
    func overlay<V: View>(alignment: Alignment = .center, @ViewBuilder content: () -> V) -> Scene {
        decorated(content(), .overlay, alignment)
    }
    private func decorated<V: View>(_ other: V, _ kind: Kind, _ alignment: Alignment) -> Scene {
        mapItem { child in
            var item = Item(kind, alignment.rawValue, children: [child, other._scene().item], label: child.label)
            item.button = child.button
            return item
        }
    }
    func id<T: Hashable>(_ value: T) -> Scene { Window.scoped(value) { _scene() } }
    func onGeometryChange<T: Equatable>(for type: T.Type, of read: @escaping (GeometryProxy) -> T,
                                         action: @escaping (T) -> Void, file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
        let stored = State<T?>(wrappedValue: nil, file: file, line: line, column: column)
        let previous = stored.wrappedValue
        return observe { item in
            let value = read(GeometryProxy(size: pointSize(item.node)))
            if previous != value { stored.wrappedValue = value; action(value) }
        }
    }
    func onAppear(perform action: @escaping () -> Void, file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
        let key = Window.slot(file, line, column)
        return observe { _ in
            if Window.previous[key] == nil { action() }
            Window.disappear[key] = {}
        }
    }
    func onDisappear(perform action: @escaping () -> Void, file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
        let key = Window.slot(file, line, column)
        return observe { _ in Window.disappear[key] = action }
    }
    func onChange<T: Equatable>(of value: T, _ action: @escaping (T, T) -> Void,
                                file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
        let last = State(wrappedValue: value, file: file, line: line, column: column)
        let old = last.wrappedValue
        return observe { _ in if old != value { last.wrappedValue = value; action(old, value) } }
    }
    func onChange<T: Equatable>(of value: T, _ action: @escaping () -> Void,
                                file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
        onChange(of: value, { _, _ in action() }, file: file, line: line, column: column)
    }
    func environment<T>(_ object: T) -> Scene { Window.provide(object); return _scene() }
    func environment<T>(_ key: KeyPath<EnvironmentValues, T>, _ value: T) -> Scene { _scene() }
    func ignoresSafeArea() -> Scene { set(.escape, 1) }
    func hidden() -> Scene { set(.hidden, 1) }
    func opacity(_ value: Double) -> Scene { effect(.opacity, fixed(CGFloat(value))) }
    func offset(x: CGFloat = 0, y: CGFloat = 0) -> Scene { effect(.x, fixed(x)).set(.y, fixed(y)) }
    func scaleEffect(_ value: CGFloat) -> Scene { effect(.scale, fixed(value)) }
    func rotationEffect(_ angle: Angle) -> Scene { effect(.angle, fixed(CGFloat(angle.radians))) }
    func grayscale(_ value: Double) -> Scene { effect(.grayscale, fixed(CGFloat(value))) }
    func shadow(color: Color, radius: CGFloat, x: CGFloat = 0, y: CGFloat = 0) -> Scene {
        effect(.shadow, color.value).set(.blur, fixed(radius)).set(.dx, fixed(x)).set(.dy, fixed(y))
    }
    func allowsHitTesting(_ value: Bool) -> Scene { set(.noHit, value ? 0 : 1) }
    func disabled(_ value: Bool) -> Scene { set(.disabled, value ? 1 : 0) }
    func accessibilityHidden(_ value: Bool) -> Scene { set(.inaccessible, value ? 1 : 0) }
    func accessibilityLabel(_ value: String) -> Scene {
        mapItem { item in var result = item; result.describe(value); return result }
    }
    func accessibilityValue(_ value: String) -> Scene { set(.detail, handle(value)) }
}

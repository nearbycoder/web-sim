import Foundation

// A view builds zero or more layout items. Groups and ForEach splice their items
// into the parent, which keeps spacing and grid sizing independent of grouping.
@MainActor public protocol View {
    associatedtype Body: View
    @ViewBuilder var body: Body { get }
    func _scene() -> Scene
}
public extension View {
    func _scene() -> Scene { body._scene() }
}
public protocol Primitive: View where Body == EmptyView {}
public extension Primitive { var body: EmptyView { EmptyView() } }
public struct EmptyView: Primitive {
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
    var item: Item { items.count == 1 ? items[0] : stack(.vertical, .center, 0, items) }
    init(_ items: [Item]) { self.items = items }
    init(_ item: Item) { self.items = [item] }
    public func _scene() -> Scene { self }
}

@MainActor struct Item {
    var growX = false
    var growY = false
    var spacer = false
    var priority: Double = 0
    var label: Scene? = nil
    var action: (() -> Void)? = nil
    var place: (CGSize, Style) -> Layer

    func map(_ run: @escaping (CGSize, Style, (CGSize, Style) -> Layer) -> Layer) -> Item {
        var copy = self
        copy.place = { size, style in run(size, style, place) }
        return copy
    }
}

struct Style {
    var font = Font.system(size: 17)
    var ink = "#263c32"
    var disabled = false
    var lines: Int?
    var minScale: CGFloat = 1
    var tracking: CGFloat = 0
    var leading: CGFloat = 0
    var textAlignment: Alignment = .leading
}

// Coordinates are logical points. Paint, accessibility and hit testing use the
// same tree. Optional attributes keep the wire representation small.
public struct Layer: Encodable {
    var kind: String
    var x: CGFloat = 0
    var y: CGFloat = 0
    var w: CGFloat
    var h: CGFloat
    var children: [Layer]?
    var color: String?
    var value: String?
    var label: String?
    var detail: String?
    var size: CGFloat?
    var weight: Int?
    var tracking: CGFloat?
    var alpha: Double?
    var scale: CGFloat?
    var grayscale: CGFloat?
    var clip: CGFloat?
    var radius: CGFloat?
    var line: CGFloat?
    var dash: [CGFloat]?
    var shadow: Shadow?
    var action: Int?
    var disabled: Bool?
    var hidden: Bool?
    var id: String?
    var effect: String?

    var bounds: CGSize { CGSize(width: w, height: h) }
    init(_ kind: String = "group", _ w: CGFloat = 0, _ h: CGFloat = 0, _ children: [Layer] = []) {
        self.kind = kind
        self.w = w.isFinite ? max(0, w) : 0
        self.h = h.isFinite ? max(0, h) : 0
        if !children.isEmpty { self.children = children }
    }
    func at(_ x: CGFloat, _ y: CGFloat) -> Layer {
        var copy = self
        copy.x += x
        copy.y += y
        return copy
    }
    func aligned(in size: CGSize, _ alignment: Alignment) -> Layer {
        at((size.width - w) * alignment.x, (size.height - h) * alignment.y)
    }
}

struct Shadow: Encodable {
    var color: String
    var blur: CGFloat
    var x: CGFloat
    var y: CGFloat
}

public enum Axis { case horizontal, vertical }
public enum Alignment {
    case leading, center, trailing, top, bottom, topLeading, topTrailing, bottomTrailing, firstTextBaseline
    var x: CGFloat {
        switch self {
        case .leading, .topLeading: 0
        case .trailing, .topTrailing, .bottomTrailing: 1
        default: 0.5
        }
    }
    var y: CGFloat {
        switch self {
        case .top, .topLeading, .topTrailing: 0
        case .bottom, .bottomTrailing, .firstTextBaseline: 1
        default: 0.5
        }
    }
}
public typealias HorizontalAlignment = Alignment
public typealias VerticalAlignment = Alignment
public enum Edge { case leading, trailing, top, bottom, horizontal, vertical, all }
public struct GeometryProxy { public let size: CGSize }
public struct Angle {
    public var radians: Double
    public static func degrees(_ n: Double) -> Angle { .init(radians: n * .pi / 180) }
}

extension View {
    func mapItem(_ transform: (Item) -> Item) -> Scene { Scene(_scene().items.map(transform)) }
    func styled(_ change: @escaping (inout Style) -> Void) -> Scene {
        mapItem { item in
            item.map { size, style, draw in
                var style = style
                change(&style)
                return draw(size, style)
            }
        }
    }
    func painted(_ change: @escaping (inout Layer) -> Void) -> Scene {
        mapItem { item in
            item.map { size, style, draw in
                var layer = draw(size, style)
                change(&layer)
                return layer
            }
        }
    }
}
public extension View {
    func frame(width: CGFloat? = nil, height: CGFloat? = nil, alignment: Alignment = .center) -> Scene {
        mapItem { item in
            var frame = item.map { size, style, draw in
                let child = draw(CGSize(width: width ?? size.width, height: height ?? size.height), style)
                let target = CGSize(width: width ?? child.w, height: height ?? child.h)
                return Layer("group", target.width, target.height, [child.aligned(in: target, alignment)])
            }
            if width != nil { frame.growX = false }
            if height != nil { frame.growY = false }
            return frame
        }
    }
    func frame(minWidth: CGFloat? = nil, maxWidth: CGFloat? = nil,
               minHeight: CGFloat? = nil, maxHeight: CGFloat? = nil, alignment: Alignment = .center) -> Scene {
        mapItem { item in
            var frame = item.map { size, style, draw in
                let w = max(minWidth ?? 0, min(maxWidth ?? .infinity, size.width))
                let h = max(minHeight ?? 0, min(maxHeight ?? .infinity, size.height))
                let child = draw(CGSize(width: w, height: h), style)
                let target = CGSize(
                    width: max(minWidth ?? 0, maxWidth == .infinity && w.isFinite ? w : min(maxWidth ?? .infinity, child.w)),
                    height: max(minHeight ?? 0, maxHeight == .infinity && h.isFinite ? h : min(maxHeight ?? .infinity, child.h))
                )
                return Layer("group", target.width, target.height, [child.aligned(in: target, alignment)])
            }
            if let maxWidth { frame.growX = maxWidth.isInfinite }
            if let maxHeight { frame.growY = maxHeight.isInfinite }
            return frame
        }
    }
    func padding(_ amount: CGFloat = 16) -> Scene { padding(.all, amount) }
    func padding(_ edge: Edge, _ amount: CGFloat = 16) -> Scene {
        let left = [.all, .horizontal, .leading].contains(edge) ? amount : 0
        let right = [.all, .horizontal, .trailing].contains(edge) ? amount : 0
        let top = [.all, .vertical, .top].contains(edge) ? amount : 0
        let bottom = [.all, .vertical, .bottom].contains(edge) ? amount : 0
        return mapItem { item in
            item.map { size, style, draw in
                let inner = CGSize(width: max(0, size.width - left - right), height: max(0, size.height - top - bottom))
                let child = draw(inner, style)
                return Layer("group", child.w + left + right, child.h + top + bottom, [child.at(left, top)])
            }
        }
    }
    func fixedSize(horizontal: Bool = true, vertical: Bool = true) -> Scene {
        mapItem { item in
            var fixed = item.map { size, style, draw in
                draw(CGSize(width: horizontal ? .infinity : size.width, height: vertical ? .infinity : size.height), style)
            }
            if horizontal { fixed.growX = false }
            if vertical { fixed.growY = false }
            return fixed
        }
    }
    func layoutPriority(_ value: Double) -> Scene {
        mapItem { item in var copy = item; copy.priority = value; return copy }
    }
    func onGeometryChange<T: Equatable>(for type: T.Type, of read: @escaping (GeometryProxy) -> T,
                                         action: @escaping (T) -> Void, file: String = #fileID, line: Int = #line) -> Scene {
        let state = State<T?>(wrappedValue: nil, file: file, line: line)
        return painted { layer in
            let value = read(GeometryProxy(size: layer.bounds))
            if state.wrappedValue != value {
                state.wrappedValue = value
                action(value)
                Window.changed = true
            }
        }
    }
    func background<V: View>(_ content: V) -> Scene { decorated(content, behind: true, alignment: .center) }
    func background(_ color: Color) -> Scene { decorated(color, behind: true, alignment: .center) }
    func background<V: View>(@ViewBuilder content: () -> V) -> Scene { background(content()) }
    func overlay<V: View>(_ content: V) -> Scene { decorated(content, behind: false, alignment: .center) }
    func overlay<V: View>(alignment: Alignment = .center, @ViewBuilder content: () -> V) -> Scene {
        decorated(content(), behind: false, alignment: alignment)
    }
    private func decorated<V: View>(_ view: V, behind: Bool, alignment: Alignment) -> Scene {
        let other = view._scene().item
        return mapItem { item in
            item.map { size, style, draw in
                let child = draw(size, style)
                let decor = other.place(child.bounds, style).aligned(in: child.bounds, alignment)
                return Layer("group", child.w, child.h, behind ? [decor, child] : [child, decor])
            }
        }
    }
}

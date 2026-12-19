import Oil
import Foundation

@MainActor public func Group(@ViewBuilder content: () -> Scene) -> Scene { content() }
@MainActor public func ForEach<C: Collection, ID: Hashable>(_ data: C, id: KeyPath<C.Element, ID>,
                                                            @ViewBuilder content: (C.Element) -> Scene) -> Scene {
    Scene(data.flatMap { element in Window.scoped(element[keyPath: id]) { content(element).items } })
}
@MainActor public func ForEach<C: Collection>(_ data: C, @ViewBuilder content: (C.Element) -> Scene) -> Scene where C.Element: Identifiable {
    ForEach(data, id: \.id, content: content)
}
@MainActor public func VStack(alignment: Alignment = .center, spacing: CGFloat = 8, @ViewBuilder content: () -> Scene) -> Scene {
    Scene(Item(.vertical, fixed(spacing), alignment.rawValue, children: content().items))
}
@MainActor public func HStack(alignment: Alignment = .center, spacing: CGFloat = 8, @ViewBuilder content: () -> Scene) -> Scene {
    Scene(Item(.horizontal, fixed(spacing), alignment.rawValue, children: content().items))
}
@MainActor public func ZStack(alignment: Alignment = .center, @ViewBuilder content: () -> Scene) -> Scene {
    Scene(Item(.depth, 0, alignment.rawValue, children: content().items))
}
@MainActor public func Spacer(minLength: CGFloat = 8) -> Scene { Scene(Item(.spacer, fixed(minLength))) }
@MainActor public func Divider() -> Scene { Color.black.opacity(0.09).frame(height: 1) }
@MainActor public func ScrollView(_ axis: Axis = .vertical, showsIndicators: Bool = true,
                                  @ViewBuilder content: () -> Scene, file: StaticString = #fileID, line: Int = #line) -> Scene {
    let slot = Window.slot(file, line, 0)
    return Scene(Item(.scroll, axis.rawValue, showsIndicators ? 1 : 0, children: [content().item])).set(.scrollID, Int64(slot))
}
public enum ScrollBounceBehavior { case basedOnSize }
public extension View {
    func scrollBounceBehavior(_ behavior: ScrollBounceBehavior) -> Self { self }
    func scrollDisabled(_ value: Bool) -> Scene { set(.noHit, value ? 2 : 0) }
}
@MainActor public func ViewThatFits(in axis: Axis, @ViewBuilder content: () -> Scene) -> Scene {
    let previous = Window.fitting
    Window.fitting = true
    defer { Window.fitting = previous }
    return Scene(Item(.fits, axis.rawValue, children: content().items))
}
@MainActor public func GeometryReader(@ViewBuilder content: (GeometryProxy) -> Scene,
                                      file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
    let size = State<CGSize?>(wrappedValue: nil, file: file, line: line, column: column)
    let previous = size.wrappedValue
    let children = previous.map { [content(GeometryProxy(size: $0)).item] } ?? []
    return Scene(Item(.reader, children: children)).observe { item in
        let measured = pointSize(item.node)
        if previous != measured { size.wrappedValue = measured }
    }
}
public struct GridItem {
    public enum Size {
        case adaptive(minimum: CGFloat, maximum: CGFloat = .infinity)
        case flexible(minimum: CGFloat = 10, maximum: CGFloat = .infinity)
    }
    let size: Size
    let spacing: CGFloat
    public init(_ size: Size, spacing: CGFloat = 8) { self.size = size; self.spacing = spacing }
}
@MainActor public func LazyVGrid(columns: [GridItem], spacing: CGFloat = 8, @ViewBuilder content: () -> Scene) -> Scene {
    guard let col = columns.first else { return Scene([]) }
    let children = content().items
    switch col.size {
    case .adaptive(let min, let max):
        return Scene(Item(.grid, fixed(col.spacing), fixed(spacing), 0, fixed(min), fixed(max), children: children))
    case .flexible:
        return Scene(Item(.grid, fixed(col.spacing), fixed(spacing), Int64(columns.count), children: children))
    }
}
@MainActor public func Grid(horizontalSpacing: CGFloat, verticalSpacing: CGFloat, @ViewBuilder content: () -> Scene) -> Scene {
    Scene(Item(.vertical, fixed(verticalSpacing), children: content().items.compactMap { row in
        guard let children = row.payload as? [Item] else { return nil }
        return Item(.horizontal, fixed(horizontalSpacing), children: children)
    }))
}
@MainActor public func GridRow(@ViewBuilder content: () -> Scene) -> Scene {
    var row = Item(.row)
    row.payload = content().items
    return Scene(row)
}

public struct VStackLayout {
    let alignment: Alignment
    let spacing: CGFloat
    public init(alignment: Alignment = .center, spacing: CGFloat) { self.alignment = alignment; self.spacing = spacing }
}
public struct HStackLayout {
    let alignment: Alignment
    let spacing: CGFloat
    public init(alignment: Alignment = .center, spacing: CGFloat) { self.alignment = alignment; self.spacing = spacing }
}
@MainActor public struct AnyLayout {
    private let build: (Scene) -> Scene
    public init(_ layout: HStackLayout) { build = { scene in HStack(alignment: layout.alignment, spacing: layout.spacing) { scene } } }
    public init(_ layout: VStackLayout) { build = { scene in VStack(alignment: layout.alignment, spacing: layout.spacing) { scene } } }
    public func callAsFunction(@ViewBuilder content: () -> Scene) -> Scene { build(content()) }
}

// Execute the guest's own sizeThatFits and placeSubviews for a custom Layout.
// Its subviews' intrinsic sizes come from the completed Oil measurement pass.
public struct ProposedViewSize {
    public let width: CGFloat?
    public let height: CGFloat?
    public static let unspecified = ProposedViewSize(.init(width: CGFloat.infinity, height: CGFloat.infinity))
    public init(_ size: CGSize) {
        width = size.width >= 1_000_000 ? nil : size.width
        height = size.height >= 1_000_000 ? nil : size.height
    }
}
public struct LayoutSubview {
    let node: Node
    public func sizeThatFits(_ proposal: ProposedViewSize) -> CGSize { pointSize(node) }
    public func place(at origin: CGPoint, proposal: ProposedViewSize) {
        customRect(node, fixed(origin.x), fixed(origin.y), fixed(proposal.width ?? 0), fixed(proposal.height ?? 0))
    }
}
@MainActor public protocol Layout {
    typealias Subviews = [LayoutSubview]
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ())
}
public extension Layout {
    func callAsFunction(@ViewBuilder content: () -> Scene) -> Scene {
        let children = content().items
        let item = Item(.layout, Int64(Window.layouts.count + 1), children: children)
        let views = children.map { LayoutSubview(node: $0.node) }
        Window.layouts.append { proposed in
            var cache: Void = ()
            let proposal = ProposedViewSize(proposed)
            let result = sizeThatFits(proposal: proposal, subviews: views, cache: &cache)
            customRect(item.node, 0, 0, fixed(result.width), fixed(result.height))
            placeSubviews(in: CGRect(origin: .zero, size: result), proposal: proposal, subviews: views, cache: &cache)
        }
        return Scene(item)
    }
}

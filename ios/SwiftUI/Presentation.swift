import Foundation

// The source binds selections and supplies page/toolbar builders. Unselected
// pages remain lazy so their appearance handlers never run in the background.
struct TabItem {
    let title: String
    let icon: String
    let value: AnyHashable
    let page: () -> Scene
}
public enum TabViewStyle { case sidebarAdaptable }
@MainActor public func Tab<Value: Hashable>(_ title: String, systemImage: String, value: Value,
                                            @ViewBuilder content: @escaping () -> Scene) -> Scene {
    var item = Item(.row)
    item.payload = TabItem(title: title, icon: systemImage, value: value, page: content)
    return Scene(item)
}
public struct TabView<Selection: Hashable>: Primitive {
    let selection: Binding<Selection>
    let tabs: [TabItem]
    public init(selection: Binding<Selection>, @ViewBuilder content: () -> Scene) {
        self.selection = selection
        tabs = content().items.compactMap { $0.payload as? TabItem }
    }
    public func _scene() -> Scene {
        guard let active = tabs.first(where: { $0.value == AnyHashable(selection.wrappedValue) }) else { return Scene([]) }
        let page = Window.scoped(selection.wrappedValue) { active.page() }
        return VStack(spacing: 0) {
            page.frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            HStack(spacing: 0) {
                ForEach(tabs, id: \.value) { tab in
                    Button { if let value = tab.value.base as? Selection { selection.wrappedValue = value } } label: {
                        VStack(spacing: 3) {
                            Image(systemName: tab.icon).font(.system(size: 21, weight: .semibold))
                            Text(tab.title).font(.system(size: 11, weight: .semibold)).lineLimit(1)
                        }
                        .foregroundStyle(active.value == tab.value ? Color(0x357253ff) : Color(0x767c7aff))
                        .frame(maxWidth: .infinity, minHeight: 52)
                    }.accessibilityLabel(tab.title)
                }
            }.frame(maxWidth: 610)
        }.background(Color.white)
    }
    public func tabViewStyle(_ style: TabViewStyle) -> Self { self }
    public func tabViewSidebarHeader(@ViewBuilder content: () -> Scene) -> Self { self }
    public func tabViewSidebarBottomBar(@ViewBuilder content: () -> Scene) -> Self { self }
}

public typealias ToolbarContentBuilder = ViewBuilder
public typealias ToolbarContent = View
public enum ToolbarPlacement { case topBarTrailing, cancellationAction, confirmationAction }
public enum PresentationSizing { case page }
public enum TitleDisplayMode { case inline }
public enum Visibility { case visible }
struct NavigationItems {
    var title: String = ""
    var toolbar: [Item] = []
}
@MainActor public func ToolbarItem(placement: ToolbarPlacement, @ViewBuilder content: () -> Scene) -> Scene {
    var item = content().item
    item.payload = placement
    return Scene(item)
}
@MainActor public func NavigationStack(@ViewBuilder content: () -> Scene) -> Scene {
    let scene = content()
    guard let config = scene.items.first?.payload as? NavigationItems else { return scene }
    let left = config.toolbar.filter { ($0.payload as? ToolbarPlacement) == .cancellationAction }
    let right = config.toolbar.filter { ($0.payload as? ToolbarPlacement) != .cancellationAction }
    return VStack(spacing: 0) {
        ZStack {
            Text(config.title).font(.system(size: 17, weight: .semibold)).lineLimit(1)
            HStack {
                Scene(left)
                Spacer(minLength: 0)
                Scene(right)
            }.foregroundStyle(Color(0x34754fff))
        }.padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 46)
        scene
    }.background(Color.white)
}

public extension View {
    func navigationTitle(_ title: String) -> Scene {
        mapItem { item in var copy = item; copy.payload = NavigationItems(title: title); return copy }
    }
    func navigationBarTitleDisplayMode(_ mode: TitleDisplayMode) -> Self { self }
    func toolbar<T: View>(@ViewBuilder content: () -> T) -> Scene {
        mapItem { item in
            var copy = item
            var config = item.payload as? NavigationItems ?? NavigationItems()
            config.toolbar = content()._scene().items
            copy.payload = config
            return copy
        }
    }
    func presentationSizing(_ value: PresentationSizing) -> Self { self }
    func sheet(isPresented: Binding<Bool>, @ViewBuilder content: () -> Scene) -> Scene {
        let owner = _scene()
        guard isPresented.wrappedValue else { return owner }
        return Window.present(dismiss: { isPresented.wrappedValue = false }, content)
    }
    func sheet<T: Identifiable>(item: Binding<T?>, @ViewBuilder content: (T) -> Scene) -> Scene {
        fullScreenCover(item: item, content: content)
    }
    func fullScreenCover<T: Identifiable>(item: Binding<T?>, @ViewBuilder content: (T) -> Scene) -> Scene {
        // Keep the presenting view's state and scroll identities alive while
        // a cover is visible. Only the modal root is arranged and painted.
        let owner = _scene()
        guard let selected = item.wrappedValue else { return owner }
        return Window.present(dismiss: { item.wrappedValue = nil }) {
            Window.scoped(selected.id) { content(selected) }
        }
    }
    func confirmationDialog(_ title: String, isPresented: Binding<Bool>, titleVisibility: Visibility,
                            @ViewBuilder actions: () -> Scene, @ViewBuilder message: () -> Scene) -> Scene {
        guard isPresented.wrappedValue else { return _scene() }
        let previous = Window.dismiss
        Window.dismiss = { isPresented.wrappedValue = false }
        let first = Window.actions.count
        Window.modal = VStack(spacing: 20) {
            Text(title).bold()
            message()
            actions().foregroundStyle(Color(0xb52620ff))
            Button("Cancel") { isPresented.wrappedValue = false }
        }.padding(32).frame(maxWidth: 490)
        Window.wrapActions(from: first) { action in
            isPresented.wrappedValue = false
            Window.dismiss = previous
            action()
        }
        return Scene([])
    }
    func tag<Value: Hashable>(_ value: Value) -> Scene {
        mapItem { item in var copy = item; copy.payload = AnyHashable(value); return copy }
    }
}
extension Window {
    // Building the sheet may itself present a menu or a confirmation dialog.
    // The innermost presentation owns the visible tree and the back action.
    static func present(dismiss: @escaping () -> Void, _ content: () -> Scene) -> Scene {
        Window.dismiss = { focused = 0; dismiss() }
        modal = nil
        let page = content()
        if modal == nil { modal = page }
        return Scene([])
    }
    static func wrapActions(from first: Int, _ run: @escaping (@escaping () -> Void) -> Void) {
        for index in first..<actions.count {
            let action = actions[index]
            actions[index] = { run(action) }
        }
    }
}
@MainActor public func Menu(@ViewBuilder content: () -> Scene, @ViewBuilder label: () -> Scene,
                             file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
    let open = State(wrappedValue: false, file: file, line: line, column: column)
    if open.wrappedValue {
        let previous = Window.dismiss
        Window.dismiss = { open.wrappedValue = false }
        let first = Window.actions.count
        Window.modal = ScrollView {
            VStack(spacing: 18) {
                content()
                Button("Cancel") { open.wrappedValue = false }.bold()
            }.padding(28).frame(maxWidth: 540)
        }.background(Color.white)
        Window.wrapActions(from: first) { action in
            Window.dismiss = previous
            open.wrappedValue = false
            action()
        }
    }
    return Button(action: { Window.focused = 0; open.wrappedValue = true }, label: label)._scene()
}
@MainActor public func Section(_ title: String, @ViewBuilder content: () -> Scene) -> Scene {
    VStack(spacing: 18) { Text(title).bold(); content() }
}
@MainActor public func Picker<Value: Hashable>(_ title: String, selection: Binding<Value>, @ViewBuilder content: () -> Scene) -> Scene {
    let rows = content().items
    return VStack(spacing: 16) {
        Text(title).bold()
        ForEach(rows, id: \.node) { row in
            if let tag = row.payload as? AnyHashable {
                Button { if let value = tag.base as? Value { selection.wrappedValue = value } } label: {
                    HStack { Scene(row); if tag == AnyHashable(selection.wrappedValue) { Image(systemName: "checkmark") } }
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
            }
        }
    }
}

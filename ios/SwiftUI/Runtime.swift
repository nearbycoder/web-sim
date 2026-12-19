import Oil
@_exported import Foundation
@_spi(ExperimentalCustomExecutors) @_spi(ExperimentalScheduling) import _Concurrency

// The host schedules Swift jobs on the browser event loop. It never polls the game,
// and it has no knowledge of the game rules or of the length of a turn.
@_extern(wasm, module: "host", name: "schedule")
private func schedule(_ id: Int32, _ delay: Double)
final class UIExecutor: SerialExecutor, TaskExecutor, SchedulingExecutor, MainExecutor, ExecutorFactory, @unchecked Sendable {
    static let shared = UIExecutor()
    static var mainExecutor: any MainExecutor { shared }
    static var defaultExecutor: any TaskExecutor { shared }
    private var serial: Int32 = 0
    private var queue: [Int32: UnownedJob] = [:]
    private var ready: [UnownedJob] = []
    private var running = false

    func enqueue(_ job: consuming ExecutorJob) {
        if ready.isEmpty && !running { schedule(0, 0) }
        ready.append(UnownedJob(job))
    }
    func enqueue<C: Clock>(_ job: consuming ExecutorJob, after delay: C.Duration, tolerance: C.Duration?, clock: C) {
        let (s, a) = ((delay as? Duration) ?? .zero).components
        submit(UnownedJob(job), delay: max(0, Double(s) * 1000 + Double(a) / 1e15))
    }
    private func submit(_ job: UnownedJob, delay: Double) {
        serial &+= 1
        queue[serial] = job
        schedule(serial, delay)
    }
    func resume(_ id: Int32) {
        // A continuation can enqueue other immediately runnable jobs. Finish
        // one batch before publishing a frame, then yield to browser input.
        running = true
        if let job = queue.removeValue(forKey: id) { ready.append(job) }
        var index = 0
        while index < min(64, ready.count) {
            let job = ready[index]
            index += 1
            job.runSynchronously(on: asUnownedSerialExecutor())
        }
        ready.removeFirst(index)
        running = false
        if !ready.isEmpty { schedule(0, 0) }
    }
    // One WASI reactor instance is always entered serially from one browser thread.
    func checkIsolated() {}
    func run() throws {}
    func stop() {}
}

@_cdecl("uiInstall")
public func uiInstall() { _Concurrency._createExecutors(factory: UIExecutor.self) }

@_cdecl("uiResume")
public func uiResume(_ id: Int32) { UIExecutor.shared.resume(id) }

// Numeric imports bind directly to another WebAssembly instance. Swift owns
// reference-typed values and closure bodies. Oil owns their identities, lifetime,
// view metrics, layout, hit regions and event policy.
@_extern(wasm, module: "host", name: "string")
func hostString(_ address: UnsafePointer<UInt8>, _ length: Int32) -> Int32
@_extern(wasm, module: "host", name: "notice")
private func notice(_ address: UnsafePointer<UInt8>, _ length: Int32)

func handle(_ value: String) -> Int64 {
    var copy = value
    return copy.withUTF8 { b in
        guard let p = b.baseAddress, !b.isEmpty else { return 0 }
        return Int64(hostString(p, Int32(b.count)))
    }
}

@MainActor public enum Window {
    static var objects: [ObjectIdentifier: Any] = [:]
    public static func provide<T>(_ object: T) { objects[ObjectIdentifier(T.self)] = object }
    static var actions: [() -> Void] = []
    static var painters: [(CGSize) -> Void] = []
    static var layouts: [(CGSize) -> Void] = []
    static var afterLayout: [() -> Void] = []
    static var disappear: [UInt64: () -> Void] = [:]
    static var previous: [UInt64: () -> Void] = [:]
    static var state: [UInt64: Any] = [:]
    static var scope: UInt64 = 0
    static var fitting = false
    static var dismiss: (() -> Void)?
    static var modal: Scene?
    static var changed = false
    static var editing: Binding<String>?
    static var enabled = true
    static var focused: UInt64 {
        get { editingField() }
        set { focusField(newValue) }
    }

    static func slot(_ file: StaticString, _ line: Int, _ column: Int, shared: Bool = false) -> UInt64 {
        let site = UInt64(UInt(bitPattern: file.utf8Start)) << 32 | UInt64(line) << 12 | UInt64(column)
        return stateSlot(site, scope, shared)
    }
    static func scoped<T: Hashable, R>(_ id: T, _ body: () -> R) -> R {
        let old = scope
        scope = scope &* 16777619 ^ UInt64(UInt(bitPattern: id.hashValue))
        defer { scope = old }
        return body()
    }
    // Geometry changes and actions execute later, outside the builder that
    // created them. Preserve its identity for lazily accessed state values.
    static func capture(_ action: @escaping () -> Void) -> () -> Void {
        let owner = scope
        return {
            let old = scope
            scope = owner
            defer { scope = old }
            action()
        }
    }
    static func register(_ action: @escaping () -> Void) -> Int64 {
        actions.append(capture(action))
        return Int64(actions.count)
    }
    public static func announce(_ text: String) {
        var copy = text
        copy.withUTF8 { if let p = $0.baseAddress { notice(p, Int32($0.count)) } }
    }

    public static func render<V: View>(preferred: ColorScheme? = nil, @ViewBuilder content: () -> V) {
        var pass: UInt64 = 0
        repeat {
            beginFrame(preferred?.rawValue ?? 0, pass)
            actions.removeAll(keepingCapacity: true)
            painters.removeAll(keepingCapacity: true)
            layouts.removeAll(keepingCapacity: true)
            afterLayout.removeAll(keepingCapacity: true)
            previous = disappear
            disappear = [:]
            modal = nil
            dismiss = nil
            editing = nil
            changed = false
            let root = content()._scene()
            arrange((modal ?? root).item.node)
            for f in afterLayout { f() }
            if editing == nil { focused = 0 }
            for (key, f) in previous where disappear[key] == nil { f() }
            for key in state.keys where !alive(key) { state[key] = nil }
            pass += 1
        } while retryLayout(changed)
    }
}

@_cdecl("uiAction") @MainActor public func uiAction(_ id: Int32) {
    let index = Int(id) - 1
    if Window.actions.indices.contains(index) { Window.actions[index]() }
}
@_cdecl("uiBack") @MainActor public func uiBack() -> Int32 {
    if Window.focused != 0 {
        Window.focused = 0
        return 1
    }
    guard let dismiss = Window.dismiss else { return 0 }
    dismiss()
    return 1
}
@_cdecl("uiText") @MainActor public func uiText(_ scalar: UInt32) -> Int32 {
    guard let field = Window.editing else { return 0 }
    if scalar == 8 {
        if !field.wrappedValue.isEmpty { field.wrappedValue.removeLast() }
    } else if scalar == 13 { Window.focused = 0 }
    else if let value = Unicode.Scalar(scalar), scalar >= 32 { field.wrappedValue.unicodeScalars.append(value) }
    return 1
}
@_cdecl("uiPaint") @MainActor public func uiPaint(_ id: Int32, _ width: Double, _ height: Double) {
    Window.painters[Int(id) - 1](CGSize(width: width, height: height))
}
@_cdecl("uiLayout") @MainActor public func uiLayout(_ id: Int32, _ width: Double, _ height: Double) {
    Window.layouts[Int(id) - 1](CGSize(width: width, height: height))
}

@MainActor @propertyWrapper public final class State<Value> {
    final class Cell {
        var value: Value
        init(_ value: Value) { self.value = value }
    }
    private let create: () -> Value
    private let file: StaticString
    private let line: Int
    private let column: Int
    private lazy var cell: Cell = {
        let key = Window.slot(file, line, column, shared: Window.fitting)
        if let saved = Window.state[key] as? Cell { return saved }
        let result = Cell(create())
        Window.state[key] = result
        return result
    }()
    public var wrappedValue: Value {
        get { cell.value }
        set { cell.value = newValue; Window.changed = true }
    }
    public var projectedValue: Binding<Value> {
        _ = cell
        return Binding(get: { self.wrappedValue }, set: { self.wrappedValue = $0 })
    }
    public init(wrappedValue: @autoclosure @escaping () -> Value, file: StaticString = #fileID, line: Int = #line, column: Int = #column) {
        create = wrappedValue
        self.file = file
        self.line = line
        self.column = column
    }
    public convenience init(initialValue: @autoclosure @escaping () -> Value, file: StaticString = #fileID, line: Int = #line, column: Int = #column) {
        self.init(wrappedValue: initialValue(), file: file, line: line, column: column)
    }
}

@MainActor @dynamicMemberLookup @propertyWrapper public struct Binding<Value> {
    private let get: () -> Value
    private let set: (Value) -> Void
    public var wrappedValue: Value {
        get { get() }
        nonmutating set { set(newValue) }
    }
    public var projectedValue: Self { self }
    public init(get: @escaping () -> Value, set: @escaping (Value) -> Void) {
        self.get = get
        self.set = set
    }
    public subscript<T>(dynamicMember key: WritableKeyPath<Value, T>) -> Binding<T> {
        Binding<T>(get: { wrappedValue[keyPath: key] }, set: { wrappedValue[keyPath: key] = $0 })
    }
}
@MainActor @dynamicMemberLookup @propertyWrapper public struct Bindable<Value: AnyObject> {
    public var wrappedValue: Value
    public var projectedValue: Self { self }
    public init(wrappedValue: Value) { self.wrappedValue = wrappedValue }
    public subscript<T>(dynamicMember key: ReferenceWritableKeyPath<Value, T>) -> Binding<T> {
        Binding(get: { wrappedValue[keyPath: key] }, set: { wrappedValue[keyPath: key] = $0 })
    }
}
@MainActor @propertyWrapper public struct FocusState<Value> where Value: ExpressibleByBooleanLiteral {
    private let state: State<Value>
    public var wrappedValue: Value {
        get { state.wrappedValue }
        nonmutating set { state.wrappedValue = newValue }
    }
    public var projectedValue: Binding<Value> { state.projectedValue }
    public init(file: StaticString = #fileID, line: Int = #line, column: Int = #column) {
        state = State(wrappedValue: false, file: file, line: line, column: column)
    }
}
@propertyWrapper public struct Namespace {
    public struct ID {}
    public init() {}
    public var wrappedValue: ID { ID() }
}

public enum ColorScheme: UInt64 { case light = 1, dark }
public enum ScenePhase { case active, inactive, background }
public enum UserInterfaceSizeClass { case compact, regular }
@MainActor public struct DismissAction { public func callAsFunction() { Window.dismiss?() } }
public struct OpenURLAction { public func callAsFunction(_ url: URL) {} }
@MainActor public struct EnvironmentValues {
    public var dismiss: DismissAction { .init() }
    public var openURL: OpenURLAction { .init() }
    public var isEnabled: Bool { Window.enabled }
    public var colorScheme: ColorScheme { metric(1) != 0 ? .dark : .light }
    public var horizontalSizeClass: UserInterfaceSizeClass? { metric(2) != 0 ? .regular : .compact }
    public var scenePhase: ScenePhase { metric(3) != 0 ? .background : .active }
    public var contentWidth: CGFloat { points(metric(4)) }
}
@MainActor @propertyWrapper public struct Environment<Value> {
    private let read: () -> Value
    public var wrappedValue: Value { read() }
    public init(_ keyPath: KeyPath<EnvironmentValues, Value>) {
        read = { EnvironmentValues()[keyPath: keyPath] }
    }
    public init(_ type: Value.Type) {
        read = {
            guard let value = Window.objects[ObjectIdentifier(type)] as? Value else {
                preconditionFailure("Missing window environment value for \(type)")
            }
            return value
        }
    }
}

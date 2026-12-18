@_exported import Foundation
@_spi(ExperimentalCustomExecutors) @_spi(ExperimentalScheduling) import _Concurrency

// The host schedules Swift jobs on the browser event loop. It never polls the game,
// and it has no knowledge of the game rules or of the length of a turn.
@_extern(wasm, module: "host", name: "schedule")
private func schedule(_ id: Int32, _ delay: Double)
@_extern(wasm, module: "host", name: "measure")
private func measureText(_ ptr: UnsafePointer<UInt8>, _ count: Int32, _ size: Double, _ weight: Int32) -> Double

final class UIExecutor: SerialExecutor, TaskExecutor, SchedulingExecutor, MainExecutor, ExecutorFactory, @unchecked Sendable {
    static let shared = UIExecutor()
    static var mainExecutor: any MainExecutor { shared }
    static var defaultExecutor: any TaskExecutor { shared }
    private var serial: Int32 = 0
    private var queue: [Int32: UnownedJob] = [:]

    func enqueue(_ job: consuming ExecutorJob) { submit(UnownedJob(job), delay: 0) }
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
        queue.removeValue(forKey: id)?.runSynchronously(on: asUnownedSerialExecutor())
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

@MainActor
public enum Window {
    public static var size: CGSize = .zero
    public static var dismiss: () -> Void = {}
    public static var objects: [ObjectIdentifier: Any] = [:]
    public static func provide<T>(_ object: T) { objects[ObjectIdentifier(T.self)] = object }

    static var measuring = false
    static var changed = false
    static var actions: [() -> Void] = []
    static var appear: [() -> Void] = []
    static var visible: Set<String> = []
    static var previous: Set<String> = []
    static var states: [String: Any] = [:]
    static var stateCounts: [String: Int] = [:]
    static var focus: String = ""

    // Local @State belongs to the same call site and occurrence on each new pass.
    // A window transition clears value storage and appearance subscriptions.
    public static func transition() {
        states.removeAll()
        previous.removeAll()
        visible.removeAll()
    }

    public static func tap(_ index: Int) {
        if actions.indices.contains(index) { actions[index]() }
    }

    public static func layout<V: View>(width: Int, height: Int, @ViewBuilder content: () -> V) -> Layer {
        size = CGSize(width: width, height: height)
        var result = Layer()
        measuring = true
        for _ in 0..<4 {
            stateCounts.removeAll(keepingCapacity: true)
            visible.removeAll(keepingCapacity: true)
            appear.removeAll(keepingCapacity: true)
            actions.removeAll(keepingCapacity: true)
            changed = false
            result = content()._scene().item.place(size, Style())
            if !changed { break }
        }
        measuring = false
        previous = visible
        for action in appear { action() }
        appear.removeAll()
        return result
    }

    static func width(of text: String, font: Font) -> CGFloat {
        var text = text
        return text.withUTF8 { bytes in
            guard let p = bytes.baseAddress, !bytes.isEmpty else { return 0 }
            return CGFloat(measureText(p, Int32(bytes.count), Double(font.size), Int32(font.weight.rawValue)))
        }
    }
}

@MainActor @propertyWrapper
public final class State<Value> {
    final class Cell {
        var value: Value
        init(_ value: Value) { self.value = value }
    }
    let cell: Cell
    public var wrappedValue: Value {
        get { cell.value }
        set { cell.value = newValue }
    }
    public var projectedValue: Binding<Value> {
        Binding(get: { self.wrappedValue }, set: { self.wrappedValue = $0 })
    }
    public init(wrappedValue: Value, file: String = #fileID, line: Int = #line, column: Int = #column) {
        if !Window.measuring {
            cell = Cell(wrappedValue)
            return
        }
        let site = "\(file):\(line):\(column)"
        let index = Window.stateCounts[site, default: 0]
        Window.stateCounts[site] = index + 1
        let key = "\(site):\(index)"
        if let existing = Window.states[key] as? Cell {
            cell = existing
        } else {
            cell = Cell(wrappedValue)
            Window.states[key] = cell
        }
    }
    public init(initialValue: Value) { cell = Cell(initialValue) }
}

@MainActor @propertyWrapper public struct Binding<Value> {
    let get: () -> Value
    let set: (Value) -> Void
    public var wrappedValue: Value {
        get { get() }
        nonmutating set { set(newValue) }
    }
    public init(get: @escaping () -> Value, set: @escaping (Value) -> Void) {
        self.get = get
        self.set = set
    }
}

public enum ScenePhase { case active, inactive, background }
public enum UserInterfaceSizeClass { case compact, regular }
@MainActor public struct DismissAction { public func callAsFunction() { Window.dismiss() } }
public struct OpenURLAction { public func callAsFunction(_ url: URL) {} }
@MainActor public struct EnvironmentValues {
    public var dismiss: DismissAction { .init() }
    public var openURL: OpenURLAction { .init() }
    public var isEnabled: Bool { true }
    public var horizontalSizeClass: UserInterfaceSizeClass? { Window.size.width < 600 ? .compact : .regular }
    public var scenePhase: ScenePhase { .active }
    public var contentWidth: CGFloat { Window.size.width - (horizontalSizeClass == .compact ? 32 : 64) }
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

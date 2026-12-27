// SwiftUI previews have a private WASI /data tree backed by Web Sim's existing
// guest storage. Keys stay inside a single record, never in filesystem paths.
import Foundation

@MainActor private enum Preferences {
    static let file = URL(fileURLWithPath: "/data/studio-preferences.json")
    static var values: [String: Data] = {
        guard let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: Data].self, from: data)) ?? [:]
    }()

    static func set(_ value: Data, for key: String) {
        if values[key] == value { return }
        values[key] = value
        Window.changed = true
        do {
            try JSONEncoder().encode(values).write(to: file)
        } catch {
            Window.announce("Could not save preferences for the next preview.")
        }
    }
}

// Restrict typed keys to values also accepted by SwiftUI's property wrapper.
public protocol AppStorageValue: Codable {}
extension String: AppStorageValue {}
extension Int: AppStorageValue {}
extension Bool: AppStorageValue {}
extension Double: AppStorageValue {}
extension Data: AppStorageValue {}
extension URL: AppStorageValue {}

@MainActor @propertyWrapper public struct AppStorage<Value: AppStorageValue> {
    private let key: String
    private let fallback: Value

    public init(wrappedValue: Value, _ key: String) {
        self.key = key
        self.fallback = wrappedValue
    }

    public var wrappedValue: Value {
        get {
            guard let data = Preferences.values[key] else { return fallback }
            return (try? JSONDecoder().decode(Value.self, from: data)) ?? fallback
        }
        nonmutating set {
            guard let data = try? JSONEncoder().encode(newValue) else { return }
            Preferences.set(data, for: key)
        }
    }

    public var projectedValue: Binding<Value> {
        Binding(get: { wrappedValue }, set: { wrappedValue = $0 })
    }
}

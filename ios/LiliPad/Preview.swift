// A local preview entry point. The two checkouts supply the views and all game
// rules. Start with an anonymous profile so an offline run needs no setup.
import SwiftUI

#if MATH
typealias Settings = MathSettings
extension EnvironmentValues {
    var playerName: String { profiles.activeProfile?.displayName ?? "Player" }
    var gradeLevel: GradeLevel { profiles.activeProfile?.gradeLevel ?? .second }
}
#else
typealias Settings = ReadingSettings
extension EnvironmentValues {
    var readerName: String { profiles.activeProfile?.displayName ?? "Reader" }
    var readingLevel: ReadingLevel { profiles.activeProfile?.readingLevel ?? .second }
}
#endif

@MainActor private let profiles: ProfileStore = {
    let profiles = ProfileStore(root: URL(fileURLWithPath: "/data", isDirectory: true))
    if profiles.profiles.isEmpty {
        #if MATH
        let name = "Player"
        #else
        let name = "Reader"
        #endif
        let child = profiles.add(name: name, avatar: .emoji("🐸"), age: 6)
        profiles.select(child?.id)
    }
    return profiles
}()

@_cdecl("uiRender") @MainActor
public func render() {
    Window.provide(profiles)
    if let store = profiles.activeStore {
        Window.provide(store)
        // Both are existing app settings. Never request speech or microphone access.
        #if MATH
        if store.settings.speakAnswers { store.settings.speakAnswers = false }
        #else
        if !store.settings.assisted { store.settings.assisted = true }
        #endif
    }
    Window.render(preferred: .light) {
        if let profile = profiles.activeProfile { RootView().id(profile.id) }
        else if profiles.profiles.isEmpty { WelcomeView() }
        else { ProfilePickerView() }
    }
}

// The simulator has no Apple Speech service. This boundary deliberately fails
// closed if the user turns listening on. Native hints still show their text.
@MainActor final class SpeechListener {
    enum Mode { case word, sentence }
    enum ListenerError: LocalizedError {
        case microphoneDenied, speechDenied, unavailable
        var errorDescription: String? { "Speech recognition is unavailable in this preview." }
    }
    var onUtterance: ((String) -> Void)?
    var onPartial: ((String) -> Void)?
    var onSpeechStarted: (() -> Void)?
    var onFailure: ((Error) -> Void)?
    var endpointDelay: ((String) -> TimeInterval)?
    var isOpen: Bool { false }
    func open(recognition: Settings.Recognition) async throws { throw ListenerError.unavailable }
    @discardableResult func listen(_ mode: Mode) -> Bool { false }
    func hold() {}
    func close() {}
}

@MainActor final class HintVoice {
    static func describe(_ preference: Settings.Voice) -> String { "Offline preview" }
    func speak(_ text: String, rate: Float = 0.95, preference: Settings.Voice) async {
        Window.announce(text)
    }
    func stop() {}
}

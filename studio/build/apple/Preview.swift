// The browser calls this export whenever the SwiftUI hierarchy needs a pass.
// ContentView itself is shared with the native application.
import SwiftUI

@MainActor @_cdecl("uiRender")
public func studioRender() {
    Window.render { ContentView() }
}

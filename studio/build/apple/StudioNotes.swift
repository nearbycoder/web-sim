// Studio's vertical TextField shares the normal editing bridge. Only the
// focused vertical field accepts line breaks. All other keys retain their
// usual SwiftUI preview behavior, including Escape and grapheme deletion.
import Foundation

@MainActor private var verticalField: UInt64?
@MainActor private var carriageReturn = false

@MainActor @_cdecl("uiText")
public func studioText(_ scalar: UInt32) -> Int32 {
    guard let field = Window.editing, Window.focused == verticalField,
          scalar == 10 || scalar == 13 else {
        carriageReturn = false
        return uiText(scalar)
    }
    if scalar != 10 || !carriageReturn { field.wrappedValue.append("\n") }
    carriageReturn = scalar == 13
    return 1
}

@MainActor public func TextField(_ title: String, text: Binding<String>, axis: Axis,
                                 file: StaticString = #fileID, line: Int = #line, column: Int = #column) -> Scene {
    if axis == .horizontal { return TextField(title, text: text, file: file, line: line) }
    let id = Window.slot(file, line, column)
    return Button { Window.focused = id } label: {
        ScrollView {
            Text(text.wrappedValue.isEmpty ? title : text.wrappedValue)
                .foregroundStyle(text.wrappedValue.isEmpty ? Color(0x85858bff) : Color(0x242429ff))
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity, alignment: .topLeading)
        .overlay(alignment: .bottom) { if Window.focused == id { Color(0x3785faff).frame(height: 2) } }
    }
    .accessibilityLabel(title)
    .observe { _ in
        if Window.focused == id {
            verticalField = id
            // A single paste may contain CRLF. Two successive Return key
            // presses each render a frame and should create two lines.
            carriageReturn = false
            Window.editing = text
        } else if verticalField == id {
            verticalField = nil
        }
    }
}

import Foundation
import SwiftUI

private let paper = Color(red: 250/255, green: 249/255, blue: 246/255)
private let ink = Color(red: 34/255, green: 35/255, blue: 39/255)
private let indigo = Color(red: 79/255, green: 70/255, blue: 229/255)
private let lavender = Color(red: 238/255, green: 236/255, blue: 254/255)
private let muted = Color(red: 0.36, green: 0.35, blue: 0.43)
private let danger = Color(red: 0.72, green: 0.15, blue: 0.21)

private struct Note: Codable, Identifiable {
    var id = UUID()
    var title = ""
    var text = ""

    var name: String { title.isEmpty ? "Untitled" : title }
    var isEmpty: Bool { (title + text).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

private struct Editor {
    var open = false
    var isNew = true
    var note = Note()
    var confirming = false
    var error = ""
}

struct ContentView: View {
    @AppStorage("pocket.notes.v1") private var saved = Data()
    @State private var editor = Editor()
    @State private var search = ""

    private var notes: [Note] {
        (try? JSONDecoder().decode([Note].self, from: saved)) ?? []
    }

    var body: some View {
        Group {
            if editor.confirming {
                confirmation
            } else if editor.open {
                form
            } else {
                list(notes)
            }
        }
        .frame(maxWidth: 620, maxHeight: .infinity, alignment: .top)
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(paper.ignoresSafeArea())
        .foregroundStyle(ink)
    }

    private func list(_ entries: [Note]) -> some View {
        let full = entries.count >= 50
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let visible = entries.filter {
            query.isEmpty || $0.title.lowercased().contains(query) || $0.text.lowercased().contains(query)
        }
        return VStack(spacing: 16) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Pocket Notes").font(.system(size: 30, weight: .bold, design: .rounded))
                        .lineLimit(1).minimumScaleFactor(0.72)
                    Text(entries.count == 1 ? "1 note" : "\(entries.count) notes")
                        .font(.subheadline).foregroundStyle(muted)
                }
                Spacer(minLength: 0)
                action("New note", color: full ? muted : indigo) { editor = Editor(open: true) }
                    .disabled(full)
            }
            if entries.isEmpty {
                empty
            } else {
                if full { Text("Delete a note to make room.").font(.footnote).foregroundStyle(muted) }
                if entries.count >= 4 {
                    TextField("Search notes", text: $search)
                        .padding(.horizontal, 14).frame(minHeight: 46)
                        .background(RoundedRectangle(cornerRadius: 14).fill(.white))
                }
                if visible.isEmpty { Text("No matching notes").foregroundStyle(muted) }
                ScrollView {
                    VStack(spacing: 12) {
                        ForEach(visible) { note in
                            Button {
                                editor = Editor(open: true, isNew: false, note: note)
                            } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(note.name).font(.headline).foregroundStyle(ink).lineLimit(1)
                                    if !note.text.isEmpty {
                                        Text(note.text).font(.subheadline).foregroundStyle(muted).lineLimit(2)
                                    }
                                }
                                .multilineTextAlignment(.leading)
                                .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                                .padding(16)
                                .background(RoundedRectangle(cornerRadius: 18).fill(lavender))
                            }.buttonStyle(.plain).accessibilityLabel(note.name)
                        }
                    }
                }
            }
        }
    }

    private var empty: some View {
        VStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 10).fill(indigo.opacity(0.18))
                    .frame(width: 50, height: 58).rotationEffect(.degrees(-12))
                VStack(alignment: .leading, spacing: 6) {
                    Capsule().fill(indigo).frame(width: 23, height: 4)
                    Capsule().fill(indigo.opacity(0.4)).frame(width: 30, height: 3)
                    Capsule().fill(indigo.opacity(0.4)).frame(width: 18, height: 3)
                }
                .frame(width: 50, height: 58)
                .background(RoundedRectangle(cornerRadius: 10).fill(.white))
                .rotationEffect(.degrees(7))
            }.padding(.bottom, 6).accessibilityHidden(true)
            Text("No notes yet").font(.title3).bold()
            Text("Create your first note.").font(.subheadline).foregroundStyle(muted)
        }
        .padding(.vertical, 24)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 20).fill(lavender))
    }

    private var form: some View {
        let titleCount = editor.note.title.count
        let bodyCount = editor.note.text.count
        let valid = !editor.note.isEmpty && titleCount <= 80 && bodyCount <= 1000
        return VStack(spacing: 12) {
            HStack(spacing: 6) {
                Button { editor = Editor() } label: {
                    Text("Cancel").foregroundStyle(indigo).frame(minWidth: 62, minHeight: 46)
                }.buttonStyle(.plain)
                Spacer(minLength: 0)
                Text(editor.isNew ? "New note" : "Edit note").font(.headline)
                Spacer(minLength: 0)
                action("Save", color: valid ? indigo : muted) { save() }.disabled(!valid)
            }
            TextField("Title", text: $editor.note.title)
                .font(.title3).bold().padding(.horizontal, 14).frame(minHeight: 54)
                .background(RoundedRectangle(cornerRadius: 14).fill(.white))
            TextField("Note", text: $editor.note.text, axis: .vertical)
                .font(.body)
                .frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity, alignment: .topLeading)
                .padding(14)
                .background(RoundedRectangle(cornerRadius: 14).fill(.white))
            if !editor.error.isEmpty { Text(editor.error).foregroundStyle(danger) }
            if titleCount > 80 || bodyCount > 1000 {
                Text(titleCount > 80 ? "Use up to 80 characters for the title." : "Use up to 1,000 characters for the note.")
                    .font(.footnote).foregroundStyle(danger)
            }
            HStack {
                if !editor.isNew {
                    Button(role: .destructive) { editor.confirming = true } label: {
                        Text("Delete").foregroundStyle(danger).frame(minWidth: 62, minHeight: 46)
                    }.buttonStyle(.plain)
                }
                Spacer(minLength: 0)
                Text("\(bodyCount) / 1000").font(.footnote).foregroundStyle(muted)
            }
        }
    }

    private var confirmation: some View {
        VStack(spacing: 14) {
            Text("Delete this note?").font(.title2).bold()
            Text(editor.note.name).foregroundStyle(muted).lineLimit(2)
            HStack(spacing: 12) {
                action("Keep", color: indigo) { editor.confirming = false }
                action("Delete note", color: danger) { persist(notes.filter { $0.id != editor.note.id }) }
            }
        }
        .padding(.vertical, 26)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 20).fill(lavender))
    }

    private func action(_ title: String, color: Color, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Text(title).font(.headline).foregroundStyle(.white)
                .padding(.horizontal, 16).frame(minHeight: 46)
                .background(RoundedRectangle(cornerRadius: 14).fill(color))
        }.buttonStyle(.plain)
    }

    private func save() {
        var note = editor.note
        guard !note.isEmpty, note.title.count <= 80, note.text.count <= 1000 else { return }
        note.title = note.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let rest = notes.filter { $0.id != note.id }
        guard rest.count < 50 else { return }
        persist([note] + rest)
    }

    private func persist(_ entries: [Note]) {
        do {
            saved = try JSONEncoder().encode(entries)
            editor = Editor()
            search = ""
        } catch {
            editor.confirming = false
            editor.error = "Could not save changes. Try again."
        }
    }
}

import AppKit
import Foundation
import UniformTypeIdentifiers
import KhaytCore

/// ── SEVERAL CUSTOMERS AT ONCE (Figma page 33, frame C) ───────────────────
///
/// The customers table's bulk bar: Add tag, Export CSV, Delete (Statements
/// follow once the shared statement rule with a range lands — item 17 part
/// 2). No bulk messaging: a message to many customers is marketing, which has
/// its own rules.
extension Shop {

    /// The written customer records behind the chosen rows. A row with no
    /// record (a name typed on jobs only) has nothing to tag or export.
    func recordIds(of ids: [Customer.ID]) -> [String] {
        let wanted = Set(ids)
        return customers.filter { wanted.contains($0.id) }.compactMap { $0.record?.id }
    }

    /// Add `tag` to each chosen customer, spelled as the shop already spells
    /// it (`lib/tags.js normalise`, KhaytCore.Tags). One write, one Undo.
    func addCustomerTag(_ ids: [Customer.ID], tag: String) async {
        moveProblem = nil
        moveNotices = []
        let typed = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty, permitted("clients", "edit") else { return }
        guard let build = source.build else { moveProblem = words.callIt("mac.move_sample"); return }
        let targets = Set(recordIds(of: ids))
        guard !targets.isEmpty else { moveProblem = words.callIt("mac.bulk_no_records"); return }
        let pending = pendingMoveUndo(named: words.callIt("mac.bulk_tag_action"))
        defer { pending.drop() }
        var undo: [ChangedRecord] = []
        var tagged = 0
        do {
            try await StoreWriter.updateAsync(build) { root in
                undo = []
                let before = Self.rows(root, "clients")
                // Every tag the shop already uses on customers: the spelling to keep.
                var known: [JSONValue] = []
                for case .object(let c) in before { if case .array(let t)? = c["tags"] { known += t } }
                var edited: [JSONValue] = []
                for row in before {
                    guard case .object(var c) = row, let id = Self.plainString(c["id"]), targets.contains(id) else { continue }
                    var raw: [JSONValue] = []
                    if case .array(let t)? = c["tags"] { raw = t }
                    let next = Tags.normalise(.array(raw + [.string(typed)]), known: known)
                    if next.count == raw.count { continue }   // already tagged
                    c["tags"] = .array(next.map(JSONValue.string))
                    edited.append(.object(c))
                }
                tagged = edited.count
                Self.write(&root, "clients", changed: edited, before: before, into: &undo)
            }
        } catch {
            moveProblem = said(error)
            return
        }
        pending.keepUnlessEmpty(undo)
        await load(source)
        moveNotices = [words.callIt("mac.bulk_tagged", ["n": .number(Double(tagged)), "tag": .string(typed)])]
    }

    /// The chosen customers as a CSV — the shared bundle's customers sheet
    /// (`lib/csv-bundle.js`, its formula-injection guard included), for just
    /// these. Saved where the shop picks.
    func exportCustomersCsv(_ ids: [Customer.ID]) async {
        // lock: system — writes a copy of the chosen customers to a file the person picks in a save panel; the book is untouched
        moveProblem = nil
        moveNotices = []
        // Reading customers, not changing them: `clients` view (an operator
        // holds it read-only — lib/rbac.js), as seeing the list does.
        guard permitted("clients", "view"), let engine else { return }
        let targets = Set(recordIds(of: ids))
        guard !targets.isEmpty else { moveProblem = words.callIt("mac.bulk_no_records"); return }
        let chosen = clientRows.filter { Self.recordId($0).map(targets.contains) ?? false }
        guard let files = try? await engine.csvBundle(["clients": .array(chosen), "settings": .object(settingsDict)]),
              let sheet = files.first(where: { $0.name.lowercased().contains("client") || $0.name.lowercased().contains("customer") })
        else { moveProblem = words.callIt("mac.no_document"); return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = sheet.name.hasSuffix(".csv") ? sheet.name : sheet.name + ".csv"
        panel.allowedContentTypes = [.commaSeparatedText]
        guard panel.runModal() == .OK, let target = panel.url else { return }
        do {
            try Data(sheet.content.utf8).write(to: target, options: .atomic)
            moveNotices = [words.callIt("mac.bulk_exported", ["n": .number(Double(chosen.count))])]
        } catch {
            moveProblem = said(error)
        }
    }
}

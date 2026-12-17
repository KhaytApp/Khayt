import SwiftUI
import AppKit
import KhaytCore

/// The import's review, before anything is written (Figma p36 frame A).
///
/// Unsure groups first, each defaulting to Keep separate; every group the
/// plan would combine can be turned back, and renamed; a collection can be
/// kept as a group or not; documents the import leaves behind are listed
/// with Show in Finder. The counts in the lead and on the button follow the
/// choices live. Cancel (or Esc) adds nothing.
struct ImportReviewSheet: View {
    @Bindable var shop: Shop
    @State var review: ImportReview

    /// The plan's lists, worked out ONCE (#3016 review: recomputed on every
    /// render and keystroke, a big Downloads hung the sheet). The plan never
    /// changes while the sheet is up; only the choices and names do.
    private let layout: Layout

    struct Layout {
        let unsure: [ImportPlanner.Group]
        let sure: [ImportPlanner.Group]
        let left: [String]
        let collections: [String]
        /// Collection path → how many prints it holds.
        let members: [String: Int]

        init(_ review: ImportReview) {
            let groups = review.plan.groups.filter { $0.kind != "single" }
            unsure = groups.filter { $0.confidence == "unsure" }
            sure = groups.filter { $0.confidence != "unsure" }
            left = (review.plan.leftInFolder + review.plan.groups.flatMap(\.leftInFolder)).sorted()
            collections = review.collections
            var n: [String: Int] = [:]
            for g in review.plan.groups { if let p = g.groupPath { n[p, default: 0] += 1 } }
            members = n
        }
    }

    init(shop: Shop, review: ImportReview) {
        self.shop = shop
        self._review = State(initialValue: review)
        self.layout = Layout(review)
    }

    private var words: Words { shop.words }
    private func say(_ key: String, _ args: [String: JSONValue] = [:]) -> String { words.callIt(key, args) }

    private var unsure: [ImportPlanner.Group] { layout.unsure }
    private var sure: [ImportPlanner.Group] { layout.sure }
    private var left: [String] { layout.left }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(say("mac.ir_title")).font(TypeScale.title(weight: .semibold))
            Text(say("mac.ir_lead", ["models": .number(Double(review.modelCount)),
                                     "files": .number(Double(review.fileCount)),
                                     "folder": .string(review.folder)])
                 + " " + (unsure.isEmpty ? say("mac.ir_lead_sure")
                          : say("mac.ir_lead_unsure", ["n": .number(Double(unsure.count))])))
                .fixedSize(horizontal: false, vertical: true)
            Text(say("mac.ir_live")).font(TypeScale.caption()).foregroundStyle(.secondary)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if !unsure.isEmpty {
                        header(say("mac.ir_unsure_h", ["n": .number(Double(unsure.count))]), tint: Khayt.attention)
                        ForEach(unsure, id: \.key) { card($0, unsure: true) }
                    }
                    if !sure.isEmpty || !layout.collections.isEmpty {
                        header(say("mac.ir_combined_h", ["n": .number(Double(sure.count + layout.collections.count))]), tint: .primary)
                        ForEach(sure, id: \.key) { card($0, unsure: false) }
                        ForEach(layout.collections, id: \.self) { collectionCard($0) }
                    }
                    if !left.isEmpty {
                        header(say("mac.ir_left_h", ["n": .number(Double(left.count))]), tint: .primary)
                        ForEach(left, id: \.self) { rel in
                            HStack {
                                Text(verbatim: rel).font(TypeScale.caption().monospaced()).foregroundStyle(.secondary)
                                    .lineLimit(1).truncationMode(.middle)
                                Spacer()
                                Button(say("mac.ir_show_finder")) {
                                    NSWorkspace.shared.activateFileViewerSelecting([review.base.appending(path: rel)])
                                }
                                .buttonStyle(.link)
                            }
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            .frame(maxHeight: 520)
            Text(say("mac.ir_remember")).font(TypeScale.caption()).foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button(say("common.cancel")) { shop.answerImportReview(nil) }
                    .keyboardShortcut(.cancelAction)
                Button(say("mac.ir_import", ["n": .number(Double(review.modelCount))])) { shop.answerImportReview(review) }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding(20)
        .frame(width: 580)
    }

    private func header(_ text: String, tint: Color) -> some View {
        Text(text).font(TypeScale.caption(weight: .semibold)).foregroundStyle(tint)
    }

    private func meta(_ g: ImportPlanner.Group) -> String {
        var bits: [String] = []
        if g.kind == "variants" {
            bits.append(say("mac.ir_meta_versions", ["n": .number(Double(g.files.count))]))
        } else {
            bits.append(say("mac.ir_meta_parts", ["n": .number(Double(g.files.count))]))
        }
        if !g.pictures.isEmpty { bits.append(words.counting(g.pictures.count, "mac.ir_pictures")) }
        return bits.joined(separator: " · ")
    }

    private func nameBinding(_ g: ImportPlanner.Group) -> Binding<String> {
        Binding(get: { review.names[g.key] ?? g.name }, set: { review.names[g.key] = $0 })
    }

    private func choiceBinding(_ key: String, default value: String) -> Binding<String> {
        Binding(get: { review.choices[key] ?? value }, set: { review.choices[key] = $0 })
    }

    private func picker(_ binding: Binding<String>, together: String = "combine") -> some View {
        Picker("", selection: binding) {
            Text(say(together == "versions" ? "mac.ir_versions_keep" : "mac.ir_combine")).tag(together)
            Text(say("mac.ir_separate")).tag("separate")
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .fixedSize()
    }

    private func card(_ g: ImportPlanner.Group, unsure: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                TextField("", text: nameBinding(g)).textFieldStyle(.roundedBorder).frame(maxWidth: 260)
                Text(meta(g)).font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            Text(say("mac.ir_why_" + g.why.replacingOccurrences(of: "-", with: "_")))
                .font(TypeScale.caption()).foregroundStyle(unsure ? Khayt.attention : .secondary)
            Text(verbatim: g.files.prefix(3).map { ($0 as NSString).lastPathComponent }.joined(separator: " · ")
                 + (g.files.count > 3 ? " …" : ""))
                .font(TypeScale.caption().monospaced()).foregroundStyle(.secondary).lineLimit(1)
            if g.kind == "variants" {
                // Frame F (300:221): kept as versions of one model, or each
                // a model of its own (follow-up 8).
                picker(choiceBinding(g.key, default: review.versionChoice(g)), together: "versions")
            } else {
                picker(choiceBinding(g.key, default: review.choice(g)))
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background((unsure ? Khayt.attention.opacity(0.08) : Color.secondary.opacity(0.08)),
                    in: RoundedRectangle(cornerRadius: 10))
    }

    private func collectionCard(_ path: String) -> some View {
        let members = layout.members[path] ?? 0
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(verbatim: path).font(TypeScale.body(weight: .medium))
                Text(say("mac.ir_meta_collection", ["n": .number(Double(members))])).font(TypeScale.caption()).foregroundStyle(.secondary)
            }
            Text(say("mac.ir_collection_why")).font(TypeScale.caption()).foregroundStyle(.secondary)
            picker(choiceBinding(ImportReview.collectionKey(path), default: "combine"))
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }
}

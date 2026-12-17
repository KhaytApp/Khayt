import SwiftUI
import KhaytCore

/// Writing the messages a shop sends its customers.
///
/// ── WHY THIS EXISTS ───────────────────────────────────────────────────────
///
/// `MessageSheet` has always read `waTemplates` and this Mac could not write
/// one. A shop whose book carries none opened the sheet to an empty picker and
/// an empty box, with nothing on screen to say why or what to do — and the only
/// way to make a template was to open the other app. The templates ARE how a
/// shop talks to its customers, so that is a gap to close.
///
/// The placeholders are named on screen rather than documented elsewhere,
/// because a template that says `{{clientname}}` looks right while it is being
/// typed and sends the literal text to a customer.
struct TemplateSheet: View {
    @Bindable var shop: Shop
    /// The one being edited. A template with an empty id is a new one.
    let template: MessageTemplate

    @State private var name = ""
    /// Not `body` — that is the view.
    @State private var message = ""
    @State private var loaded = false
    @State private var deleting: MessageTemplate?
    /// The WhatsApp milestone this template speaks for, or empty.
    @State private var milestone = ""
    @State private var lang = ""
    @State private var milestones: [String] = []
    /// The default words last put in the box, so they can be swapped for
    /// another milestone's without asking — they are not the shop's edit.
    @State private var defaults = ""
    /// A save or delete is on its way to the book. The write no longer holds
    /// the window, so Save stays clickable while it runs — and a second click
    /// on a NEW template wrote a second template under another id.
    @State private var saving = false

    private var isNew: Bool { template.id.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(shop.words.callIt(isNew ? "wa.new_tpl" : "wa.edit_tpl")).font(TypeScale.title())

            VStack(alignment: .leading, spacing: 4) {
                Text(shop.words.callIt("wa.tpl_name")).font(TypeScale.body())
                TextField(shop.words.callIt("wa.tpl_name_ph"), text: $name)
                    .textFieldStyle(.roundedBorder)
            }

            // ── WHEN IT IS SENT ───────────────────────────────────────────
            //
            // A template for a milestone replaces Khayt's default words for
            // that WhatsApp update — for customers in its language, or for all
            // of them when it has none. Choosing one with an empty box starts
            // from the default words, so a shop edits rather than writes.
            HStack(spacing: 12) {
                Picker(shop.words.callIt("mac.wa_milestone"), selection: $milestone) {
                    Text(shop.words.callIt("mac.wa_milestone_none")).tag("")
                    ForEach(milestones, id: \.self) { m in
                        Text(shop.whatsAppMilestoneName(m)).tag(m)
                    }
                }
                .fixedSize()
                if !milestone.isEmpty {
                    Picker(shop.words.callIt("mac.wa_language"), selection: $lang) {
                        Text(shop.words.callIt("mac.wa_any_language")).tag("")
                        Text(shop.words.callIt("mac.wa_lang_ar")).tag("ar")
                        Text(shop.words.callIt("mac.wa_lang_en")).tag("en")
                    }
                    .fixedSize()
                }
            }
            .onChange(of: milestone) { _, _ in startFromDefault() }
            .onChange(of: lang) { _, _ in startFromDefault() }

            VStack(alignment: .leading, spacing: 4) {
                Text(shop.words.callIt("wa.tpl_body")).font(TypeScale.body())
                TextEditor(text: $message)
                    .font(TypeScale.body())
                    // A sheet cannot be moved, so a tall one hides its own
                    // buttons. Floor and ceiling both.
                    .frame(minHeight: 110, maxHeight: 220)
                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(.separator))
            }

            VStack(alignment: .leading, spacing: 2) {
                Text(shop.words.callIt("wa.tpl_hint")).font(TypeScale.caption())
                    .foregroundStyle(.secondary)
                // From the rule, not a list typed here: a placeholder this app
                // offers that `WaTemplate.fill` does not replace would reach a
                // customer as its own text.
                Text(WaTemplate.placeholders.map { "{{\($0)}}" }.joined(separator: " · "))
                    .font(TypeScale.figure(.caption, weight: .regular))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }

            if let problem = shop.writeProblem {
                Label(problem, systemImage: "exclamationmark.triangle")
                    .font(TypeScale.caption()).foregroundStyle(.secondary)
            }

            HStack {
                if !isNew {
                    Button(shop.words.callIt("common.delete") + "\u{2026}", role: .destructive) {
                        deleting = template
                    }
                }
                Spacer()
                Button(shop.words.callIt("common.cancel")) { shop.editingTemplate = nil }
                    .keyboardShortcut(.cancelAction)
                Button(shop.words.callIt("common.save")) {
                    guard !saving else { return }
                    saving = true
                    Task {
                        await shop.saveTemplate(id: isNew ? nil : template.id, name: name, body: message,
                                                milestone: milestone, lang: milestone.isEmpty ? "" : lang,
                                                opened: isNew ? nil : template)
                        saving = false
                        if shop.writeProblem == nil { shop.editingTemplate = nil }
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty
                          || message.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .padding(18)
        .frame(width: 520)
        // A template has no undo, and its Delete sat beside Save.
        .askFirst($deleting,
                  title: { shop.words.callIt("mac.delete_product_q", ["name": .string($0.name)]) },
                  message: { _ in shop.words.callIt("mac.no_undo") },
                  confirm: shop.words.callIt("common.delete"),
                  cancel: shop.words.callIt("common.cancel")) { chosen in
            guard !saving else { return }
            saving = true
            Task {
                await shop.deleteTemplate(chosen.id)
                saving = false
                if shop.writeProblem == nil { shop.editingTemplate = nil }
            }
        }
        .task {
            guard !loaded else { return }
            loaded = true
            name = template.name
            message = template.body
            milestone = template.milestone
            lang = template.lang
            milestones = (try? await shop.engine?.whatsAppMilestones()) ?? []
        }
    }

    /// Put the default words in the box — only when the shop has not written
    /// anything of its own there, so changing the milestone never throws an
    /// edit away.
    private func startFromDefault() {
        guard loaded, message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || message == defaults else { return }
        guard !milestone.isEmpty else { return }
        // The defaults are written in English and Arabic only
        // (`lib/whatsapp-message.js`); any other language starts from English.
        let wanted = lang.isEmpty ? (shop.words.language == "ar" ? "ar" : "en") : lang
        Task {
            let words = (try? await shop.engine?.whatsAppDefaultBody(milestone: milestone, lang: wanted)) ?? ""
            message = words
            defaults = words
        }
    }
}

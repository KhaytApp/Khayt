import AppKit
import SwiftUI
import KhaytCore

/// ── SLICE & PRINT: THE CHOICE SHEET ───────────────────────────────────────
///
/// `KHAYT_SNAPSHOT_SLICECHOICE=1`: the sheet as Figma 143:151 draws it, M1
/// (every filament on a head that holds it), M2 (blocked: a colour no head
/// holds) and M3 (a substitute chosen), from the frames' own data — the Big U1
/// on Nov 29. ALL IN MEMORY: nothing is sliced, sent or saved.
extension Snapshot {

    static func captureSliceChoice(_ shop: Shop, into dir: URL, dark: Bool) async {
        let tag = (dark ? "-dark" : "") + (shop.words.language == "en" ? "" : "-" + shop.words.language)
        await shop.load(.sample)
        await settle()
        guard let engine = shop.engine else { return }
        let heads: [JSONValue] = [
            .object(["slot": .number(0), "hex": .string("#FFFFFF"), "material": .string("PLA")]),
            .object(["slot": .number(1), "hex": .string("#000000"), "material": .string("PLA")]),
            .object(["slot": .number(2), "hex": .string("#6B4226"), "material": .string("PLA")]),
        ]
        func plan(_ filaments: [(Int, String)], _ assign: [(Int, Int)], _ problems: [(Int, String, Int?)],
                  from: String) -> SlicerRun.SlicePlan? {
            let json: JSONValue = .object([
                "filaments": .array(filaments.map { .object(["index": .number(Double($0.0)), "type": .string("PLA"),
                                                             "colour": .string($0.1), "preset": .string("")]) }),
                "heads": .array(heads),
                "assign": .array(assign.map { .object(["index": .number(Double($0.0)), "head": .number(Double($0.1))]) }),
                "problems": .array(problems.map { p in
                    var o: [String: JSONValue] = ["index": .number(Double(p.0)), "code": .string(p.1)]
                    if let h = p.2 { o["head"] = .number(Double(h)) }
                    return .object(o)
                }),
                "ok": .bool(problems.isEmpty),
            ])
            guard let data = try? JSONEncoder().encode(json),
                  let proposal = try? JSONDecoder().decode(KhaytEngine.HeadProposal.self, from: data) else { return nil }
            return SlicerRun.SlicePlan(proposal: proposal, machine: "Snapmaker U1 (0.4 nozzle)",
                                       process: "0.20mm Standard @Snapmaker U1", printerFrom: from)
        }
        var names: [String: String] = [:]
        for hex in ["#FFFFFF", "#000000", "#6B4226", "#1E5FD6"] {
            if let name = try? await engine.colourName(hex: hex, lang: shop.words.language) { names[hex] = name }
        }
        let model = URL(fileURLWithPath: "/tmp/bracket-kit.3mf")
        // The blocked sentence, as `askSliceChoice` words it, from the shared rule.
        var templates: [String: String] = [:]
        for key in KhaytEngine.headCheckKeys { templates[key] = shop.words.callIt(key) }
        let loaded = heads.compactMap { h -> KhaytEngine.LoadedHead? in
            guard case .object(let o) = h, case .number(let slot)? = o["slot"] else { return nil }
            return .init(slot: Int(slot), hex: Shop.plainString(o["hex"]), material: Shop.plainString(o["material"]))
        }
        let blue = KhaytEngine.ProjectFilament(index: 0, type: "PLA", colour: "#1E5FD6", preset: "")
        let brown = KhaytEngine.ProjectFilament(index: 1, type: "PLA", colour: "#6B4226", preset: "")
        let verdict = (try? await engine.headCheck(filaments: [blue, brown], loaded: loaded, painted: false,
                                                   templates: templates, lang: shop.words.language,
                                                   printer: "Workshop U1"))?.said ?? ""

        let shots: [(String, SlicerRun.SlicePlan?, [Int: Int], String)] = [
            ("scs-m1-choices", plan([(0, "#000000"), (1, "#6B4226")], [(0, 1), (1, 2)], [], from: "job"), [:], ""),
            ("scs-m2-blocked", plan([(0, "#1E5FD6"), (1, "#6B4226")], [(1, 2)], [(0, "colour_far", 1)], from: "project"),
             [:], verdict),
            ("scs-m3-substitute", plan([(0, "#1E5FD6"), (1, "#6B4226")], [(1, 2)], [(0, "colour_far", 1)], from: "project"),
             [0: 1], verdict),
        ]
        for (name, plan, chosen, said) in shots {
            guard let plan else { continue }
            let request = SliceChoiceRequest(model: model, machineId: "M-U1", printer: "Workshop U1", startPrint: true,
                                             jobId: shop.orders.first?.id, jobLine: "3A7F · Bracket kit", plan: plan,
                                             verdictLine: said, colourNames: names)
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 480),
                                  styleMask: [.titled], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = NSHostingView(rootView:
                SliceChoiceSheet(shop: shop, request: request, chosen: chosen)
                    .environment(\.photographFlat, true)
                    .modifier(ShopsLocale(words: shop.words)))
            window.setContentSize(window.contentView?.fittingSize ?? NSSize(width: 560, height: 480))
            window.center()
            window.makeKeyAndOrderFront(nil)
            await settle(); await settle(); await settle()
            window.setContentSize(window.contentView?.fittingSize ?? NSSize(width: 560, height: 480))
            await settle()
            capture(named: name + tag, window: window, into: dir)
            window.close()
        }
    }
}

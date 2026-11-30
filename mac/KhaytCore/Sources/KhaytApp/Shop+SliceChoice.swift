import Foundation
import KhaytCore

/// Slice & print, through its choice sheet (`SliceChoiceSheet`; Figma 143:151,
/// signed off by Turki, Nov 30). The sheet opens on EVERY Slice & print: what
/// would be sliced is read first (`SlicerRun.slicePlan`, nothing sliced or
/// written), the shop confirms or chooses substitutes, and only then is it
/// sliced and sent (`sliceAndSend`, with the choices).
extension Shop {

    /// Ask the sheet's question for a Slice & print, and open it.
    func askSliceChoice(_ model: URL, machineId: String, startPrint: Bool, jobId: String?) async {
        guard let engine, let machine = sendablePrinters.first(where: { $0.id == machineId }),
              let slicer = defaultSlicer else {
            // Nothing to plan with: `sliceAndSend` says why, in its own words.
            await sliceAndSend(model, machineId: machineId, startPrint: startPrint, jobId: jobId)
            return
        }
        let plan = await SlicerRun.slicePlan(engine: engine, slicer: slicer, template: slicer.args, model: model,
                                             heads: headTarget(for: machine, jobId: jobId),
                                             jobPrinter: jobPrinter(of: machine))
        var verdict = ""
        if let v = plan.proposal?.verdict, plan.proposal?.ok == false {
            var templates: [String: String] = [:]
            for key in KhaytEngine.headCheckKeys { templates[key] = words.callIt(key) }
            verdict = (try? await engine.headSay(v, templates: templates, lang: words.language, printer: machine.name)) ?? ""
        }
        // Every colour the sheet names, named once (never a hex on screen).
        var names: [String: String] = [:]
        let hexes = (plan.proposal?.heads.compactMap(\.hex) ?? []) + (plan.proposal?.filaments.map(\.colour) ?? [])
        for hex in Set(hexes.map { $0.uppercased() }) where !hex.isEmpty {
            if let name = try? await engine.colourName(hex: hex, lang: words.language) { names[hex] = name }
        }
        let job = jobId.flatMap { id in orders.first { $0.id == id } }
        // As the desktop's sheet: the job's number (or id), then its project.
        let jobLine = job.map { j in [j.reference, j.project].filter { !$0.isEmpty }.joined(separator: " · ") }
        pendingSliceChoice = SliceChoiceRequest(model: model, machineId: machineId, printer: machine.name,
                                                startPrint: startPrint, jobId: jobId, jobLine: jobLine, plan: plan,
                                                verdictLine: verdict, colourNames: names)
    }

    /// The sheet's Slice & check: the swaps saved to the job when the shop
    /// asked ("Use for this job too"), then sliced with the choices for THIS
    /// send only.
    func confirmSliceChoice(_ request: SliceChoiceRequest, chosen: [Int: Int], saveToJob: Bool,
                            substitutes: [SliceChoiceState.Substitute]) async {
        pendingSliceChoice = nil
        if saveToJob, let jobId = request.jobId, !substitutes.isEmpty {
            await saveFilamentSubstitutes(jobId: jobId, substitutes)
        }
        await sliceAndSend(request.model, machineId: request.machineId, startPrint: request.startPrint,
                           jobId: request.jobId, chosen: chosen)
    }

    /// Save swaps to the job (`order.filamentSubstitutes`): each replaces any
    /// earlier one for the same filament. The next send applies them while
    /// the file still has the filament each replaced (`applySubstitutes`).
    func saveFilamentSubstitutes(jobId: String, _ substitutes: [SliceChoiceState.Substitute]) async {
        guard lockAllows("orders", "edit") else { moveProblem = words.callIt("mac.lock_not_allowed"); return }
        guard let build = source.build else { return }
        do {
            // lock: callers — confirmSliceChoice, gated by lockAllows("orders", "edit") above
            try await StoreWriter.updateAsync(build) { root in
                root["printLog"] = .array(Self.rows(root, "printLog").map { row in
                    guard case .object(var job) = row, Self.recordId(row) == jobId else { return row }
                    job["filamentSubstitutes"] = Self.mergedSubstitutes(job["filamentSubstitutes"], substitutes)
                    return .object(job)
                })
            }
            await load(source)
        } catch {
            moveProblem = self.said(error)
        }
    }

    /// `existing` with `substitutes` in, one per filament index (the newest wins).
    nonisolated static func mergedSubstitutes(_ existing: JSONValue?, _ substitutes: [SliceChoiceState.Substitute]) -> JSONValue {
        let replaced = Set(substitutes.map(\.index))
        var kept: [JSONValue] = []
        if case .array(let old)? = existing {
            kept = old.filter { item in
                guard case .object(let o) = item, case .number(let n)? = o["index"] else { return false }
                return !replaced.contains(Int(n))
            }
        }
        return .array(kept + substitutes.map(\.json))
    }

    /// The job's saved swaps, as the shared rule reads them.
    func savedSubstitutes(jobId: String?) -> JSONValue {
        guard let jobId, let row = orderRows.first(where: { Self.recordId($0) == jobId }),
              case .object(let job) = row, let subs = job["filamentSubstitutes"] else { return .array([]) }
        return subs
    }

    /// The send's own line for each substitute the shop chose (`sc.substitute`):
    /// both sides, so the shop reads what it picked.
    func substituteLines(_ substituted: [KhaytEngine.Substituted], names: [String: String]) -> [String] {
        substituted.map { s in
            words.callIt("sc.substitute", [
                "n": .number(Double(s.head + 1)),
                "from": .string(SliceChoiceSheet.spool(s.from.colour ?? "", s.from.type ?? "", names: names, words: words)),
                "to": .string(SliceChoiceSheet.spool(s.to.colour ?? "", s.to.material ?? "", names: names, words: words)),
            ])
        }
    }
}

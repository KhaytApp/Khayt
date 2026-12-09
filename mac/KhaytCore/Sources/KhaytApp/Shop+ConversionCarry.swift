import Foundation
import os
import KhaytCore

/// A converted model keeps what the shop had put on the original.
///
/// Every conversion — one model, by plate, a batch — lands its file through
/// `LibraryImport.add`, which makes a NEW record from the file alone. The
/// shop's photo of the printed part, its tags, group, source and licence were
/// on the original and not on the copy, so converting a filed, photographed
/// model undid the filing (Dec 4). The rule of what comes across is
/// `lib/conversion-carry.js`, the desktop's too: an allow-list of the
/// model's own details, never its file's ids, hashes, sizes or history, and
/// the converted record's own values always win.
extension Shop {

    nonisolated static let carryLog = Logger(subsystem: "app.khayt.mac", category: "conversion-carry")

    /// One conversion's output: the model it came from, and the record its
    /// file became.
    struct ConversionOutput: Sendable {
        let originalId: String
        let newId: String
    }

    /// Fill each converted record from its original — the whole run at once:
    /// ONE read of the book and ONE write, however many outputs (a 50-file
    /// batch on a 16 MB book was 50 of each). `retargeted`: converted for
    /// another printer, so the tested notes stay behind. True when anything
    /// was carried — the caller reloads once.
    ///
    /// Call it BEFORE a supersede: the original is still the shop's model
    /// then, and the copy that replaces it should arrive already filed.
    @discardableResult
    func carryConversions(_ outputs: [ConversionOutput], retargeted: Bool) async -> Bool {
        // Part of the import that made the records, so the same permission.
        guard permitted("inventory", "create") else { return false }
        let outputs = outputs.filter { $0.newId != $0.originalId }
        guard !outputs.isEmpty, let build = source.build, let engine else { return false }

        // Both sides as the book has them, every field — the decoded
        // `LibraryFile` does not hold all of them (`makerrun`, for one). On
        // `BookWork`'s queue, never a detached task on the shared pool.
        let root = await Shop.readBookOffMain(build.storeURL)
        guard case .array(let rows)? = root["printFiles"] else { return false }
        var byId: [String: [String: JSONValue]] = [:]
        let wanted = Set(outputs.flatMap { [$0.originalId, $0.newId] })
        for row in rows {
            if case .object(let o) = row, case .string(let id)? = o["id"], wanted.contains(id) { byId[id] = o }
        }

        // What each copy becomes. Worked out before the write: the engine is
        // asynchronous and the write's closure is not.
        struct Fill: Sendable { let id: String; let before: [String: JSONValue]; let after: [String: JSONValue]; let keys: [String] }
        var fills: [Fill] = []
        var failed = 0
        for output in outputs {
            guard let original = byId[output.originalId], let copy = byId[output.newId] else { continue }
            do {
                let carry = try await engine.conversionCarry(original: .object(original), converted: .object(copy),
                                                             retargeted: retargeted)
                guard !carry.carried.isEmpty, case .object(let after) = carry.record else { continue }
                fills.append(Fill(id: output.newId, before: copy, after: after, keys: carry.carried))
            } catch {
                failed += 1
                Shop.carryLog.error("carry \(output.originalId, privacy: .public) → \(output.newId, privacy: .public) failed: \(String(describing: error), privacy: .public)")
            }
        }
        if failed > 0 { convertProblem = words.callIt("mac.cv_carry_failed") }
        guard !fills.isEmpty else { return false }

        let planned = fills
        do {
            let wrote = try await StoreWriter.updateOffMain(build) { root -> Int in
                var n = 0
                for fill in planned {
                    let changed = StoreWriter.changeRecord(&root, collection: "printFiles", id: fill.id) { record -> Bool in
                        // Only where the record still holds what the carry was
                        // worked out against: an edit that landed in between wins.
                        var any = false
                        for key in fill.keys where record[key] == fill.before[key] {
                            if let value = fill.after[key] { record[key] = value; any = true }
                        }
                        return any
                    }
                    if changed == true { n += 1 }
                }
                return n
            }
            return wrote > 0
        } catch {
            Shop.carryLog.error("carry write failed: \(String(describing: error), privacy: .public)")
            convertProblem = words.callIt("mac.cv_carry_failed") + " " + said(error)
            return false
        }
    }
}

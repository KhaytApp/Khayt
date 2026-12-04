import Foundation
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

    /// Fill the converted record `newId` from `original`. True when anything
    /// was carried — the caller reloads once, after all of a run's imports.
    @discardableResult
    func carryConversion(from original: LibraryFile, to newId: String) async -> Bool {
        // Part of the import that made the record, so the same permission.
        guard permitted("inventory", "create") else { return false }
        guard newId != original.id, let build = source.build, let engine else { return false }
        let url = build.storeURL
        let originalId = original.id
        // Both records as the book has them, every field — the decoded
        // `LibraryFile` does not hold all of them (`makerrun`, for one).
        let pair: (JSONValue, JSONValue)? = await Task.detached {
            guard let (_, root) = try? StoreWriter.readBook(url),
                  case .array(let rows)? = root["printFiles"] else { return nil }
            func row(_ id: String) -> JSONValue? {
                rows.first { if case .object(let o) = $0 { return o["id"] == .string(id) }; return false }
            }
            guard let a = row(originalId), let b = row(newId) else { return nil }
            return (a, b)
        }.value
        guard let (originalRow, convertedRow) = pair,
              case .object(let before) = convertedRow,
              let carry = try? await engine.conversionCarry(original: originalRow, converted: convertedRow),
              !carry.carried.isEmpty, case .object(let after) = carry.record else { return false }
        let keys = carry.carried
        do {
            let wrote = try await StoreWriter.updateRecordOffMain(build, collection: "printFiles", id: newId) { record in
                // Only where the record still holds what the carry was worked
                // out against: an edit that landed in between wins.
                var any = false
                for key in keys where record[key] == before[key] {
                    if let value = after[key] { record[key] = value; any = true }
                }
                return any
            }
            return wrote == true
        } catch {
            convertProblem = said(error)
            return false
        }
    }
}

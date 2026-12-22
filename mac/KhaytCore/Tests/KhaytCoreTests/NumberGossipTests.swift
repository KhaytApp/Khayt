import Testing
import Foundation
@testable import KhaytCore

/// ONE PHONE JOB, THREE COMPUTERS, ANY ORDER OF SYNC: test/number-gossip.test.js (Fable's gossip
/// check on #3520) replayed against the NATIVE merge, `InvoiceNumberOwed.keepNumbers`, which the
/// Mac's LAN fold runs (Dev Hub, Dec 21).
///
/// Three copies of one job, each numbered on arrival by its own computer, gossip in random pairs
/// (last writer wins by rev, then keepNumbers with the copy the write brought). Every run must
/// CONVERGE and LOSE NO NUMBER UNRECORDED: every number given stands, or is written down as voided,
/// or is the one a renumber replaced (`renumberedFrom`, or a voided row's `replaced`). Seeded, so a
/// failure replays; the generator is this file's own (the JavaScript's LCG overflows a double), so
/// the runs are the same KINDS of run, not the same runs.
struct NumberGossipTests {

    static let runs = 300

    /// A 64-bit LCG (Knuth's MMIX constants): [0, 1).
    struct Seeded {
        var s: UInt64
        mutating func next() -> Double {
            s = s &* 6364136223846793005 &+ 1442695040888963407
            return Double(s >> 11) / Double(UInt64(1) << 53)
        }
        mutating func pick<T>(_ a: [T]) -> T { a[Int(next() * Double(a.count))] }
    }

    typealias Job = [String: JSONValue]

    static func rev(_ o: Job) -> Double { JSSemantics.number(o["rev"]) }
    static func text(_ v: JSONValue?) -> String { JSSemantics.text(v ?? .null) }

    /// One sync: `inc` arrives at `cur`.
    static func recv(_ cur: Job, _ inc: Job) -> Job {
        let take = rev(inc) > rev(cur) || (rev(inc) == rev(cur) && inc != cur && text(inc["updatedAt"]) > text(cur["updatedAt"]))
        var log: [JSONValue] = [.object(take ? inc : cur)]
        let kept = InvoiceNumberOwed.keepNumbers(&log, held: [.object(cur)], incoming: [.object(inc)])
        guard case .object(var out) = log[0] else { return cur }
        if !kept.isEmpty, out != (take ? inc : cur) { out["rev"] = .number(max(rev(cur), rev(inc)) + 1) }
        return out
    }

    /// What every copy must end with alike: the number, the one it replaced, the voided numbers.
    static func key(_ o: Job) -> String {
        let voided: [String] = InvoiceNumberOwed.list(o["voidedNumbers"]).map { v in
            guard case .object(let r) = v else { return "" }
            return text(r["number"]) + (r["used"] == .bool(true) ? "u" : "")
        }
        return [text(o["invoiceNumber"]), text(o["renumberedFrom"]), voided.joined(separator: ",")].joined(separator: "|")
    }

    static func trial(_ rnd: inout Seeded, mix: String) -> (converged: Bool, lost: [String], start: [Job], fin: Job) {
        let ats: [String?] = ["2026-12-20T08:00:00.000Z", "2026-12-21T08:00:00.000Z", "2026-12-22T08:00:00.000Z",
                              nil, "2026-12-20T08:00:00.000Z"]
        func mk(_ i: Int) -> Job {
            let n = "INV-2026-00\(10 + i)"
            var o: Job = ["id": .string("X"), "invoiceNumber": .string(n), "invoiceNum": .string(n),
                          "numberedOnArrival": .bool(true), "rev": .number(Double(1 + Int(rnd.next() * 3))),
                          "updatedAt": .string("u\(i)")]
            if let at = rnd.pick(ats) {
                o["issuedAt"] = .string(at)
                o["issueDate"] = .string(String(at.prefix(10)))
                o["numberedBy"] = .string("comp\(i)")
            }
            switch rnd.pick([nil, nil, "z", "cn"] as [String?]) {
            case "z"?: o["zatcaSubmission"] = .object(["status": .string("accepted")])
            case "cn"?: o["creditNotes"] = .array([.object(["id": .string("n\(i)"), "issuedAt": .string("2026-12-22")])])
            default: break
            }
            if mix == "foreign", rnd.next() < 0.3 { o["renumberedFrom"] = .string("INV-2026-0099") }
            return o
        }
        var reps = [mk(0), mk(1), mk(2)]
        if mix == "real", rnd.next() < 0.7 {
            // Copy 2 is copy 0 renumbered on its own computer: a new number, the old one in
            // renumberedFrom, the issue moment and computer kept, a higher rev.
            var r = reps[0]
            r["invoiceNumber"] = .string("INV-2026-0050")
            r["invoiceNum"] = .string("INV-2026-0050")
            r["renumberedFrom"] = reps[0]["invoiceNumber"]
            r["rev"] = .number(rev(reps[0]) + 1)
            r["updatedAt"] = .string("u9")
            reps[2] = r
        }
        let start = reps
        var steps = 0, quiet = 0
        while quiet < 60 && steps < 3000 {
            let a = Int(rnd.next() * 3), b = (a + 1 + Int(rnd.next() * 2)) % 3
            let before = reps[b]
            reps[b] = recv(reps[b], reps[a])
            quiet = reps[b] == before ? quiet + 1 : 0
            steps += 1
        }
        let fin = reps[0]
        var accounted: Set<String> = [text(fin["invoiceNumber"]), text(fin["renumberedFrom"])]
        for case .object(let v) in InvoiceNumberOwed.list(fin["voidedNumbers"]) {
            accounted.insert(text(v["number"]))
            accounted.insert(text(v["replaced"]))
        }
        var lost: [String] = []
        for o in start {
            let n = text(o["invoiceNumber"])
            if !accounted.contains(n), !lost.contains(n) { lost.append(n) }
        }
        return (Set(reps.map(key)).count == 1 && steps < 3000, lost, start, fin)
    }

    @Test(arguments: [("plain", UInt64(1)), ("foreign", 2), ("real", 3)])
    func gossip(mix: String, seed: UInt64) {
        var rnd = Seeded(s: seed)
        var failures = 0
        for t in 0..<Self.runs {
            let r = Self.trial(&rnd, mix: mix)
            if !r.converged || !r.lost.isEmpty {
                failures += 1
                let at = r.start.map { [Self.text($0["invoiceNumber"]), Self.text($0["rev"]), Self.text($0["issuedAt"]),
                                        Self.text($0["renumberedFrom"])] }
                Issue.record("\(mix) run \(t): converged \(r.converged), lost \(r.lost), \(at) -> \(Self.key(r.fin))")
                if failures >= 5 { return }
            }
        }
    }

    @Test("Fable's re-check: B renumbered 0042 to 0050; A returns with 0009; 0050 stands, 0009 voided, either way")
    func renumberAndReturn() {
        let b: Job = ["id": .string("X"), "invoiceNumber": .string("INV-2026-0050"), "invoiceNum": .string("INV-2026-0050"),
                      "numberedOnArrival": .bool(true), "renumberedFrom": .string("INV-2026-0042"),
                      "issuedAt": .string("2026-12-20T08:00:00.000Z"), "issueDate": .string("2026-12-20"),
                      "numberedBy": .string("compB"), "rev": .number(5)]
        let a: Job = ["id": .string("X"), "invoiceNumber": .string("INV-2026-0009"), "invoiceNum": .string("INV-2026-0009"),
                      "numberedOnArrival": .bool(true), "issuedAt": .string("2026-12-21T10:00:00.000Z"),
                      "issueDate": .string("2026-12-21"), "numberedBy": .string("compA"), "rev": .number(3)]
        for (cur, inc) in [(a, b), (b, a)] {
            let out = Self.recv(cur, inc)
            #expect(out["invoiceNumber"] == .string("INV-2026-0050"))
            #expect(out["renumberedFrom"] == .string("INV-2026-0042"))
            #expect(InvoiceNumberOwed.list(out["voidedNumbers"]).compactMap(InvoiceNumberOwed.voidedNumber) == ["INV-2026-0009"])
        }
    }

    @Test("a voided number never comes back on any path: without the flag, or renumbered to it (Fable L10)")
    func voidedNeverReturns() {
        let held: Job = ["id": .string("X"), "invoiceNumber": .string("INV-2026-0042"), "invoiceNum": .string("INV-2026-0042"),
                         "numberedOnArrival": .bool(true), "issuedAt": .string("2026-12-20T08:00:00.000Z"),
                         "numberedBy": .string("compB"),
                         "voidedNumbers": .array([.object(["number": .string("INV-2026-0009"), "reason": .string("duplicate"),
                                                           "by": .string("compA")])])]
        let extras: [Job] = [[:], ["renumberedFrom": .string("INV-2026-0042")], ["numberedOnArrival": .null]]
        for extra in extras {
            var inc: Job = ["id": .string("X"), "invoiceNumber": .string("INV-2026-0009"), "invoiceNum": .string("INV-2026-0009"),
                            "numberedOnArrival": .bool(true)]
            for (k, v) in extra { if v == .null { inc.removeValue(forKey: k) } else { inc[k] = v } }
            var log: [JSONValue] = [.object(inc)]
            InvoiceNumberOwed.keepNumbers(&log, held: [.object(held)])
            guard case .object(let o) = log[0] else { Issue.record("not an object"); continue }
            #expect(o["invoiceNumber"] == .string("INV-2026-0042"), "\(extra)")
            #expect(InvoiceNumberOwed.list(o["voidedNumbers"]).compactMap(InvoiceNumberOwed.voidedNumber) == ["INV-2026-0009"])
            // The book's copy standing on rev, with the voided copy brought: nothing changes.
            var log2: [JSONValue] = [.object(held)]
            InvoiceNumberOwed.keepNumbers(&log2, held: [.object(held)], incoming: [.object(inc)])
            guard case .object(let o2) = log2[0] else { continue }
            #expect(o2["invoiceNumber"] == .string("INV-2026-0042"))
            #expect(InvoiceNumberOwed.list(o2["voidedNumbers"]).compactMap(InvoiceNumberOwed.voidedNumber) == ["INV-2026-0009"])
        }
    }
}

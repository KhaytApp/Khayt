import Foundation

/// A QC FAILURE ASKED FOR FROM ANOTHER DEVICE (`POST /api/orders/:id/qc-fail`):
/// what it may do, decided before anything is written. The Swift twin of
/// `lib/qc-failure.js plan`, held to `test/fixtures/qc-fail-route-vectors.json`
/// case for case (`QcFailPlanVectorTests`), so the Mac's route answers a phone
/// exactly as the desktop's does. In this order, the first refusal answering:
///
///     400  bad_body               not one plain object
///     400  cancel_not_an_outcome  `outcome` cancel / cancelled
///     400  bad_outcome            any other `outcome` but scrap / requeue
///     400  bad_weight             not a number of grams, 0 or more; or past
///                                 `maxWeight(for:)`, with params { max }
///     400  severity_required      no `severity` (missing, null or empty): never
///                                 filed as major on the phone's silence
///     400  bad_severity           not major / minor
///     409  not_in_qc, scrapped    `check`, the desk's own gate
///     409  outcome_changed        the phone asked for the other ending, { ending }
///     409  inspector_required     QC on, an inspector required, none named
///     400  unknown_inspector      an inspector named who is not on `roster`
///                                 (the book's active operator ids)
///     409  <gate code>            QC off: the move back to Pending refused
///
/// The ending is the shop's QC setting, never the phone's: QC on, the job is
/// kept as a scrapped record; QC off, back to Pending. Cancelled is never an
/// ending: a job in QC is failed, never cancelled (Turki, Dec 16).
extension QcFailureBook {

    /// How a QC failure ends (`lib/qc-failure.js OUTCOMES`).
    public enum Ending: String, Equatable, Sendable {
        case scrap, requeue
    }

    /// What may happen: the ending, and the failure as it will be recorded.
    public struct Planned: Equatable, Sendable {
        public var ending: Ending
        public var failure: Failure
    }

    /// Why it may not, as the route answers it: `{ error, code, params? }`.
    public struct PlanRefusal: Error, Equatable, Sendable {
        public var status: Int
        public var code: String
        public var params: [String: JSONValue]?
    }

    /// The status rule's answer for the move back to Pending (QC off only).
    public struct GateAnswer: Equatable, Sendable {
        public var ok: Bool
        public var code: String?
        public var params: [String: JSONValue]?
        public init(ok: Bool, code: String? = nil, params: [String: JSONValue]? = nil) {
            self.ok = ok; self.code = code; self.params = params
        }
    }

    public static let failureTypes = ["bed_adhesion", "nozzle_jam", "warping", "stringing", "operator_error",
                                      "design_issue", "power_failure", "material_quality", "layer_shift", "other"]
    /// The phone's older words for a failure, mapped as the desktop maps them.
    public static let failureAliases = ["adhesion": "bed_adhesion", "clog": "nozzle_jam", "power": "power_failure"]
    public static let severities = ["major", "minor"]
    /// The heaviest failure a request may name, in grams (100 kg): past it, a typo.
    public static let maxGrams = 100_000.0
    static let maxReason = 500
    static let maxInspector = 120

    /// A stored failure type as the one canonical key: an alias mapped, anything unknown `other`.
    public static func canonicalFailureType(_ value: JSONValue?) -> String {
        guard case .string(let s)? = value else { return "other" }
        let k = s.trimmingCharacters(in: JSSemantics.jsWhitespace)
        if let alias = failureAliases[k] { return alias }
        return failureTypes.contains(k) ? k : "other"
    }

    /// The heaviest failure THIS job can have, in grams: twice what the whole
    /// job is estimated to draw, rounded up; 100 kg when it has no estimate.
    /// `lib/order-deduction.js estimatedGrams`, as `lib/qc-failure.js maxWeightFor` reads it.
    public static func maxWeight(for order: JSONValue?) -> Double {
        let est = estimatedGrams(order)
        guard est.isFinite, est > 0 else { return maxGrams }
        return min(maxGrams, (est * 2).rounded(.up))
    }

    /// `lib/order-deduction.js estimatedGrams`: per part, its colours' grams
    /// × quantity, else print + support × quantity.
    static func estimatedGrams(_ order: JSONValue?) -> Double {
        guard case .object(let o)? = order, case .array(let parts)? = o["parts"] else { return 0 }
        // `+x || d`: NaN and 0 read as the default.
        func num(_ v: JSONValue?, or d: Double) -> Double {
            let n = JSSemantics.number(v)
            return n.isNaN || n == 0 ? d : n
        }
        var total = 0.0
        for part in parts {
            guard case .object(let p) = part else { continue }
            if case .array(let colours)? = p["colours"], !colours.isEmpty {
                let perQty = max(1, num(p["qty"], or: 1))
                for col in colours {
                    let grams: JSONValue? = { if case .object(let c) = col { return c["grams"] } else { return nil } }()
                    total += max(0, num(grams, or: 0) * perQty)
                }
                continue
            }
            total += max(0, (num(p["printWeight"], or: 0) + num(p["supportWeight"], or: 0)) * num(p["qty"], or: 1))
        }
        return total
    }

    /// `/^\s*\d+(\.\d+)?\s*$/`, then `+v`.
    static func plainGrams(_ s: String) -> Double? {
        let t = s.trimmingCharacters(in: JSSemantics.jsWhitespace)
        let pieces = t.split(separator: ".", omittingEmptySubsequences: false)
        guard !t.isEmpty, pieces.count <= 2,
              pieces.allSatisfy({ !$0.isEmpty && $0.allSatisfy { ("0"..."9").contains($0) } }) else { return nil }
        return Double(t)
    }

    /// `typeof v === 'string' ? v.trim().slice(0, max) : ''` — UTF-16 units, as JavaScript counts.
    static func text(_ value: JSONValue?, max: Int) -> String {
        guard case .string(let s)? = value else { return "" }
        let t = s.trimmingCharacters(in: JSSemantics.jsWhitespace)
        let units = Array(t.utf16.prefix(max))
        return String(decoding: units, as: UTF16.self)
    }

    /// The roster the inspector pickers offer: the book's operators, absent
    /// `active` meaning active, by id (`lib/lan-rest.js orderQcFail`).
    public static func roster(of root: [String: JSONValue]) -> [String] {
        rows(root, "operators").compactMap {
            guard case .object(let o) = $0, o["active"] != .bool(false),
                  case .string(let id)? = o["id"], !id.isEmpty else { return nil }
            return id
        }
    }

    /// DECIDE a QC failure asked for by another device. `gate` is the status
    /// rule's answer for the move back to Pending, asked only when QC is off;
    /// nil when the caller makes that move itself inside its write (the Mac's
    /// `applyMove`, whose refusal answers the same 409). `roster`: the
    /// inspectors the pickers offer (`roster(of:)`); nil takes any name.
    public static func plan(order: JSONValue?, body: JSONValue?, settings: [String: JSONValue],
                            roster: [String]? = nil,
                            gate: ((JSONValue?) -> GateAnswer)? = nil) -> Result<Planned, PlanRefusal> {
        func no(_ status: Int, _ code: String, _ params: [String: JSONValue]? = nil) -> Result<Planned, PlanRefusal> {
            .failure(PlanRefusal(status: status, code: code, params: params))
        }
        guard case .object(let b)? = body else { return no(400, "bad_body") }

        var asked: String??
        switch b["outcome"] {
        case nil, .null?: asked = nil
        case .string("")?: asked = nil
        case .string(let s)?: asked = .some(s)
        default: asked = .some(nil)       // not a string: never one of the outcomes
        }
        if let asked {
            if asked == "cancel" || asked == "cancelled" { return no(400, "cancel_not_an_outcome") }
            guard let a = asked, Ending(rawValue: a) != nil else { return no(400, "bad_outcome") }
        }

        var weight = 0.0
        switch b["weight"] {
        case nil, .null?, .string("")?:
            break
        case let w?:
            let n: Double
            switch w {
            case .number(let x): n = x
            case .string(let s): n = plainGrams(s) ?? .nan
            default: n = .nan
            }
            guard n.isFinite, n >= 0 else { return no(400, "bad_weight") }
            let cap = maxWeight(for: order)
            if n > cap { return no(400, "bad_weight", ["max": .number(cap)]) }
            weight = n
        }

        let severity: String
        switch b["severity"] {
        case nil, .null?, .string("")?:
            return no(400, "severity_required")
        case .string(let s)? where severities.contains(s):
            severity = s
        default:
            return no(400, "bad_severity")
        }

        let named = text(b["inspector"], max: maxInspector)
        let inspector: String? = named.isEmpty ? nil : named

        let o: [String: JSONValue] = { if case .object(let x)? = order { return x } else { return [:] } }()
        if let refused = check(o) {
            switch refused {
            case .scrapped: return no(409, "scrapped")
            // As lib/qc-failure.js answers it (`allowed.refusal`): the phone has its own
            // sentence for this, and "not in QC" was wrong for a job that visibly is.
            case .alreadyFailed: return no(409, "already_failed")
            default: return no(409, "not_in_qc")
            }
        }

        let qc: [String: JSONValue] = { if case .object(let x)? = settings["qc"] { return x } else { return [:] } }()
        let on = JSSemantics.truthy(qc["enabled"])
        let ending: Ending = on ? .scrap : .requeue
        if let a = asked, a != ending.rawValue {
            return no(409, "outcome_changed", ["ending": .string(ending.rawValue)])
        }
        if on, JSSemantics.truthy(qc["requireInspector"]), inspector == nil { return no(409, "inspector_required") }
        // Someone on the shop's roster, as the pickers offer: a free name would put a person
        // nobody employs on the job and its waste row (Fable on #3432, L3).
        if let inspector, let roster, !roster.contains(inspector) { return no(400, "unknown_inspector") }
        if ending == .requeue, let gate {
            let g = gate(order)
            if !g.ok { return no(409, g.code ?? "move_refused", g.params ?? [:]) }
        }
        return .success(Planned(ending: ending, failure: Failure(
            failureType: canonicalFailureType(b["failureType"]), severity: severity,
            reason: text(b["reason"], max: maxReason), weight: weight, inspector: inspector)))
    }
}

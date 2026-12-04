import Foundation

/// Which of the shop's keys a connector sends, and to which address.
///
/// `lib/plugin-manifest.js routesOf` records every `<host> secret:<name>`
/// pair a manifest can send — an `auth.secret`, a `{secret.x}` in a URL, or one
/// inside a json-template body — beside the fields. The consent rows
/// (`consentRows` → `refsOf`) leave keys out, so "What it sends" read only the
/// order fields for a connector that also hands the shop's API key to its host
/// (#3010 review). This is that half of `routesOf`, in Swift (Turki, Dec 4:
/// "No JavaScript"), held to `test/fixtures/connector-key-routes-vectors.json`,
/// which `scripts/connector-key-routes-vectors.js` writes from the lib itself.
///
/// Names only. A key's VALUE never passes through here.
public enum ConnectorKeyRoutes {

    public struct Route: Codable, Sendable, Equatable, Hashable {
        public let host: String
        /// The secret's `name` in the manifest (`apiKey`), never its value.
        public let key: String
        public init(host: String, key: String) { self.host = host; self.key = key }
    }

    /// `routesOf(m)`'s `secret:` entries, in the lib's order (its default sort
    /// of `"<host> secret:<name>"`, UTF-16 code units).
    public static func of(_ manifest: JSONValue) -> [Route] {
        var routes = Set<Route>()
        for t in triggers(manifest) {
            guard case .object(let trigger) = t, let host = host(of: trigger["url"]) else { continue }
            var secrets = Set<String>()
            if case .object(let auth)? = trigger["auth"], case .string(let s)? = auth["secret"], !s.isEmpty {
                secrets.insert(s)
            }
            var texts: [String] = []
            if case .string(let u)? = trigger["url"] { texts.append(u) } else { texts.append(text(trigger["url"])) }
            if case .object(let body)? = trigger["body"], body["format"] == .string("json-template") {
                templateStrings(body["template"] ?? .null, into: &texts)
            }
            for t in texts {
                for ref in placeholders(t) where ref.hasPrefix("secret.") {
                    secrets.insert(String(ref.dropFirst("secret.".count)))
                }
            }
            for name in secrets { routes.insert(Route(host: host, key: name)) }
        }
        return routes.sorted {
            ($0.host + " secret:" + $0.key).utf16.lexicographicallyPrecedes(($1.host + " secret:" + $1.key).utf16)
        }
    }

    /// `triggersOf`: actions, then events, then the refresh.
    static func triggers(_ m: JSONValue) -> [JSONValue] {
        guard case .object(let o) = m else { return [] }
        var out: [JSONValue] = []
        if case .array(let a)? = o["actions"] { out += a }
        if case .array(let e)? = o["events"] { out += e }
        if case .object? = o["refresh"] { out.append(o["refresh"]!) }
        return out
    }

    /// `hostOf`: `^https://([^/?#{}]+)`, or nil. Read as Unicode scalars, not
    /// Characters: a combining mark after a "/" makes one Character of the
    /// two, and the lib's regex still stops at the "/" (#3010 re-check).
    static func host(of url: JSONValue?) -> String? {
        let s = Array(text(url).unicodeScalars)
        let scheme = Array("https://".unicodeScalars)
        guard s.count > scheme.count, Array(s[0..<scheme.count]) == scheme else { return nil }
        let stop: Set<Unicode.Scalar> = ["/", "?", "#", "{", "}"]
        var host = String.UnicodeScalarView()
        for c in s[scheme.count...] { if stop.contains(c) { break }; host.append(c) }
        return host.isEmpty ? nil : String(host)
    }

    /// `String(x || '')` for the values a manifest holds.
    static func text(_ v: JSONValue?) -> String {
        switch v {
        case .string(let s)?: return s
        case .number(let n)?: return n == 0 ? "" : (n.rounded() == n && abs(n) < 1e15 ? String(Int64(n)) : String(n))
        case .bool(let b)?: return b ? "true" : ""
        default: return ""
        }
    }

    /// `templateStrings`: every string inside a body template, in order.
    static func templateStrings(_ t: JSONValue, into out: inout [String]) {
        switch t {
        case .string(let s): out.append(s)
        case .array(let a): a.forEach { templateStrings($0, into: &out) }
        case .object(let o): o.keys.sorted().forEach { templateStrings(o[$0]!, into: &out) }
        default: break
        }
    }

    /// `placeholders`: the `{a.b_c}` names in a string (`/\{([a-zA-Z0-9_.]+)\}/g`),
    /// walked as Unicode scalars like the regex: a combining mark after the
    /// "}" must not hide the placeholder in front of it (#3010 re-check).
    static func placeholders(_ s: String) -> [String] {
        let u = Array(s.unicodeScalars)
        func name(_ c: Unicode.Scalar) -> Bool {
            ("a"..."z").contains(c) || ("A"..."Z").contains(c) || ("0"..."9").contains(c) || c == "_" || c == "."
        }
        var out: [String] = []
        var i = 0
        while i < u.count {
            guard u[i] == "{" else { i += 1; continue }
            var j = i + 1
            while j < u.count, name(u[j]) { j += 1 }
            if j < u.count, u[j] == "}", j > i + 1 {
                out.append(String(String.UnicodeScalarView(u[(i + 1)..<j])))
                i = j + 1
            } else {
                i += 1
            }
        }
        return out
    }
}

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

    /// `hostOf`: `^https://([^/?#{}]+)`, or nil.
    static func host(of url: JSONValue?) -> String? {
        let s = text(url)
        guard s.hasPrefix("https://") else { return nil }
        let rest = s.dropFirst("https://".count)
        let host = rest.prefix { !"/?#{}".contains($0) }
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

    /// `placeholders`: the `{a.b_c}` names in a string (`/\{([a-zA-Z0-9_.]+)\}/g`).
    static func placeholders(_ s: String) -> [String] {
        var out: [String] = []
        var i = s.startIndex
        while let open = s[i...].firstIndex(of: "{") {
            let after = s.index(after: open)
            guard let close = s[after...].firstIndex(where: { !($0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == ".")) }) else { break }
            if s[close] == "}", close > after { out.append(String(s[after..<close])); i = s.index(after: close) }
            else { i = after }
        }
        return out
    }
}

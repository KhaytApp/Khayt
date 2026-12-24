import Foundation
import Testing
@testable import KhaytCore

/// `MachineIdentity` against `test/fixtures/machine-identity-vectors.json`, which
/// the desktop's `lib/machine-edit.js` is held to as well: when an edited record
/// is still the same printer, and when "Bed is clear" goes.
struct MachineIdentityVectorTests {
    static func cases() throws -> [[String: JSONValue]] {
        let url = BetaThanksVectorTests.repo.appending(path: "test/fixtures/machine-identity-vectors.json")
        guard case .object(let root) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let rows)? = root["cases"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    @Test("the same printer keeps its stamp, another one loses it")
    func vectors() throws {
        let all = try Self.cases()
        #expect(all.count >= 26)
        for c in all {
            guard case .string(let name)? = c["name"], case .object(let was)? = c["was"],
                  case .object(var next)? = c["next"], case .bool(let same)? = c["same"] else {
                Issue.record("a case without its parts"); continue
            }
            let said = Comment(rawValue: name)
            #expect(MachineIdentity(record: was).isSame(as: MachineIdentity(record: next)) == same, said)
            let went = MachineIdentity.keepBedClear(was: was, next: &next)
            #expect(went == !same, said)
            #expect(next["bedClearedAt"] == (same ? was["bedClearedAt"] : nil), said)
        }
    }

    @Test("a serial once heard stays known to a later record without it")
    func remembers() {
        func at(_ serial: String?) -> MachineIdentity {
            MachineIdentity(type: "bambu", host: "h", port: nil, slug: nil, serial: serial, mac: nil, model: nil)
        }
        #expect(at(nil).isSame(as: at("ONE")))
        #expect(!at(nil).remembering(at("ONE")).isSame(as: at("TWO")))
    }
}

import Foundation
import SwiftUI
import Testing
@testable import KhaytApp

/// UI review C2, approved Dec 14 2026 (Figma page 51, frame 409:310): five
/// type roles in the system font, and no other way to size text.
///
/// The Mac had 196 hand-set `.system(size:)` calls in 24 sizes, half-point
/// ones among them, and a Space Grotesk substitution for a face that never
/// shipped. These guards keep it from growing back: a new screen that wants a
/// size has to say which role it is.
@MainActor
struct TypeRolesTests {

    static var sources: [(name: String, text: String)] { DesignSpecTests.sources }

    @Test("the five roles, in order, at the Mac's sizes")
    func roles() {
        #expect(TypeRole.allCases == [.hero, .title, .body, .caption, .label])
        #expect(TypeRole.allCases.map(\.size) == [22, 15, 13, 11, 10])
        // A hierarchy: every role is smaller than the one above it.
        let sizes = TypeRole.allCases.map(\.size)
        #expect(zip(sizes, sizes.dropFirst()).allSatisfy { $0 > $1 })
        #expect(TypeScale.body() == Font.system(size: 13, weight: .regular))
        #expect(TypeScale.hero() == Font.system(size: 22, weight: .bold))
    }

    @Test("no view sets its own point size")
    func noHandSetSizes() {
        var offenders: [String] = []
        for (name, text) in Self.sources where name != "TypeScale.swift" {
            for (i, line) in text.components(separatedBy: "\n").enumerated()
            where line.contains(".system(size:") {
                offenders.append("\(name):\(i + 1)")
            }
        }
        #expect(offenders.isEmpty, "use a TypeScale role: \(offenders)")
    }

    @Test("no half-point text size")
    func noHalfPoints() {
        // Swift's Regex has no lookbehind, so the boundaries are matched.
        let half = try! Regex(#"(^|[^0-9.])[0-9]+\.5([^0-9]|$)"#)
        var offenders: [String] = []
        for (name, text) in Self.sources {
            for (i, line) in text.components(separatedBy: "\n").enumerated()
            where line.contains(".font(") && !line.contains("TypeScale.glyph(")
                && line.contains(half) {
                offenders.append("\(name):\(i + 1)")
            }
        }
        #expect(offenders.isEmpty, "\(offenders)")
    }

    /// `glyph` is the door to a point size for SF Symbols and for the figure
    /// drawn inside a gauge. Text going through it would dodge the roles.
    @Test("glyph sizes only symbols and drawings")
    func glyphIsForSymbols() {
        var offenders: [String] = []
        for (name, text) in Self.sources where name != "TypeScale.swift" {
            let lines = text.components(separatedBy: "\n")
            for (i, line) in lines.enumerated() where line.contains("TypeScale.glyph(") {
                let near = lines[max(0, i - 3)...i].joined(separator: "\n")
                if !near.contains("Image(systemName") && name != "Drawings.swift" {
                    offenders.append("\(name):\(i + 1)")
                }
            }
        }
        #expect(offenders.isEmpty, "\(offenders)")
    }

    @Test("wall sizes are the kiosk's alone")
    func wallIsTheKiosk() {
        let users = Self.sources.filter { $0.name != "TypeScale.swift" && $0.text.contains("TypeScale.wall(") }
        #expect(users.map(\.name) == ["Kiosk.swift"])
    }

    /// The decision: SF Pro and SF Arabic, nothing bundled. The only custom
    /// face left is Khayt's own riyal mark.
    @Test("the system font, and no brand face")
    func systemFontOnly() {
        for (name, text) in Self.sources {
            #expect(!text.contains("Grotesk"), "\(name)")
            #expect(!text.contains("brandIsBundled"), "\(name)")
            var rest = Substring(text)
            while let r = rest.range(of: ".custom(\"") {
                let face = rest[r.upperBound...].prefix(while: { $0 != "\"" })
                #expect(face == "KhaytRiyal", "\(name): .custom(\"\(face)\")")
                rest = rest[r.upperBound...]
            }
        }
    }
}

import CoreGraphics
import Foundation
import ImageIO
import Testing
import KhaytCore
@testable import KhaytApp

/// Every way a file reaches a printer goes through `sendToPrinter`, and
/// `sendToPrinter` asks the shared checks before it uploads (P0, Nov 29: Slice
/// & print sent a G-code for an empty head with NO check; the sheet checked
/// only what it sent itself).
struct SendPathsAreCheckedTests {
    static func sources() throws -> [(name: String, text: String)] {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../Sources/KhaytApp").standardizedFileURL
        return try FileManager.default.contentsOfDirectory(atPath: dir.path)
            .filter { $0.hasSuffix(".swift") }
            .map { ($0, try String(contentsOf: dir.appending(path: $0), encoding: .utf8)) }
    }

    @Test("the upload is called from sendToPrinter alone, and sendToPrinter checks first")
    func singleDoor() throws {
        let all = try Self.sources()
        let uploads = all.filter { $0.text.contains("PrinterSend.send(") }.map(\.name)
        #expect(uploads == ["Shop+Printers.swift"], "a second caller of the upload skips the checks")
        let lowLevel = all.filter { $0.name != "PrinterSend.swift" && $0.name != "PrinterWatch.swift"
            && $0.text.contains("PrinterWatch.upload(") }.map(\.name)
        #expect(lowLevel.isEmpty, "the raw upload is reached around PrinterSend: \(lowLevel)")
        let printers = try #require(all.first { $0.name == "Shop+Printers.swift" }?.text)
        let body = try #require(printers.range(of: "    func sendToPrinter(").map { String(printers[$0.lowerBound...]) })
        let check = try #require(body.range(of: "blockingCheck(file, on: machine"))
        let send = try #require(body.range(of: "PrinterSend.send("))
        #expect(check.lowerBound < send.lowerBound, "the check must come before the upload")
    }

    @Test("Slice & print sends through sendToPrinter, with the head check and the picture before it")
    func sliceAndSendPath() throws {
        let prep = try #require(Self.sources().first { $0.name == "Shop+PrintPrep.swift" }?.text)
        // With the shop's choices on the sheet (`SliceChoiceSheet`), Nov 30.
        #expect(prep.contains("heads: headTarget(for: machine, jobId: jobId, chosen: chosen)"))
        #expect(prep.contains("if let said = input.said {"))
        let picture = try #require(prep.range(of: "SlicerPicture.add(to: gcode"))
        let send = try #require(prep.range(of: "await sendToPrinter(gcode"))
        #expect(picture.lowerBound < send.lowerBound)
    }

    @Test("the picture is spliced in at the byte offset, the rest of the file untouched")
    func splice() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "khayt-splice-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "a.gcode")
        let head = "; HEADER_BLOCK_START\n; HEADER_BLOCK_END\n"
        let rest = String(repeating: "G1 X1 Y1\n", count: 300_000)
        try Data((head + rest).utf8).write(to: file)
        #expect(SlicerPicture.splice(file, at: head.utf8.count, insert: Data(";PIC\n".utf8)))
        let out = try String(contentsOf: file, encoding: .utf8)
        #expect(out == head + ";PIC\n" + rest)
    }

    @Test("a plate picture scales to exactly the size asked for")
    func scaled() throws {
        // A 4 x 4 red PNG, made here.
        let ctx = try #require(CGContext(data: nil, width: 4, height: 4, bitsPerComponent: 8, bytesPerRow: 0,
                                         space: CGColorSpaceCreateDeviceRGB(),
                                         bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: 4, height: 4))
        let red = try #require(ctx.makeImage())
        let made = try #require(red.png)
        let png = try #require(SlicerPicture.scaled(made, w: 4, h: 4))
        let out = try #require(SlicerPicture.scaled(png, w: 48, h: 48))
        let source = try #require(CGImageSourceCreateWithData(out as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        #expect(image.width == 48 && image.height == 48)
    }
}

private extension CGImage {
    var png: Data? {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, self, nil)
        return CGImageDestinationFinalize(dest) ? data as Data : nil
    }
}

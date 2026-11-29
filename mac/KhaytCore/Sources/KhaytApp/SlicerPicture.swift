import CoreGraphics
import Foundation
import ImageIO
import KhaytCore
import UniformTypeIdentifiers

/// The picture a headless slice leaves out (P0, Nov 29 2026).
///
/// Snapmaker Orca's command line draws no thumbnails (it renders them with
/// OpenGL, which a headless run has none of), so the Big U1 job reached the
/// printer with `thumbnails: []`: no picture on its screen, in Moonraker, or
/// in Fluidd. The slice's own preset still asks for them (`; thumbnails =
/// 48x48/PNG, 300x300/PNG`), and the project 3MF carries its plate picture
/// (`Metadata/plate_1.png`). That picture is scaled to each size asked for and
/// written after the header, as the slicer's GUI writes it
/// (`lib/gcode-thumbnail.js`). Proved on the U1: Moonraker lists both sizes.
enum SlicerPicture {
    /// The plate picture inside a project 3MF, or nil.
    static func platePicture(in project: URL) -> Data? {
        guard project.pathExtension.lowercased() == "3mf", let entries = try? Zip.entries(of: project) else { return nil }
        for name in ["Metadata/plate_1.png", "Auxiliaries/.thumbnails/thumbnail_middle.png", "Metadata/thumbnail.png"] {
            if let entry = entries.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }),
               let data = try? Zip.data(of: entry, in: project, limit: 8 << 20) {
                return data
            }
        }
        return nil
    }

    /// `png` scaled to exactly `w` x `h`, as a PNG; nil when it will not decode.
    static func scaled(_ png: Data, w: Int, h: Int) -> Data? {
        guard let source = CGImageSourceCreateWithData(png as CFData, nil),
              let image = ProductPhotos.upright(source),
              let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        guard let out = context.makeImage() else { return nil }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, out, nil)
        return CGImageDestinationFinalize(dest) ? data as Data : nil
    }

    /// Write the picture into `gcode`, in place, when it has none and asks for
    /// some. Returns whether it did. The file is streamed: only its first
    /// 64 KB and last window are read into memory.
    @discardableResult
    static func add(to gcode: URL, from project: URL, engine: KhaytEngine) async -> Bool {
        // lock: callers — sliceAndSend
        guard let png = platePicture(in: project),
              let handle = try? FileHandle(forReadingFrom: gcode) else { return false }
        let headData = (try? handle.read(upToCount: 64 << 10)) ?? Data()
        try? handle.close()
        let head = String(decoding: headData, as: UTF8.self)
        guard (try? await engine.gcodeHasThumbnail(head: head)) == false,
              let text = try? SlicerRun.totalsText(of: gcode),
              let sizes = try? await engine.thumbnailSizes(gcodeText: text), !sizes.isEmpty else { return false }
        let images = sizes.compactMap { s in scaled(png, w: s.w, h: s.h).map { (w: s.w, h: s.h, png: $0) } }
        guard !images.isEmpty, let made = try? await engine.thumbnailBlock(images, head: head),
              made.at <= headData.count else { return false }
        return splice(gcode, at: made.at, insert: Data(made.block.utf8))
    }

    /// `insert` written into `file` at byte `at`, through a sibling file that
    /// replaces it: the rest is copied in 1 MB pieces, never held whole.
    static func splice(_ file: URL, at: Int, insert: Data) -> Bool {
        // lock: callers — add
        let tmp = file.deletingLastPathComponent().appending(path: ".\(file.lastPathComponent).picture")
        guard FileManager.default.createFile(atPath: tmp.path, contents: nil),
              let input = try? FileHandle(forReadingFrom: file),
              let output = try? FileHandle(forWritingTo: tmp) else { return false }
        defer { try? input.close() }
        do {
            try output.write(contentsOf: try input.read(upToCount: at) ?? Data())
            try output.write(contentsOf: insert)
            while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty { try output.write(contentsOf: chunk) }
            try output.close()
            _ = try FileManager.default.replaceItemAt(file, withItemAt: tmp)
            return true
        } catch {
            try? output.close()
            try? FileManager.default.removeItem(at: tmp)
            return false
        }
    }
}

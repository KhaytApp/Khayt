import UIKit

/// A small picture decoded ONCE, whatever redraws it.
///
/// `UIImage(data:)` in a view's `body` makes a new image on every render, and
/// in the Portfolio grid that kept SwiftUI re-rendering every frame (100–300%
/// CPU, a blank screen on 5 of 6 launches, #2862). Views that draw a book's
/// thumbnails ask here instead. Keyed by the bytes themselves, so a changed
/// photo is a different entry; NSCache lets memory pressure empty it.
enum ThumbnailCache {
    private static let cache: NSCache<NSData, UIImage> = {
        let c = NSCache<NSData, UIImage>()
        c.countLimit = 400
        return c
    }()

    static func image(_ data: Data) -> UIImage? {
        let key = data as NSData
        if let hit = cache.object(forKey: key) { return hit }
        guard let image = UIImage(data: data) else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }

    /// Sign-out: no picture of this shop's stays in memory (security review,
    /// Dec 9, LOW 6).
    static func clear() {
        cache.removeAllObjects()
        uris.removeAllObjects()
    }

    /// A `data:image/…;base64,…` picture, as a product record carries it.
    /// Keyed by the text, so the base64 is not decoded on every render either.
    static func image(dataURI: String) -> UIImage? {
        let key = dataURI as NSString
        if let hit = uris.object(forKey: key) { return hit }
        guard let comma = dataURI.firstIndex(of: ","), dataURI.hasPrefix("data:image/"),
              let data = Data(base64Encoded: String(dataURI[dataURI.index(after: comma)...])),
              let image = UIImage(data: data) else { return nil }
        uris.setObject(image, forKey: key)
        return image
    }

    private static let uris: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 400
        return c
    }()
}

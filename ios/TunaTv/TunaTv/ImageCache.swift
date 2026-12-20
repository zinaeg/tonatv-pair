import SwiftUI
import ImageIO

/// Poster/logo loader with memory + disk cache and downsampling to display
/// size, so scrolling a grid of thousands of posters stays light.
final class ImageCache {
    static let shared = ImageCache()
    private let memory = NSCache<NSString, UIImage>()
    private let diskDir: URL
    private var inFlight: [String: Task<UIImage?, Never>] = [:]
    private let lock = NSLock()

    private init() {
        memory.countLimit = 400
        memory.totalCostLimit = 120 * 1024 * 1024
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        diskDir = caches.appendingPathComponent("tunatv-images", isDirectory: true)
        try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
    }

    func image(for url: URL, maxPixelSize: CGFloat) async -> UIImage? {
        let key = "\(url.absoluteString)|\(Int(maxPixelSize))"
        if let cached = memory.object(forKey: key as NSString) { return cached }

        let task = taskForKey(key, url: url, maxPixelSize: maxPixelSize)
        let result = await task.value
        clearTask(forKey: key)
        return result
    }

    // Synchronous helpers so NSLock is never used from an async context.
    private func taskForKey(_ key: String, url: URL, maxPixelSize: CGFloat) -> Task<UIImage?, Never> {
        lock.lock()
        defer { lock.unlock() }
        if let existing = inFlight[key] { return existing }
        let task = Task<UIImage?, Never> { [weak self] in
            guard let self else { return nil }
            return await self.load(url: url, key: key, maxPixelSize: maxPixelSize)
        }
        inFlight[key] = task
        return task
    }

    private func clearTask(forKey key: String) {
        lock.lock()
        inFlight[key] = nil
        lock.unlock()
    }

    /// Stable FNV-1a hash (String.hashValue is randomized per launch).
    private func stableHash(_ string: String) -> String {
        var hash: UInt64 = 1469598103934665603
        for byte in string.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 1099511628211
        }
        return String(hash, radix: 16)
    }

    private func load(url: URL, key: String, maxPixelSize: CGFloat) async -> UIImage? {
        let diskURL = diskDir.appendingPathComponent(stableHash(key))
        if let data = try? Data(contentsOf: diskURL),
           let image = downsample(data: data, maxPixelSize: maxPixelSize) {
            memory.setObject(image, forKey: key as NSString,
                             cost: Int(image.size.width * image.size.height * 4))
            return image
        }
        guard let (data, _) = try? await URLSession.shared.data(from: url),
              let image = downsample(data: data, maxPixelSize: maxPixelSize) else {
            return nil
        }
        try? data.write(to: diskURL, options: .atomic)
        memory.setObject(image, forKey: key as NSString,
                         cost: Int(image.size.width * image.size.height * 4))
        return image
    }

    private func downsample(data: Data, maxPixelSize: CGFloat) -> UIImage? {
        let options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, options as CFDictionary) else {
            return UIImage(data: data)
        }
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) else {
            return UIImage(data: data)
        }
        return UIImage(cgImage: cg)
    }

    func clearDiskCache() {
        try? FileManager.default.removeItem(at: diskDir)
        try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
        memory.removeAllObjects()
    }
}

struct CachedImage: View {
    let url: URL?
    var maxPixelSize: CGFloat = 400
    var contentMode: ContentMode = .fill
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Theme.surface
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: contentMode)
            } else {
                Image(systemName: "photo")
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .task(id: url) {
            guard let url else { image = nil; return }
            image = await ImageCache.shared.image(for: url, maxPixelSize: maxPixelSize)
        }
    }
}

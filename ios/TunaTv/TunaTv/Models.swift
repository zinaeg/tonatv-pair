import Foundation

// MARK: - Credentials (stored only in the device Keychain)

enum AccountKind: String, Codable {
    case xtream
    case m3u
}

struct Credentials: Codable, Equatable {
    var kind: AccountKind = .xtream
    var server: String = ""      // e.g. http://example.com:8080
    var username: String = ""
    var password: String = ""
    var m3uURL: String = ""

    /// Normalized server base without trailing slash or player_api suffix.
    var normalizedServer: String {
        var s = server.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        for suffix in ["/player_api.php", "/get.php"] where s.hasSuffix(suffix) {
            s = String(s.dropLast(suffix.count))
        }
        if !s.isEmpty && !s.contains("://") { s = "http://" + s }
        return s
    }
}

// MARK: - Catalog models

struct Category: Identifiable, Hashable {
    let id: String
    let name: String
}

struct LiveChannel: Identifiable, Hashable {
    let id: Int
    let name: String
    let logoURL: URL?
    let categoryID: String
    let epgChannelID: String?
    /// Direct stream URL for M3U accounts; nil for Xtream (built on demand).
    let directURL: URL?
}

struct Movie: Identifiable, Hashable {
    let id: Int
    let name: String
    let posterURL: URL?
    let categoryID: String
    let rating: Double?
    let containerExtension: String
    let directURL: URL?
}

struct SeriesItem: Identifiable, Hashable {
    let id: Int
    let name: String
    let posterURL: URL?
    let categoryID: String
    let rating: Double?
    let plot: String?
}

struct Episode: Identifiable, Hashable {
    let id: Int               // Xtream episode stream id
    let title: String
    let season: Int
    let number: Int
    let containerExtension: String
    let plot: String?
    let durationSeconds: Int?
    let imageURL: URL?
}

struct SeasonInfo: Identifiable, Hashable {
    let number: Int
    let name: String
    let episodeCount: Int
    var id: Int { number }
}

struct EPGEntry: Identifiable, Hashable {
    let id: String
    let title: String
    let description: String
    let start: Date
    let end: Date
    var isNow: Bool { let n = Date(); return start <= n && n < end }
}

// MARK: - Playback

struct PlaybackRequest: Identifiable {
    let id = UUID()
    var title: String
    var subtitle: String = ""
    var url: URL
    var isLive: Bool = false
    var posterURL: URL?
    /// Stable key for Continue Watching (e.g. "movie:123", "episode:456").
    var resumeKey: String?
    var startPosition: Double = 0
    /// Episode context for next/previous.
    var episodes: [Episode] = []
    var episodeIndex: Int = -1
    var seriesID: Int?
    var seriesName: String?
    var season: Int?
    /// Live context for channel up/down + EPG.
    var channels: [LiveChannel] = []
    var channelIndex: Int = -1
}

// MARK: - Persisted user data

struct ContinueItem: Codable, Identifiable, Hashable {
    var id: String { resumeKey }
    var resumeKey: String
    var title: String
    var subtitle: String
    var posterURLString: String?
    var position: Double
    var duration: Double
    var updatedAt: Date
    // Enough info to rebuild the stream URL without the catalog:
    var kind: String            // "movie" or "episode"
    var streamID: Int
    var containerExtension: String
    var seriesID: Int?
    var seriesName: String?
    var season: Int?
    var episodeNumber: Int?

    var progress: Double {
        guard duration > 0 else { return 0 }
        return min(max(position / duration, 0), 1)
    }
}

// MARK: - Loose JSON helpers (Xtream mixes strings and numbers freely)

enum JSON {
    static func dict(_ data: Data) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
    static func array(_ data: Data) -> [[String: Any]] {
        ((try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]]) ?? []
    }
    static func string(_ value: Any?) -> String? {
        switch value {
        case let s as String: return s.isEmpty ? nil : s
        case let n as NSNumber: return n.stringValue
        default: return nil
        }
    }
    static func int(_ value: Any?) -> Int? {
        switch value {
        case let n as NSNumber: return n.intValue
        case let s as String: return Int(s) ?? Double(s).map { Int($0) }
        default: return nil
        }
    }
    static func double(_ value: Any?) -> Double? {
        switch value {
        case let n as NSNumber: return n.doubleValue
        case let s as String: return Double(s)
        default: return nil
        }
    }
    static func url(_ value: Any?) -> URL? {
        guard let s = string(value)?.trimmingCharacters(in: .whitespaces), !s.isEmpty else { return nil }
        return URL(string: s)
    }
    /// Xtream EPG titles/descriptions are base64-encoded.
    static func base64Text(_ value: Any?) -> String {
        guard let s = string(value) else { return "" }
        if let data = Data(base64Encoded: s), let decoded = String(data: data, encoding: .utf8) {
            return decoded
        }
        return s
    }
}

import Foundation

enum APIError: LocalizedError {
    case badServer
    case badCredentials
    case network(String)
    case empty

    var errorDescription: String? {
        switch self {
        case .badServer:
            return L10n.t("Could not reach the server. Check the server URL.",
                          "مش قادر أوصل للسيرفر. اتأكد من رابط السيرفر.")
        case .badCredentials:
            return L10n.t("Login was rejected. Check the username and password.",
                          "الدخول اترفض. اتأكد من اسم المستخدم وكلمة السر.")
        case .network(let message):
            return message
        case .empty:
            return L10n.t("The server returned no data.", "السيرفر مرجعش بيانات.")
        }
    }
}

/// Xtream Codes client. All parsing happens off the main thread (this type is
/// not main-actor isolated), so catalogs with tens of thousands of items stay
/// smooth. Credentials are held in memory only and never logged.
final class XtreamAPI {
    let credentials: Credentials
    private let session: URLSession

    init(credentials: Credentials) {
        self.credentials = credentials
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 120
        config.httpMaximumConnectionsPerHost = 6
        self.session = URLSession(configuration: config)
    }

    private var base: String { credentials.normalizedServer }

    private func apiURL(action: String?, extra: [String: String] = [:]) -> URL? {
        var components = URLComponents(string: base + "/player_api.php")
        var items = [
            URLQueryItem(name: "username", value: credentials.username),
            URLQueryItem(name: "password", value: credentials.password)
        ]
        if let action { items.append(URLQueryItem(name: "action", value: action)) }
        for (key, value) in extra { items.append(URLQueryItem(name: key, value: value)) }
        components?.queryItems = items
        return components?.url
    }

    private func fetch(_ url: URL?) async throws -> Data {
        guard let url else { throw APIError.badServer }
        do {
            let (data, response) = try await session.data(from: url)
            if let http = response as? HTTPURLResponse, http.statusCode >= 400 {
                throw APIError.network(L10n.t("Server error (\(http.statusCode)).",
                                              "خطأ من السيرفر (\(http.statusCode))."))
            }
            return data
        } catch let error as APIError {
            throw error
        } catch {
            throw APIError.network(error.localizedDescription)
        }
    }

    // MARK: Auth

    struct AccountInfo {
        var status: String?
        var expiryDate: Date?
        var maxConnections: Int?
        var activeConnections: Int?
    }

    func authenticate() async throws -> AccountInfo {
        let data = try await fetch(apiURL(action: nil))
        guard let root = JSON.dict(data),
              let user = root["user_info"] as? [String: Any] else {
            throw APIError.badServer
        }
        let auth = JSON.int(user["auth"]) ?? 0
        guard auth == 1 else { throw APIError.badCredentials }
        var info = AccountInfo()
        info.status = JSON.string(user["status"])
        if let ts = JSON.double(user["exp_date"]), ts > 0 {
            info.expiryDate = Date(timeIntervalSince1970: ts)
        }
        info.maxConnections = JSON.int(user["max_connections"])
        info.activeConnections = JSON.int(user["active_cons"])
        return info
    }

    // MARK: Categories

    private func categories(action: String) async throws -> [Category] {
        let data = try await fetch(apiURL(action: action))
        return JSON.array(data).compactMap { row in
            guard let id = JSON.string(row["category_id"]),
                  let name = JSON.string(row["category_name"]) else { return nil }
            return Category(id: id, name: name)
        }
    }

    func liveCategories() async throws -> [Category] { try await categories(action: "get_live_categories") }
    func vodCategories() async throws -> [Category] { try await categories(action: "get_vod_categories") }
    func seriesCategories() async throws -> [Category] { try await categories(action: "get_series_categories") }

    // MARK: Streams

    func liveChannels() async throws -> [LiveChannel] {
        let data = try await fetch(apiURL(action: "get_live_streams"))
        return JSON.array(data).compactMap { row in
            guard let id = JSON.int(row["stream_id"]),
                  let name = JSON.string(row["name"]) else { return nil }
            return LiveChannel(
                id: id,
                name: name,
                logoURL: JSON.url(row["stream_icon"]),
                categoryID: JSON.string(row["category_id"]) ?? "",
                epgChannelID: JSON.string(row["epg_channel_id"]),
                directURL: nil
            )
        }
    }

    func movies() async throws -> [Movie] {
        let data = try await fetch(apiURL(action: "get_vod_streams"))
        return JSON.array(data).compactMap { row in
            guard let id = JSON.int(row["stream_id"]),
                  let name = JSON.string(row["name"]) else { return nil }
            return Movie(
                id: id,
                name: name,
                posterURL: JSON.url(row["stream_icon"]),
                categoryID: JSON.string(row["category_id"]) ?? "",
                rating: JSON.double(row["rating"]),
                containerExtension: JSON.string(row["container_extension"]) ?? "mp4",
                directURL: nil
            )
        }
    }

    func series() async throws -> [SeriesItem] {
        let data = try await fetch(apiURL(action: "get_series"))
        return JSON.array(data).compactMap { row in
            guard let id = JSON.int(row["series_id"]),
                  let name = JSON.string(row["name"]) else { return nil }
            return SeriesItem(
                id: id,
                name: name,
                posterURL: JSON.url(row["cover"]),
                categoryID: JSON.string(row["category_id"]) ?? "",
                rating: JSON.double(row["rating"]),
                plot: JSON.string(row["plot"])
            )
        }
    }

    // MARK: Detail

    struct MovieDetail {
        var plot: String?
        var genre: String?
        var cast: String?
        var director: String?
        var releaseDate: String?
        var durationSeconds: Int?
        var backdropURL: URL?
        var rating: Double?
    }

    func movieDetail(id: Int) async throws -> MovieDetail {
        let data = try await fetch(apiURL(action: "get_vod_info", extra: ["vod_id": String(id)]))
        guard let root = JSON.dict(data) else { throw APIError.empty }
        let info = root["info"] as? [String: Any] ?? [:]
        var detail = MovieDetail()
        detail.plot = JSON.string(info["plot"]) ?? JSON.string(info["description"])
        detail.genre = JSON.string(info["genre"])
        detail.cast = JSON.string(info["cast"])
        detail.director = JSON.string(info["director"])
        detail.releaseDate = JSON.string(info["releasedate"]) ?? JSON.string(info["release_date"])
        detail.durationSeconds = JSON.int(info["duration_secs"])
        detail.rating = JSON.double(info["rating"])
        if let paths = info["backdrop_path"] as? [Any], let first = paths.first {
            detail.backdropURL = JSON.url(first)
        }
        return detail
    }

    struct SeriesDetail {
        var seasons: [SeasonInfo] = []
        var episodesBySeason: [Int: [Episode]] = [:]
        var plot: String?
        var backdropURL: URL?
    }

    func seriesDetail(id: Int) async throws -> SeriesDetail {
        let data = try await fetch(apiURL(action: "get_series_info", extra: ["series_id": String(id)]))
        guard let root = JSON.dict(data) else { throw APIError.empty }
        var detail = SeriesDetail()
        if let info = root["info"] as? [String: Any] {
            detail.plot = JSON.string(info["plot"])
            if let paths = info["backdrop_path"] as? [Any], let first = paths.first {
                detail.backdropURL = JSON.url(first)
            }
        }
        if let episodes = root["episodes"] as? [String: Any] {
            for (seasonKey, value) in episodes {
                guard let rows = value as? [[String: Any]] else { continue }
                let seasonNumber = Int(seasonKey) ?? 0
                let eps: [Episode] = rows.compactMap { row in
                    guard let epID = JSON.int(row["id"]) else { return nil }
                    let epInfo = row["info"] as? [String: Any] ?? [:]
                    return Episode(
                        id: epID,
                        title: JSON.string(row["title"]) ?? "",
                        season: JSON.int(row["season"]) ?? seasonNumber,
                        number: JSON.int(row["episode_num"]) ?? 0,
                        containerExtension: JSON.string(row["container_extension"]) ?? "mp4",
                        plot: JSON.string(epInfo["plot"]),
                        durationSeconds: JSON.int(epInfo["duration_secs"]),
                        imageURL: JSON.url(epInfo["movie_image"])
                    )
                }.sorted { $0.number < $1.number }
                if !eps.isEmpty { detail.episodesBySeason[seasonNumber] = eps }
            }
        }
        if let seasons = root["seasons"] as? [[String: Any]], !seasons.isEmpty {
            detail.seasons = seasons.compactMap { row in
                guard let number = JSON.int(row["season_number"]) else { return nil }
                let count = JSON.int(row["episode_count"])
                    ?? detail.episodesBySeason[number]?.count ?? 0
                return SeasonInfo(
                    number: number,
                    name: JSON.string(row["name"]) ?? "\(L10n.season) \(number)",
                    episodeCount: count
                )
            }.sorted { $0.number < $1.number }
        } else {
            detail.seasons = detail.episodesBySeason.keys.sorted().map { number in
                SeasonInfo(number: number,
                           name: "\(L10n.season) \(number)",
                           episodeCount: detail.episodesBySeason[number]?.count ?? 0)
            }
        }
        // Keep only seasons that actually have episodes when we have both.
        if !detail.episodesBySeason.isEmpty {
            let withEpisodes = detail.seasons.filter { detail.episodesBySeason[$0.number] != nil }
            if !withEpisodes.isEmpty { detail.seasons = withEpisodes }
        }
        return detail
    }

    // MARK: EPG

    func shortEPG(streamID: Int, limit: Int = 4) async -> [EPGEntry] {
        do {
            let data = try await fetch(apiURL(action: "get_short_epg",
                                              extra: ["stream_id": String(streamID),
                                                      "limit": String(limit)]))
            guard let root = JSON.dict(data),
                  let listings = root["epg_listings"] as? [[String: Any]] else { return [] }
            return listings.compactMap { row in
                guard let startTS = JSON.double(row["start_timestamp"]),
                      let endTS = JSON.double(row["stop_timestamp"]) else { return nil }
                return EPGEntry(
                    id: JSON.string(row["id"]) ?? "\(startTS)",
                    title: JSON.base64Text(row["title"]),
                    description: JSON.base64Text(row["description"]),
                    start: Date(timeIntervalSince1970: startTS),
                    end: Date(timeIntervalSince1970: endTS)
                )
            }.sorted { $0.start < $1.start }
        } catch {
            return []   // EPG is best-effort; absence is not an error.
        }
    }

    // MARK: Stream URLs

    private func encoded(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value
    }

    func liveURL(channelID: Int) -> URL? {
        URL(string: "\(base)/live/\(encoded(credentials.username))/\(encoded(credentials.password))/\(channelID).m3u8")
    }

    func movieURL(id: Int, containerExtension: String) -> URL? {
        URL(string: "\(base)/movie/\(encoded(credentials.username))/\(encoded(credentials.password))/\(id).\(containerExtension)")
    }

    func episodeURL(id: Int, containerExtension: String) -> URL? {
        URL(string: "\(base)/series/\(encoded(credentials.username))/\(encoded(credentials.password))/\(id).\(containerExtension)")
    }
}

// MARK: - M3U fallback

enum M3UParser {
    struct Result {
        var channels: [LiveChannel] = []
        var movies: [Movie] = []
        var liveCategories: [Category] = []
        var vodCategories: [Category] = []
    }

    static func fetchAndParse(urlString: String) async throws -> Result {
        guard let url = URL(string: urlString.trimmingCharacters(in: .whitespaces)) else {
            throw APIError.badServer
        }
        let (data, _) = try await URLSession.shared.data(from: url)
        guard let text = String(data: data, encoding: .utf8) else { throw APIError.empty }
        return parse(text)
    }

    static func parse(_ text: String) -> Result {
        var result = Result()
        var liveCats: [String: Category] = [:]
        var vodCats: [String: Category] = [:]
        var pendingName: String?
        var pendingLogo: URL?
        var pendingGroup = L10n.t("Uncategorized", "بدون تصنيف")
        var nextID = 1

        func categoryID(for group: String, isMovie: Bool) -> String {
            if isMovie {
                if let existing = vodCats[group] { return existing.id }
                let cat = Category(id: "m3u-vod-\(vodCats.count)", name: group)
                vodCats[group] = cat
                return cat.id
            }
            if let existing = liveCats[group] { return existing.id }
            let cat = Category(id: "m3u-live-\(liveCats.count)", name: group)
            liveCats[group] = cat
            return cat.id
        }

        for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("#EXTINF") {
                pendingName = line.split(separator: ",", maxSplits: 1).last.map { String($0).trimmingCharacters(in: .whitespaces) }
                pendingLogo = attribute("tvg-logo", in: line).flatMap { URL(string: $0) }
                pendingGroup = attribute("group-title", in: line) ?? L10n.t("Uncategorized", "بدون تصنيف")
            } else if !line.isEmpty && !line.hasPrefix("#") {
                guard let name = pendingName, let streamURL = URL(string: line) else { continue }
                let lower = line.lowercased()
                let isMovie = lower.contains("/movie/") || lower.contains("/series/")
                    || lower.hasSuffix(".mp4") || lower.hasSuffix(".mkv") || lower.hasSuffix(".avi")
                if isMovie {
                    result.movies.append(Movie(
                        id: nextID, name: name, posterURL: pendingLogo,
                        categoryID: categoryID(for: pendingGroup, isMovie: true),
                        rating: nil,
                        containerExtension: streamURL.pathExtension.isEmpty ? "mp4" : streamURL.pathExtension,
                        directURL: streamURL))
                } else {
                    result.channels.append(LiveChannel(
                        id: nextID, name: name, logoURL: pendingLogo,
                        categoryID: categoryID(for: pendingGroup, isMovie: false),
                        epgChannelID: nil, directURL: streamURL))
                }
                nextID += 1
                pendingName = nil
                pendingLogo = nil
            }
        }
        result.liveCategories = liveCats.values.sorted { $0.name < $1.name }
        result.vodCategories = vodCats.values.sorted { $0.name < $1.name }
        return result
    }

    private static func attribute(_ key: String, in line: String) -> String? {
        guard let range = line.range(of: "\(key)=\"") else { return nil }
        let rest = line[range.upperBound...]
        guard let end = rest.firstIndex(of: "\"") else { return nil }
        let value = String(rest[..<end])
        return value.isEmpty ? nil : value
    }
}

import Foundation
import SwiftUI

@MainActor
final class Store: ObservableObject {
    // Session
    @Published var credentials: Credentials?
    @Published var accountInfo: XtreamAPI.AccountInfo?
    @Published var isConnecting = false
    @Published var connectionError: String?

    // Catalog
    @Published var liveCategories: [Category] = []
    @Published var vodCategories: [Category] = []
    @Published var seriesCategories: [Category] = []
    @Published var channels: [LiveChannel] = []
    @Published var movies: [Movie] = []
    @Published var seriesList: [SeriesItem] = []
    @Published var isLoadingCatalog = false
    @Published var catalogError: String?

    // User data (persisted locally, no credentials inside)
    @Published var favoriteChannelIDs: Set<Int> = []
    @Published var favoriteMovieIDs: Set<Int> = []
    @Published var favoriteSeriesIDs: Set<Int> = []
    @Published var continueItems: [ContinueItem] = []
    @Published var recentChannelIDs: [Int] = []
    @Published var skipIntroSeconds: Double = 85
    /// Learned intro-end position per "seriesID-season".
    @Published var learnedIntroEnds: [String: Double] = [:]

    private(set) var api: XtreamAPI?
    private var epgCache: [Int: [EPGEntry]] = [:]
    private var epgInFlight: Set<Int> = []

    init() {
        loadUserData()
        if let saved = Keychain.loadCredentials() {
            credentials = saved
            api = saved.kind == .xtream ? XtreamAPI(credentials: saved) : nil
            Task { await loadCatalog() }
        }
    }

    var isLoggedIn: Bool { credentials != nil }

    // MARK: Login / logout

    func connect(with newCredentials: Credentials) async {
        isConnecting = true
        connectionError = nil
        defer { isConnecting = false }
        do {
            if newCredentials.kind == .xtream {
                let client = XtreamAPI(credentials: newCredentials)
                accountInfo = try await client.authenticate()
                api = client
            } else {
                // Validate the playlist loads before saving it.
                _ = try await M3UParser.fetchAndParse(urlString: newCredentials.m3uURL)
                api = nil
                accountInfo = nil
            }
            credentials = newCredentials
            Keychain.saveCredentials(newCredentials)
            await loadCatalog()
        } catch {
            connectionError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    func logout() {
        credentials = nil
        api = nil
        accountInfo = nil
        channels = []; movies = []; seriesList = []
        liveCategories = []; vodCategories = []; seriesCategories = []
        epgCache = [:]
        Keychain.clearCredentials()
    }

    // MARK: Catalog loading (parallel, parse off-main in the API layer)

    func loadCatalog() async {
        guard let credentials else { return }
        isLoadingCatalog = true
        catalogError = nil
        defer { isLoadingCatalog = false }
        do {
            if credentials.kind == .m3u {
                let result = try await M3UParser.fetchAndParse(urlString: credentials.m3uURL)
                channels = result.channels
                movies = result.movies
                seriesList = []
                liveCategories = result.liveCategories
                vodCategories = result.vodCategories
                seriesCategories = []
                return
            }
            guard let api else { return }
            async let liveCats = api.liveCategories()
            async let vodCats = api.vodCategories()
            async let seriesCats = api.seriesCategories()
            async let live = api.liveChannels()
            async let vod = api.movies()
            async let ser = api.series()
            liveCategories = try await liveCats
            vodCategories = try await vodCats
            seriesCategories = try await seriesCats
            channels = try await live
            movies = try await vod
            seriesList = try await ser
        } catch {
            catalogError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    // MARK: Filtering / search (background)

    func channels(in categoryID: String?) -> [LiveChannel] {
        guard let categoryID else { return channels }
        return channels.filter { $0.categoryID == categoryID }
    }
    func movies(in categoryID: String?) -> [Movie] {
        guard let categoryID else { return movies }
        return movies.filter { $0.categoryID == categoryID }
    }
    func series(in categoryID: String?) -> [SeriesItem] {
        guard let categoryID else { return seriesList }
        return seriesList.filter { $0.categoryID == categoryID }
    }

    struct SearchResults {
        var channels: [LiveChannel] = []
        var movies: [Movie] = []
        var series: [SeriesItem] = []
        var isEmpty: Bool { channels.isEmpty && movies.isEmpty && series.isEmpty }
    }

    func search(_ query: String) async -> SearchResults {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard q.count >= 2 else { return SearchResults() }
        let allChannels = channels, allMovies = movies, allSeries = seriesList
        return await Task.detached(priority: .userInitiated) {
            var results = SearchResults()
            results.channels = Array(allChannels.lazy.filter { $0.name.lowercased().contains(q) }.prefix(120))
            results.movies = Array(allMovies.lazy.filter { $0.name.lowercased().contains(q) }.prefix(200))
            results.series = Array(allSeries.lazy.filter { $0.name.lowercased().contains(q) }.prefix(200))
            return results
        }.value
    }

    // MARK: Stream URL builders

    func liveURL(for channel: LiveChannel) -> URL? {
        channel.directURL ?? api?.liveURL(channelID: channel.id)
    }
    func movieURL(for movie: Movie) -> URL? {
        movie.directURL ?? api?.movieURL(id: movie.id, containerExtension: movie.containerExtension)
    }
    func episodeURL(for episode: Episode) -> URL? {
        api?.episodeURL(id: episode.id, containerExtension: episode.containerExtension)
    }

    // MARK: EPG (best-effort, cached, deduped)

    func epg(for channelID: Int) async -> [EPGEntry] {
        if let cached = epgCache[channelID] { return cached }
        guard let api, !epgInFlight.contains(channelID) else { return epgCache[channelID] ?? [] }
        epgInFlight.insert(channelID)
        let entries = await api.shortEPG(streamID: channelID)
        epgInFlight.remove(channelID)
        if !entries.isEmpty { epgCache[channelID] = entries }
        return entries
    }

    // MARK: Favorites

    func toggleFavorite(channel: LiveChannel) {
        toggle(&favoriteChannelIDs, channel.id); saveUserData()
    }
    func toggleFavorite(movie: Movie) {
        toggle(&favoriteMovieIDs, movie.id); saveUserData()
    }
    func toggleFavorite(series: SeriesItem) {
        toggle(&favoriteSeriesIDs, series.id); saveUserData()
    }
    private func toggle(_ set: inout Set<Int>, _ id: Int) {
        if set.contains(id) { set.remove(id) } else { set.insert(id) }
    }

    var favoriteChannels: [LiveChannel] { channels.filter { favoriteChannelIDs.contains($0.id) } }
    var favoriteMovies: [Movie] { movies.filter { favoriteMovieIDs.contains($0.id) } }
    var favoriteSeries: [SeriesItem] { seriesList.filter { favoriteSeriesIDs.contains($0.id) } }
    var recentChannels: [LiveChannel] {
        recentChannelIDs.compactMap { id in channels.first { $0.id == id } }
    }

    func noteRecentChannel(_ id: Int) {
        recentChannelIDs.removeAll { $0 == id }
        recentChannelIDs.insert(id, at: 0)
        if recentChannelIDs.count > 30 { recentChannelIDs = Array(recentChannelIDs.prefix(30)) }
        saveUserData()
    }

    // MARK: Continue watching

    func continueItem(forKey key: String) -> ContinueItem? {
        continueItems.first { $0.resumeKey == key }
    }

    func saveProgress(_ item: ContinueItem) {
        continueItems.removeAll { $0.resumeKey == item.resumeKey }
        // Finished (or barely started) items leave the row.
        let finished = item.duration > 0 && item.position / item.duration > 0.95
        if !finished && item.position > 15 {
            continueItems.insert(item, at: 0)
        }
        if continueItems.count > 40 { continueItems = Array(continueItems.prefix(40)) }
        saveUserData()
    }

    func removeContinueItem(_ item: ContinueItem) {
        continueItems.removeAll { $0.resumeKey == item.resumeKey }
        saveUserData()
    }

    // MARK: Skip Intro learning

    func introSkipTarget(seriesID: Int?, season: Int?, currentPosition: Double) -> Double {
        if let seriesID, let season,
           let learned = learnedIntroEnds["\(seriesID)-\(season)"],
           learned > currentPosition {
            return learned
        }
        return currentPosition + skipIntroSeconds
    }

    func learnIntroEnd(seriesID: Int?, season: Int?, position: Double) {
        guard let seriesID, let season else { return }
        learnedIntroEnds["\(seriesID)-\(season)"] = position
        saveUserData()
    }

    // MARK: Persistence (user data only — credentials stay in Keychain)

    private struct UserData: Codable {
        var favoriteChannelIDs: [Int] = []
        var favoriteMovieIDs: [Int] = []
        var favoriteSeriesIDs: [Int] = []
        var continueItems: [ContinueItem] = []
        var recentChannelIDs: [Int] = []
        var skipIntroSeconds: Double = 85
        var learnedIntroEnds: [String: Double] = [:]
    }

    private var userDataURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("tunatv-userdata.json")
    }

    private func loadUserData() {
        guard let data = try? Data(contentsOf: userDataURL),
              let decoded = try? JSONDecoder().decode(UserData.self, from: data) else { return }
        favoriteChannelIDs = Set(decoded.favoriteChannelIDs)
        favoriteMovieIDs = Set(decoded.favoriteMovieIDs)
        favoriteSeriesIDs = Set(decoded.favoriteSeriesIDs)
        continueItems = decoded.continueItems
        recentChannelIDs = decoded.recentChannelIDs
        skipIntroSeconds = decoded.skipIntroSeconds
        learnedIntroEnds = decoded.learnedIntroEnds
    }

    func saveUserData() {
        let data = UserData(
            favoriteChannelIDs: Array(favoriteChannelIDs),
            favoriteMovieIDs: Array(favoriteMovieIDs),
            favoriteSeriesIDs: Array(favoriteSeriesIDs),
            continueItems: continueItems,
            recentChannelIDs: recentChannelIDs,
            skipIntroSeconds: skipIntroSeconds,
            learnedIntroEnds: learnedIntroEnds
        )
        if let encoded = try? JSONEncoder().encode(data) {
            try? encoded.write(to: userDataURL, options: .atomic)
        }
    }
}

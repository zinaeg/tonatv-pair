import SwiftUI

private let posterColumns = [GridItem(.adaptive(minimum: 110, maximum: 170), spacing: 14)]
private let channelColumns = [GridItem(.adaptive(minimum: 160, maximum: 260), spacing: 14)]
private let pageSize = 300

// MARK: - Live TV

struct LiveView: View {
    @EnvironmentObject var store: Store
    @State private var selectedCategoryID: String?
    @State private var visibleCount = pageSize
    @State private var playback: PlaybackRequest?
    @State private var showFavoritesOnly = false

    private var visibleChannels: [LiveChannel] {
        let base = showFavoritesOnly ? store.favoriteChannels
                                     : store.channels(in: selectedCategoryID)
        return Array(base.prefix(visibleCount))
    }
    private var totalCount: Int {
        showFavoritesOnly ? store.favoriteChannels.count
                          : store.channels(in: selectedCategoryID).count
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BackdropView()
                VStack(spacing: 0) {
                    HStack {
                        CategoryChips(categories: store.liveCategories,
                                      selectedID: $selectedCategoryID)
                        Button {
                            showFavoritesOnly.toggle()
                            visibleCount = pageSize
                        } label: {
                            Image(systemName: showFavoritesOnly ? "heart.fill" : "heart")
                                .foregroundStyle(showFavoritesOnly ? Theme.accent : .white)
                                .padding(9)
                                .background(Theme.surfaceStrong, in: Circle())
                        }
                        .padding(.trailing)
                    }
                    if store.isLoadingCatalog && store.channels.isEmpty {
                        ProgressView(L10n.loading).tint(.white)
                            .frame(maxHeight: .infinity)
                    } else if visibleChannels.isEmpty {
                        EmptyStateView()
                    } else {
                        ScrollView {
                            LazyVGrid(columns: channelColumns, spacing: 16) {
                                ForEach(visibleChannels) { channel in
                                    Button { play(channel) } label: {
                                        ChannelCard(channel: channel)
                                    }
                                    .buttonStyle(.plain)
                                    .contextMenu {
                                        Button {
                                            store.toggleFavorite(channel: channel)
                                        } label: {
                                            Label(store.favoriteChannelIDs.contains(channel.id)
                                                  ? L10n.t("Remove from Favorites", "إزالة من المفضلة")
                                                  : L10n.t("Add to Favorites", "أضف للمفضلة"),
                                                  systemImage: "heart")
                                        }
                                    }
                                }
                            }
                            .padding()
                            if visibleCount < totalCount {
                                Button("\(L10n.showMore) (\(totalCount - visibleCount))") {
                                    visibleCount += pageSize
                                }
                                .font(.headline)
                                .foregroundStyle(.white)
                                .padding(.horizontal, 22).padding(.vertical, 11)
                                .background(Theme.accent, in: Capsule())
                                .padding(.bottom, 24)
                            }
                        }
                        .refreshable { await store.loadCatalog() }
                    }
                }
            }
            .navigationTitle(L10n.live)
            .onChange(of: selectedCategoryID) { _ in visibleCount = pageSize }
            .fullScreenCover(item: $playback) { PlayerView(request: $0) }
        }
    }

    private func play(_ channel: LiveChannel) {
        guard let url = store.liveURL(for: channel) else { return }
        store.noteRecentChannel(channel.id)
        let list = showFavoritesOnly ? store.favoriteChannels
                                     : store.channels(in: selectedCategoryID)
        playback = PlaybackRequest(title: channel.name, url: url, isLive: true,
                                   posterURL: channel.logoURL, channels: list,
                                   channelIndex: list.firstIndex(of: channel) ?? -1)
    }
}

// MARK: - Movies

struct MoviesView: View {
    @EnvironmentObject var store: Store
    @State private var selectedCategoryID: String?
    @State private var visibleCount = pageSize
    @State private var showFavoritesOnly = false

    private var allInCategory: [Movie] {
        showFavoritesOnly ? store.favoriteMovies : store.movies(in: selectedCategoryID)
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BackdropView()
                VStack(spacing: 0) {
                    HStack {
                        CategoryChips(categories: store.vodCategories,
                                      selectedID: $selectedCategoryID)
                        favoritesToggle
                    }
                    if store.isLoadingCatalog && store.movies.isEmpty {
                        ProgressView(L10n.loading).tint(.white).frame(maxHeight: .infinity)
                    } else if allInCategory.isEmpty {
                        EmptyStateView()
                    } else {
                        ScrollView {
                            LazyVGrid(columns: posterColumns, spacing: 16) {
                                ForEach(Array(allInCategory.prefix(visibleCount))) { movie in
                                    NavigationLink(value: movie) {
                                        PosterCard(title: movie.name, posterURL: movie.posterURL,
                                                   rating: movie.rating,
                                                   isFavorite: store.favoriteMovieIDs.contains(movie.id))
                                    }
                                    .buttonStyle(.plain)
                                    .contextMenu {
                                        Button { store.toggleFavorite(movie: movie) } label: {
                                            Label(L10n.favorites, systemImage: "heart")
                                        }
                                    }
                                }
                            }
                            .padding()
                            showMoreButton(total: allInCategory.count)
                        }
                        .refreshable { await store.loadCatalog() }
                    }
                }
            }
            .navigationTitle(L10n.movies)
            .navigationDestination(for: Movie.self) { MovieDetailView(movie: $0) }
            .onChange(of: selectedCategoryID) { _ in visibleCount = pageSize }
        }
    }

    private var favoritesToggle: some View {
        Button {
            showFavoritesOnly.toggle()
            visibleCount = pageSize
        } label: {
            Image(systemName: showFavoritesOnly ? "heart.fill" : "heart")
                .foregroundStyle(showFavoritesOnly ? Theme.accent : .white)
                .padding(9)
                .background(Theme.surfaceStrong, in: Circle())
        }
        .padding(.trailing)
    }

    @ViewBuilder
    private func showMoreButton(total: Int) -> some View {
        if visibleCount < total {
            Button("\(L10n.showMore) (\(total - visibleCount))") {
                visibleCount += pageSize
            }
            .font(.headline).foregroundStyle(.white)
            .padding(.horizontal, 22).padding(.vertical, 11)
            .background(Theme.accent, in: Capsule())
            .padding(.bottom, 24)
        }
    }
}

// MARK: - Series

struct SeriesView: View {
    @EnvironmentObject var store: Store
    @State private var selectedCategoryID: String?
    @State private var visibleCount = pageSize
    @State private var showFavoritesOnly = false

    private var allInCategory: [SeriesItem] {
        showFavoritesOnly ? store.favoriteSeries : store.series(in: selectedCategoryID)
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BackdropView()
                VStack(spacing: 0) {
                    HStack {
                        CategoryChips(categories: store.seriesCategories,
                                      selectedID: $selectedCategoryID)
                        Button {
                            showFavoritesOnly.toggle()
                            visibleCount = pageSize
                        } label: {
                            Image(systemName: showFavoritesOnly ? "heart.fill" : "heart")
                                .foregroundStyle(showFavoritesOnly ? Theme.accent : .white)
                                .padding(9)
                                .background(Theme.surfaceStrong, in: Circle())
                        }
                        .padding(.trailing)
                    }
                    if store.isLoadingCatalog && store.seriesList.isEmpty {
                        ProgressView(L10n.loading).tint(.white).frame(maxHeight: .infinity)
                    } else if allInCategory.isEmpty {
                        EmptyStateView(message: store.credentials?.kind == .m3u
                            ? L10n.t("Series need an Xtream Codes login.",
                                     "المسلسلات محتاجة دخول Xtream Codes.")
                            : L10n.noResults)
                    } else {
                        ScrollView {
                            LazyVGrid(columns: posterColumns, spacing: 16) {
                                ForEach(Array(allInCategory.prefix(visibleCount))) { item in
                                    NavigationLink(value: item) {
                                        PosterCard(title: item.name, posterURL: item.posterURL,
                                                   rating: item.rating,
                                                   isFavorite: store.favoriteSeriesIDs.contains(item.id))
                                    }
                                    .buttonStyle(.plain)
                                    .contextMenu {
                                        Button { store.toggleFavorite(series: item) } label: {
                                            Label(L10n.favorites, systemImage: "heart")
                                        }
                                    }
                                }
                            }
                            .padding()
                            if visibleCount < allInCategory.count {
                                Button("\(L10n.showMore) (\(allInCategory.count - visibleCount))") {
                                    visibleCount += pageSize
                                }
                                .font(.headline).foregroundStyle(.white)
                                .padding(.horizontal, 22).padding(.vertical, 11)
                                .background(Theme.accent, in: Capsule())
                                .padding(.bottom, 24)
                            }
                        }
                        .refreshable { await store.loadCatalog() }
                    }
                }
            }
            .navigationTitle(L10n.series)
            .navigationDestination(for: SeriesItem.self) { SeriesDetailView(series: $0) }
            .onChange(of: selectedCategoryID) { _ in visibleCount = pageSize }
        }
    }
}

// MARK: - Search

struct SearchView: View {
    @EnvironmentObject var store: Store
    @State private var query = ""
    @State private var results = Store.SearchResults()
    @State private var isSearching = false
    @State private var playback: PlaybackRequest?

    var body: some View {
        NavigationStack {
            ZStack {
                BackdropView()
                if query.trimmingCharacters(in: .whitespaces).count < 2 {
                    EmptyStateView(message: L10n.searchPrompt)
                } else if isSearching && results.isEmpty {
                    ProgressView(L10n.loading).tint(.white)
                } else if results.isEmpty {
                    EmptyStateView(message: L10n.t("No matches for “\(query)”.",
                                                   "مفيش نتائج لـ «\(query)»."))
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 24) {
                            if !results.channels.isEmpty {
                                SectionHeader(title: "\(L10n.live) (\(results.channels.count))")
                                LazyVGrid(columns: channelColumns, spacing: 16) {
                                    ForEach(results.channels) { channel in
                                        Button { play(channel) } label: {
                                            ChannelCard(channel: channel)
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(.horizontal)
                            }
                            if !results.movies.isEmpty {
                                SectionHeader(title: "\(L10n.movies) (\(results.movies.count))")
                                LazyVGrid(columns: posterColumns, spacing: 16) {
                                    ForEach(results.movies) { movie in
                                        NavigationLink(value: movie) {
                                            PosterCard(title: movie.name, posterURL: movie.posterURL,
                                                       rating: movie.rating,
                                                       isFavorite: store.favoriteMovieIDs.contains(movie.id))
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(.horizontal)
                            }
                            if !results.series.isEmpty {
                                SectionHeader(title: "\(L10n.series) (\(results.series.count))")
                                LazyVGrid(columns: posterColumns, spacing: 16) {
                                    ForEach(results.series) { item in
                                        NavigationLink(value: item) {
                                            PosterCard(title: item.name, posterURL: item.posterURL,
                                                       rating: item.rating,
                                                       isFavorite: store.favoriteSeriesIDs.contains(item.id))
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(.horizontal)
                            }
                        }
                        .padding(.vertical)
                    }
                }
            }
            .navigationTitle(L10n.search)
            .searchable(text: $query, prompt: L10n.searchPrompt)
            .navigationDestination(for: Movie.self) { MovieDetailView(movie: $0) }
            .navigationDestination(for: SeriesItem.self) { SeriesDetailView(series: $0) }
            .fullScreenCover(item: $playback) { PlayerView(request: $0) }
            .task(id: query) {
                // Debounce, then filter off the main thread.
                try? await Task.sleep(nanoseconds: 300_000_000)
                guard !Task.isCancelled else { return }
                isSearching = true
                results = await store.search(query)
                isSearching = false
            }
        }
    }

    private func play(_ channel: LiveChannel) {
        guard let url = store.liveURL(for: channel) else { return }
        store.noteRecentChannel(channel.id)
        playback = PlaybackRequest(title: channel.name, url: url, isLive: true,
                                   posterURL: channel.logoURL,
                                   channels: results.channels,
                                   channelIndex: results.channels.firstIndex(of: channel) ?? -1)
    }
}

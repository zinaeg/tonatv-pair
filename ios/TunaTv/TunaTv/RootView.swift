import SwiftUI

struct RootView: View {
    @EnvironmentObject var store: Store

    var body: some View {
        if store.isLoggedIn {
            TabView {
                HomeView()
                    .tabItem { Label(L10n.home, systemImage: "house.fill") }
                LiveView()
                    .tabItem { Label(L10n.live, systemImage: "tv.fill") }
                MoviesView()
                    .tabItem { Label(L10n.movies, systemImage: "film.fill") }
                SeriesView()
                    .tabItem { Label(L10n.series, systemImage: "play.rectangle.on.rectangle.fill") }
                SearchView()
                    .tabItem { Label(L10n.search, systemImage: "magnifyingglass") }
                SettingsView()
                    .tabItem { Label(L10n.settings, systemImage: "gearshape.fill") }
            }
            .tint(Theme.accent)
        } else {
            LoginView()
        }
    }
}

// MARK: - Home

struct HomeView: View {
    @EnvironmentObject var store: Store
    @State private var playback: PlaybackRequest?

    var body: some View {
        NavigationStack {
            ZStack {
                BackdropView()
                ScrollView {
                    VStack(alignment: .leading, spacing: 26) {
                        header
                        if store.isLoadingCatalog && store.channels.isEmpty {
                            ProgressView(L10n.loading)
                                .tint(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.top, 60)
                        }
                        if let error = store.catalogError {
                            Text(error)
                                .font(.footnote)
                                .foregroundStyle(.red.opacity(0.9))
                                .padding(.horizontal)
                        }
                        if !store.continueItems.isEmpty {
                            continueSection
                        }
                        if !store.recentChannels.isEmpty {
                            channelRow(title: L10n.recentChannels, channels: store.recentChannels)
                        }
                        if !store.favoriteChannels.isEmpty {
                            channelRow(title: "\(L10n.favorites) · \(L10n.live)",
                                       channels: store.favoriteChannels)
                        }
                        if !store.favoriteMovies.isEmpty {
                            movieRow(title: "\(L10n.favorites) · \(L10n.movies)",
                                     movies: store.favoriteMovies)
                        }
                        if !store.favoriteSeries.isEmpty {
                            seriesRow(title: "\(L10n.favorites) · \(L10n.series)",
                                      series: store.favoriteSeries)
                        }
                        if store.continueItems.isEmpty && store.recentChannels.isEmpty
                            && store.favoriteChannels.isEmpty && !store.isLoadingCatalog {
                            EmptyStateView(message: L10n.t(
                                "Pick a channel, movie, or series to start watching.",
                                "اختار قناة أو فيلم أو مسلسل وابدأ المشاهدة."))
                                .frame(height: 320)
                        }
                    }
                    .padding(.vertical)
                }
                .refreshable { await store.loadCatalog() }
            }
            .navigationDestination(for: Movie.self) { MovieDetailView(movie: $0) }
            .navigationDestination(for: SeriesItem.self) { SeriesDetailView(series: $0) }
            .fullScreenCover(item: $playback) { PlayerView(request: $0) }
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Image("Logo").resizable().scaledToFit().frame(width: 52, height: 52)
            VStack(alignment: .leading, spacing: 2) {
                Text("TunaTv").font(.title2.bold()).foregroundStyle(.white)
                Text("\(store.channels.count) \(L10n.live) · \(store.movies.count) \(L10n.movies) · \(store.seriesList.count) \(L10n.series)")
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            Spacer()
        }
        .padding(.horizontal)
    }

    private var continueSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: L10n.continueWatching)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 14) {
                    ForEach(store.continueItems) { item in
                        Button { resume(item) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                ZStack(alignment: .bottom) {
                                    CachedImage(url: item.posterURLString.flatMap(URL.init(string:)),
                                                maxPixelSize: 420)
                                        .frame(width: 210, height: 118)
                                        .clipShape(RoundedRectangle(cornerRadius: 10))
                                    ProgressView(value: item.progress)
                                        .tint(Theme.accent)
                                        .padding(.horizontal, 8).padding(.bottom, 8)
                                    Image(systemName: "play.circle.fill")
                                        .font(.largeTitle)
                                        .foregroundStyle(.white.opacity(0.92))
                                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                                }
                                Text(item.title)
                                    .font(.caption.bold()).foregroundStyle(.white).lineLimit(1)
                                Text(item.subtitle)
                                    .font(.caption2).foregroundStyle(Theme.textSecondary).lineLimit(1)
                            }
                            .frame(width: 210, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .contextMenu {
                            Button(role: .destructive) {
                                store.removeContinueItem(item)
                            } label: {
                                Label(L10n.t("Remove", "إزالة"), systemImage: "trash")
                            }
                        }
                    }
                }
                .padding(.horizontal)
            }
        }
    }

    private func resume(_ item: ContinueItem) {
        let url: URL?
        if item.kind == "movie" {
            url = store.api?.movieURL(id: item.streamID, containerExtension: item.containerExtension)
        } else {
            url = store.api?.episodeURL(id: item.streamID, containerExtension: item.containerExtension)
        }
        guard let url else { return }
        playback = PlaybackRequest(
            title: item.title, subtitle: item.subtitle, url: url,
            posterURL: item.posterURLString.flatMap(URL.init(string:)),
            resumeKey: item.resumeKey, startPosition: item.position,
            seriesID: item.seriesID, seriesName: item.seriesName, season: item.season)
    }

    private func channelRow(title: String, channels: [LiveChannel]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: title)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 14) {
                    ForEach(channels) { channel in
                        Button { play(channel, in: channels) } label: {
                            ChannelCard(channel: channel).frame(width: 190)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal)
            }
        }
    }

    private func movieRow(title: String, movies: [Movie]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: title)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 14) {
                    ForEach(movies) { movie in
                        NavigationLink(value: movie) {
                            PosterCard(title: movie.name, posterURL: movie.posterURL,
                                       rating: movie.rating, isFavorite: true)
                                .frame(width: 120)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal)
            }
        }
    }

    private func seriesRow(title: String, series: [SeriesItem]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeader(title: title)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 14) {
                    ForEach(series) { item in
                        NavigationLink(value: item) {
                            PosterCard(title: item.name, posterURL: item.posterURL,
                                       rating: item.rating, isFavorite: true)
                                .frame(width: 120)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal)
            }
        }
    }

    private func play(_ channel: LiveChannel, in list: [LiveChannel]) {
        guard let url = store.liveURL(for: channel) else { return }
        store.noteRecentChannel(channel.id)
        playback = PlaybackRequest(title: channel.name, url: url, isLive: true,
                                   posterURL: channel.logoURL,
                                   channels: list,
                                   channelIndex: list.firstIndex(of: channel) ?? -1)
    }
}

// MARK: - Settings

struct SettingsView: View {
    @EnvironmentObject var store: Store
    @State private var showLogoutConfirm = false
    @State private var updateInfo: (version: String, url: URL)? = nil

    var body: some View {
        NavigationStack {
            ZStack {
                BackdropView()
                Form {
                    Section(L10n.account) {
                        if let credentials = store.credentials {
                            LabeledContent(L10n.t("Type", "النوع"),
                                           value: credentials.kind == .xtream ? "Xtream Codes" : "M3U")
                            if credentials.kind == .xtream {
                                LabeledContent(L10n.server, value: credentials.normalizedServer)
                                LabeledContent(L10n.username, value: credentials.username)
                            }
                        }
                        if let info = store.accountInfo {
                            if let status = info.status {
                                LabeledContent(L10n.t("Status", "الحالة"), value: status)
                            }
                            if let expiry = info.expiryDate {
                                LabeledContent(L10n.t("Expires", "ينتهي في"),
                                               value: expiry.formatted(date: .abbreviated, time: .omitted))
                            }
                            if let max = info.maxConnections {
                                LabeledContent(L10n.t("Connections", "الاتصالات"),
                                               value: "\(info.activeConnections ?? 0) / \(max)")
                            }
                        }
                        Button(L10n.t("Reload Catalog", "إعادة تحميل المحتوى")) {
                            Task { await store.loadCatalog() }
                        }
                    }

                    Section(L10n.t("Playback", "التشغيل")) {
                        Stepper(value: $store.skipIntroSeconds, in: 10...180, step: 5) {
                            Text("\(L10n.skipIntro): \(Int(store.skipIntroSeconds))s")
                        }
                        .onChange(of: store.skipIntroSeconds) { _ in store.saveUserData() }
                        Text(L10n.t("TunaTv also learns each series' intro end from your skips.",
                                    "TunaTv بيتعلم كمان نهاية مقدمة كل مسلسل من تخطياتك."))
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                    }

                    Section(L10n.t("Storage", "التخزين")) {
                        Button(L10n.t("Clear Image Cache", "مسح كاش الصور")) {
                            ImageCache.shared.clearDiskCache()
                        }
                    }

                    if let updateInfo {
                        Section(L10n.t("Update available", "فيه تحديث جديد")) {
                            Text(L10n.t("TunaTv \(updateInfo.version) is out. iOS does not allow sideloaded apps to update themselves, so download the new IPA and install it with Sideloadly like the first time — your login stays.",
                                        "نسخة TunaTv \(updateInfo.version) نزلت. الآيفون مش بيسمح للتطبيقات المثبتة من بره تحدّث نفسها، فنزّل الـIPA الجديد وثبّته بـSideloadly زي أول مرة — بيانات دخولك هتفضل."))
                                .font(.caption)
                            Link(L10n.t("Download update", "نزّل التحديث"), destination: updateInfo.url)
                        }
                    }

                    Section {
                        Button(L10n.logout, role: .destructive) { showLogoutConfirm = true }
                    }

                    Section {
                        HStack(spacing: 10) {
                            Image("Logo").resizable().scaledToFit().frame(width: 40, height: 40)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("TunaTv 1.0")
                                Text(L10n.t("Player for your own subscription. No channels are bundled.", "مشغل لاشتراكك الخاص. لا توجد قنوات مدمجة."))
                            }
                            .font(.caption)
                                .foregroundStyle(Theme.textSecondary)
                        }
                    }
                }
                .scrollContentBackground(.hidden)
            }
            .navigationTitle(L10n.settings)
            .task { await checkForUpdate() }
            .confirmationDialog(L10n.logout, isPresented: $showLogoutConfirm) {
                Button(L10n.logout, role: .destructive) { store.logout() }
                Button(L10n.t("Cancel", "إلغاء"), role: .cancel) {}
            }
        }
    }
}


// MARK: - Update notice (iOS cannot self-update sideloaded apps)

extension SettingsView {
    func checkForUpdate() async {
        // Public manifest next to the Windows one; contains only
        // {version, url, notes}. Apple does not let an unsigned/sideloaded
        // app replace itself, so the most we can do is notify + link.
        guard let manifestURL = URL(string: "https://zinaeg.github.io/tonatv-pair/ios-version.json") else { return }
        do {
            let (data, _) = try await URLSession.shared.data(from: manifestURL)
            guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let version = obj["version"] as? String,
                  let urlString = obj["url"] as? String,
                  let url = URL(string: urlString),
                  url.scheme == "https", url.host == "github.com" else { return }
            let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
            if version.compare(current, options: .numeric) == .orderedDescending {
                updateInfo = (version, url)
            }
        } catch {
            // Silent: update check must never bother the user.
        }
    }
}

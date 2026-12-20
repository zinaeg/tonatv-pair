import SwiftUI

// MARK: - Movie detail

struct MovieDetailView: View {
    @EnvironmentObject var store: Store
    let movie: Movie
    @State private var detail: XtreamAPI.MovieDetail?
    @State private var playback: PlaybackRequest?

    private var resumeItem: ContinueItem? { store.continueItem(forKey: "movie:\(movie.id)") }

    var body: some View {
        ZStack {
            BackdropView()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    CachedImage(url: detail?.backdropURL ?? movie.posterURL, maxPixelSize: 900)
                        .aspectRatio(16.0 / 9.0, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.corner))
                        .overlay(alignment: .bottomLeading) {
                            Text(movie.name)
                                .font(.title.bold())
                                .foregroundStyle(.white)
                                .shadow(radius: 6)
                                .padding()
                        }
                    metaLine
                    HStack(spacing: 12) {
                        if let resumeItem {
                            playButton(title: "\(L10n.resume) \(formatTime(resumeItem.position))",
                                       position: resumeItem.position)
                            Button { play(position: 0) } label: {
                                Text(L10n.restart)
                                    .font(.subheadline.bold()).foregroundStyle(.white)
                                    .padding(.horizontal, 16).padding(.vertical, 11)
                                    .background(Theme.surfaceStrong, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        } else {
                            playButton(title: L10n.play, position: 0)
                        }
                        FavoriteButton(isFavorite: store.favoriteMovieIDs.contains(movie.id)) {
                            store.toggleFavorite(movie: movie)
                        }
                    }
                    if let plot = detail?.plot, !plot.isEmpty {
                        Text(plot).foregroundStyle(Theme.textPrimary)
                    }
                    if let cast = detail?.cast, !cast.isEmpty {
                        labeled(L10n.t("Cast", "بطولة"), cast)
                    }
                    if let director = detail?.director, !director.isEmpty {
                        labeled(L10n.t("Director", "إخراج"), director)
                    }
                }
                .padding()
            }
        }
        .navigationTitle(movie.name)
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(item: $playback) { PlayerView(request: $0) }
        .task {
            if let api = store.api {
                detail = try? await api.movieDetail(id: movie.id)
            }
        }
    }

    private var metaLine: some View {
        HStack(spacing: 12) {
            if let rating = detail?.rating ?? movie.rating, rating > 0 {
                Text(String(format: "★ %.1f", rating)).foregroundStyle(Theme.gold)
            }
            if let genre = detail?.genre { Text(genre) }
            if let date = detail?.releaseDate { Text(String(date.prefix(4))) }
            if let duration = detail?.durationSeconds, duration > 0 {
                Text(formatTime(Double(duration)))
            }
            Text(movie.containerExtension.uppercased())
                .font(.caption.bold())
                .padding(.horizontal, 7).padding(.vertical, 3)
                .background(Theme.surfaceStrong, in: Capsule())
        }
        .font(.subheadline)
        .foregroundStyle(Theme.textSecondary)
    }

    private func playButton(title: String, position: Double) -> some View {
        Button { play(position: position) } label: {
            Label(title, systemImage: "play.fill")
                .font(.headline).foregroundStyle(.white)
                .padding(.horizontal, 24).padding(.vertical, 12)
                .background(Theme.accent, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private func labeled(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption.bold()).foregroundStyle(Theme.textSecondary)
            Text(value).foregroundStyle(Theme.textPrimary)
        }
    }

    private func play(position: Double) {
        guard let url = store.movieURL(for: movie) else { return }
        playback = PlaybackRequest(
            title: movie.name, url: url, posterURL: movie.posterURL,
            resumeKey: "movie:\(movie.id)", startPosition: position)
    }
}

// MARK: - Series detail

struct SeriesDetailView: View {
    @EnvironmentObject var store: Store
    let series: SeriesItem
    @State private var detail: XtreamAPI.SeriesDetail?
    @State private var selectedSeason: Int?
    @State private var isLoading = true
    @State private var playback: PlaybackRequest?

    private var episodes: [Episode] {
        guard let detail, let season = selectedSeason else { return [] }
        return detail.episodesBySeason[season] ?? []
    }

    var body: some View {
        ZStack {
            BackdropView()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    CachedImage(url: detail?.backdropURL ?? series.posterURL, maxPixelSize: 900)
                        .aspectRatio(16.0 / 9.0, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: Theme.corner))
                        .overlay(alignment: .bottomLeading) {
                            Text(series.name)
                                .font(.title.bold())
                                .foregroundStyle(.white)
                                .shadow(radius: 6)
                                .padding()
                        }
                    HStack(spacing: 12) {
                        if let rating = series.rating, rating > 0 {
                            Text(String(format: "★ %.1f", rating))
                                .foregroundStyle(Theme.gold)
                        }
                        FavoriteButton(isFavorite: store.favoriteSeriesIDs.contains(series.id)) {
                            store.toggleFavorite(series: series)
                        }
                    }
                    if let plot = detail?.plot ?? series.plot, !plot.isEmpty {
                        Text(plot).foregroundStyle(Theme.textPrimary)
                    }

                    if isLoading {
                        ProgressView(L10n.loading).tint(.white)
                            .frame(maxWidth: .infinity).padding(.top, 30)
                    } else if let detail, !detail.seasons.isEmpty {
                        seasonPicker(detail.seasons)
                        ForEach(Array(episodes.enumerated()), id: \.element.id) { index, episode in
                            episodeRow(episode, index: index)
                        }
                    } else {
                        EmptyStateView(message: L10n.t("No episodes returned by the server.",
                                                       "السيرفر مرجعش حلقات."))
                            .frame(height: 220)
                    }
                }
                .padding()
            }
        }
        .navigationTitle(series.name)
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(item: $playback) { PlayerView(request: $0) }
        .task {
            if let api = store.api {
                detail = try? await api.seriesDetail(id: series.id)
                selectedSeason = detail?.seasons.first?.number
            }
            isLoading = false
        }
    }

    private func seasonPicker(_ seasons: [SeasonInfo]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(seasons) { season in
                    let selected = selectedSeason == season.number
                    Button { selectedSeason = season.number } label: {
                        Text("\(season.name) · \(season.episodeCount) \(L10n.episodes)")
                            .font(.subheadline.weight(selected ? .bold : .regular))
                            .foregroundStyle(selected ? .white : Theme.textPrimary)
                            .padding(.horizontal, 14).padding(.vertical, 8)
                            .background(selected ? Theme.accent : Theme.surfaceStrong,
                                        in: Capsule())
                            .overlay(Capsule().stroke(Theme.stroke, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 4)
        }
    }

    private func episodeRow(_ episode: Episode, index: Int) -> some View {
        let resume = store.continueItem(forKey: "episode:\(episode.id)")
        return Button { play(episode, index: index, position: resume?.position ?? 0) } label: {
            HStack(spacing: 14) {
                ZStack {
                    CachedImage(url: episode.imageURL ?? series.posterURL, maxPixelSize: 320)
                        .frame(width: 128, height: 72)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    Image(systemName: "play.circle.fill")
                        .font(.title2)
                        .foregroundStyle(.white.opacity(0.92))
                    if let resume {
                        ProgressView(value: resume.progress)
                            .tint(Theme.accent)
                            .padding(.horizontal, 6)
                            .frame(maxHeight: .infinity, alignment: .bottom)
                            .padding(.bottom, 5)
                    }
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(episode.number). \(episode.title)")
                        .font(.subheadline.bold())
                        .foregroundStyle(.white)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    HStack(spacing: 8) {
                        if let duration = episode.durationSeconds, duration > 0 {
                            Text(formatTime(Double(duration)))
                        }
                        if let resume {
                            Text("\(L10n.resume) \(formatTime(resume.position))")
                                .foregroundStyle(Theme.accent)
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
                    if let plot = episode.plot, !plot.isEmpty {
                        Text(plot)
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer()
            }
            .padding(10)
            .glassCard()
        }
        .buttonStyle(.plain)
    }

    private func play(_ episode: Episode, index: Int, position: Double) {
        guard let url = store.episodeURL(for: episode) else { return }
        playback = PlaybackRequest(
            title: series.name,
            subtitle: "\(L10n.season) \(episode.season) · \(L10n.episode) \(episode.number)",
            url: url, posterURL: episode.imageURL ?? series.posterURL,
            resumeKey: "episode:\(episode.id)", startPosition: position,
            episodes: episodes, episodeIndex: index,
            seriesID: series.id, seriesName: series.name, season: episode.season)
    }
}

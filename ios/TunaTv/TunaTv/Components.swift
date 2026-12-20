import SwiftUI

/// Rotating dark cinematic backdrop (original T11 artwork) with a scrim.
struct BackdropView: View {
    @State private var index = Int.random(in: 0..<4)
    private let timer = Timer.publish(every: 30, on: .main, in: .common).autoconnect()

    var body: some View {
        ZStack {
            Theme.background
            if let path = Bundle.main.path(forResource: "backdrop-\(index)", ofType: "jpg"),
               let image = UIImage(contentsOfFile: path) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .opacity(0.55)
                    .id(index)
                    .transition(.opacity)
            }
            LinearGradient(colors: [.black.opacity(0.25), .black.opacity(0.78)],
                           startPoint: .top, endPoint: .bottom)
        }
        .ignoresSafeArea()
        .onReceive(timer) { _ in
            withAnimation(.easeInOut(duration: 1.2)) { index = (index + 1) % 4 }
        }
    }
}

struct PosterCard: View {
    let title: String
    let posterURL: URL?
    var rating: Double?
    var isFavorite: Bool = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ZStack(alignment: .topTrailing) {
                CachedImage(url: posterURL, maxPixelSize: 360)
                    .aspectRatio(2.0 / 3.0, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.stroke, lineWidth: 1))
                if isFavorite {
                    Image(systemName: "heart.fill")
                        .font(.caption)
                        .foregroundStyle(Theme.accent)
                        .padding(6)
                        .background(.black.opacity(0.55), in: Circle())
                        .padding(6)
                }
                if let rating, rating > 0 {
                    Text(String(format: "★ %.1f", rating))
                        .font(.caption2.bold())
                        .foregroundStyle(Theme.gold)
                        .padding(.horizontal, 6).padding(.vertical, 3)
                        .background(.black.opacity(0.6), in: Capsule())
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                        .padding(6)
                }
            }
            Text(title)
                .font(.caption)
                .foregroundStyle(Theme.textPrimary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
        }
    }
}

struct ChannelCard: View {
    @EnvironmentObject var store: Store
    let channel: LiveChannel
    @State private var nowTitle: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ZStack(alignment: .topLeading) {
                CachedImage(url: channel.logoURL, maxPixelSize: 320, contentMode: .fit)
                    .aspectRatio(16.0 / 9.0, contentMode: .fit)
                    .padding(10)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.stroke, lineWidth: 1))
                Text(L10n.liveBadge)
                    .font(.caption2.bold())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Theme.accent, in: Capsule())
                    .padding(6)
                if store.favoriteChannelIDs.contains(channel.id) {
                    Image(systemName: "heart.fill")
                        .font(.caption)
                        .foregroundStyle(Theme.accent)
                        .padding(6)
                        .frame(maxWidth: .infinity, alignment: .topTrailing)
                }
            }
            Text(channel.name)
                .font(.caption)
                .foregroundStyle(Theme.textPrimary)
                .lineLimit(1)
            if let nowTitle {
                Text(nowTitle)
                    .font(.caption2)
                    .foregroundStyle(Theme.textSecondary)
                    .lineLimit(1)
            }
        }
        .task(id: channel.id) {
            // Best-effort now/next; silently absent when the server has no EPG.
            let entries = await store.epg(for: channel.id)
            if let current = entries.first(where: { $0.isNow }) {
                nowTitle = "\(L10n.now): \(current.title)"
            }
        }
    }
}

struct CategoryChips: View {
    let categories: [Category]
    @Binding var selectedID: String?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(title: L10n.all, id: nil)
                ForEach(categories) { category in
                    chip(title: category.name, id: category.id)
                }
            }
            .padding(.horizontal)
            .padding(.vertical, 8)
        }
    }

    private func chip(title: String, id: String?) -> some View {
        let selected = selectedID == id
        return Button {
            selectedID = id
        } label: {
            Text(title)
                .font(.subheadline.weight(selected ? .bold : .regular))
                .foregroundStyle(selected ? .white : Theme.textPrimary)
                .padding(.horizontal, 14).padding(.vertical, 7)
                .background(selected ? Theme.accent : Theme.surfaceStrong, in: Capsule())
                .overlay(Capsule().stroke(Theme.stroke, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}

struct SectionHeader: View {
    let title: String
    var body: some View {
        Text(title)
            .font(.title3.bold())
            .foregroundStyle(Theme.textPrimary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal)
    }
}

struct EmptyStateView: View {
    var message: String = L10n.noResults
    var body: some View {
        VStack(spacing: 10) {
            Image("Logo")
                .resizable().scaledToFit()
                .frame(width: 90, height: 90)
                .opacity(0.7)
            Text(message)
                .foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding()
    }
}

struct FavoriteButton: View {
    let isFavorite: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Label(isFavorite ? L10n.t("In Favorites", "في المفضلة")
                             : L10n.t("Add to Favorites", "أضف للمفضلة"),
                  systemImage: isFavorite ? "heart.fill" : "heart")
                .font(.subheadline.bold())
                .foregroundStyle(.white)
                .padding(.horizontal, 16).padding(.vertical, 10)
                .background(Theme.surfaceStrong, in: Capsule())
                .overlay(Capsule().stroke(Theme.stroke, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}

func formatTime(_ seconds: Double) -> String {
    guard seconds.isFinite, seconds >= 0 else { return "0:00" }
    let total = Int(seconds)
    let h = total / 3600, m = (total % 3600) / 60, s = total % 60
    if h > 0 { return String(format: "%d:%02d:%02d", h, m, s) }
    return String(format: "%d:%02d", m, s)
}

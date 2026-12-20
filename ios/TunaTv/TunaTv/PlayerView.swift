import SwiftUI
import AVFoundation
import AVKit
import Combine

// MARK: - Player controller

@MainActor
final class PlayerController: ObservableObject {
    @Published var isPlaying = false
    @Published var currentTime: Double = 0
    @Published var duration: Double = 0
    @Published var isBuffering = true
    @Published var errorMessage: String?

    let player = AVPlayer()
    var onEnded: (() -> Void)?
    private var timeObserver: Any?
    private var cancellables: Set<AnyCancellable> = []
    private var currentURL: URL?

    init() {
        player.automaticallyWaitsToMinimizeStalling = true
        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main
        ) { [weak self] time in
            guard let self else { return }
            Task { @MainActor in
                self.currentTime = time.seconds.isFinite ? time.seconds : 0
                if let item = self.player.currentItem {
                    let d = item.duration.seconds
                    self.duration = d.isFinite ? d : 0
                }
            }
        }
        player.publisher(for: \.timeControlStatus)
            .sink { [weak self] status in
                Task { @MainActor in
                    self?.isPlaying = status == .playing
                    self?.isBuffering = status == .waitingToPlayAtSpecifiedRate
                }
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime)
            .sink { [weak self] note in
                guard let self, (note.object as? AVPlayerItem) === self.player.currentItem else { return }
                Task { @MainActor in self.onEnded?() }
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .AVPlayerItemFailedToPlayToEndTime)
            .sink { [weak self] note in
                guard let self, (note.object as? AVPlayerItem) === self.player.currentItem else { return }
                Task { @MainActor in self.reportError() }
            }
            .store(in: &cancellables)
    }

    func load(url: URL, startPosition: Double) {
        currentURL = url
        errorMessage = nil
        currentTime = startPosition
        duration = 0
        isBuffering = true
        let item = AVPlayerItem(url: url)
        item.publisher(for: \.status)
            .sink { [weak self] status in
                guard status == .failed else { return }
                Task { @MainActor in self?.reportError() }
            }
            .store(in: &cancellables)
        player.replaceCurrentItem(with: item)
        if startPosition > 1 {
            player.seek(to: CMTime(seconds: startPosition, preferredTimescale: 600),
                        toleranceBefore: .zero, toleranceAfter: .zero)
        }
        player.play()
    }

    private func reportError() {
        let ext = currentURL?.pathExtension.lowercased() ?? ""
        if ["mkv", "avi", "wmv", "flv", "divx"].contains(ext) {
            errorMessage = L10n.t(
                "This file is \(ext.uppercased()), which iPhone/iPad cannot play directly. Try another copy (MP4/HLS) if your provider offers one.",
                "الملف ده \(ext.uppercased()) والآيفون/الآيباد مش بيقدر يشغله مباشرة. جرّب نسخة تانية (MP4/HLS) لو مزودك بيقدمها.")
        } else {
            errorMessage = L10n.t(
                "Playback failed. The stream may be offline, or your connection limit is reached.",
                "التشغيل فشل. ممكن البث واقف، أو وصلت لحد الاتصالات بتاعك.")
        }
        isBuffering = false
    }

    func togglePlayPause() {
        if isPlaying { player.pause() } else { player.play() }
    }

    func seek(to seconds: Double) {
        let target = max(0, duration > 0 ? min(seconds, duration) : seconds)
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600),
                    toleranceBefore: CMTime(seconds: 1, preferredTimescale: 600),
                    toleranceAfter: CMTime(seconds: 1, preferredTimescale: 600))
        currentTime = target
    }

    func seek(by delta: Double) { seek(to: currentTime + delta) }

    func stop() {
        player.pause()
        player.replaceCurrentItem(with: nil)
    }

    deinit {
        if let timeObserver { player.removeTimeObserver(timeObserver) }
    }
}

// MARK: - AVPlayerLayer host

struct PlayerLayerView: UIViewRepresentable {
    let player: AVPlayer
    func makeUIView(context: Context) -> PlayerUIView { PlayerUIView(player: player) }
    func updateUIView(_ uiView: PlayerUIView, context: Context) {}

    final class PlayerUIView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        init(player: AVPlayer) {
            super.init(frame: .zero)
            backgroundColor = .black
            (layer as? AVPlayerLayer)?.player = player
            (layer as? AVPlayerLayer)?.videoGravity = .resizeAspect
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    }
}

struct AirPlayButton: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView {
        let view = AVRoutePickerView()
        view.tintColor = .white
        view.activeTintColor = .systemRed
        return view
    }
    func updateUIView(_ uiView: AVRoutePickerView, context: Context) {}
}

// MARK: - Player screen

struct PlayerView: View {
    @EnvironmentObject var store: Store
    @Environment(\.dismiss) private var dismiss
    @StateObject private var controller = PlayerController()
    @State private var request: PlaybackRequest
    @State private var showControls = true
    @State private var isScrubbing = false
    @State private var scrubValue: Double = 0
    @State private var epg: [EPGEntry] = []
    @State private var lastSavedAt: Double = 0
    @State private var hideTask: Task<Void, Never>?

    init(request: PlaybackRequest) {
        _request = State(initialValue: request)
    }

    private var hasPrevious: Bool {
        request.isLive ? request.channelIndex > 0 : request.episodeIndex > 0
    }
    private var hasNext: Bool {
        request.isLive
            ? (request.channelIndex >= 0 && request.channelIndex < request.channels.count - 1)
            : (request.episodeIndex >= 0 && request.episodeIndex < request.episodes.count - 1)
    }
    private var showSkipIntro: Bool {
        !request.isLive && controller.currentTime < 240
            && (controller.duration == 0 || controller.duration > 300)
            && controller.errorMessage == nil
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            PlayerLayerView(player: controller.player)
                .ignoresSafeArea()
                .onTapGesture { toggleControls() }

            if controller.isBuffering && controller.errorMessage == nil {
                ProgressView().tint(.white).scaleEffect(1.4)
            }

            if let error = controller.errorMessage {
                VStack(spacing: 14) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.largeTitle).foregroundStyle(Theme.gold)
                    Text(error)
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                    Button(L10n.t("Retry", "حاول تاني")) {
                        controller.load(url: request.url, startPosition: controller.currentTime)
                    }
                    .font(.headline).foregroundStyle(.white)
                    .padding(.horizontal, 22).padding(.vertical, 10)
                    .background(Theme.accent, in: Capsule())
                    Button(L10n.t("Close", "إغلاق")) { dismiss() }
                        .foregroundStyle(Theme.textSecondary)
                }
                .padding(28)
                .glassCard()
                .padding()
            } else if showControls {
                controlsOverlay
                    .transition(.opacity)
            }

            if showSkipIntro && showControls {
                VStack {
                    Spacer()
                    HStack {
                        Spacer()
                        Button(action: skipIntro) {
                            Label(L10n.skipIntro, systemImage: "forward.end.fill")
                                .font(.headline).foregroundStyle(.white)
                                .padding(.horizontal, 20).padding(.vertical, 12)
                                .background(.black.opacity(0.65), in: Capsule())
                                .overlay(Capsule().stroke(.white.opacity(0.5), lineWidth: 1))
                        }
                        .padding(.trailing, 22)
                        .padding(.bottom, request.isLive ? 40 : 108)
                    }
                }
            }
        }
        .statusBarHidden(!showControls)
        .onAppear {
            controller.onEnded = { advanceAfterEnd() }
            controller.load(url: request.url, startPosition: request.startPosition)
            loadEPG()
            scheduleHide()
        }
        .onDisappear {
            saveProgress()
            controller.stop()
            hideTask?.cancel()
        }
        .onChange(of: controller.currentTime) { time in
            if !request.isLive && abs(time - lastSavedAt) >= 5 {
                lastSavedAt = time
                saveProgress()
            }
        }
    }

    // MARK: Controls

    private var controlsOverlay: some View {
        VStack {
            HStack(alignment: .top, spacing: 14) {
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.headline).foregroundStyle(.white)
                        .padding(11)
                        .background(.black.opacity(0.5), in: Circle())
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(request.title)
                        .font(.headline).foregroundStyle(.white).lineLimit(1)
                    if !request.subtitle.isEmpty {
                        Text(request.subtitle)
                            .font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(1)
                    }
                    if request.isLive, let current = epg.first(where: { $0.isNow }) {
                        Text("\(L10n.now): \(current.title)")
                            .font(.caption).foregroundStyle(Theme.gold).lineLimit(1)
                        if let next = epg.first(where: { $0.start > Date() }) {
                            Text("\(L10n.next): \(next.title)")
                                .font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(1)
                        }
                    }
                }
                Spacer()
                if request.isLive {
                    Text(L10n.liveBadge)
                        .font(.caption.bold()).foregroundStyle(.white)
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(Theme.accent, in: Capsule())
                }
                AirPlayButton().frame(width: 38, height: 38)
            }
            .padding()

            Spacer()

            HStack(spacing: 44) {
                Button { step(-1) } label: {
                    Image(systemName: "backward.end.fill")
                        .font(.title).foregroundStyle(hasPrevious ? .white : .white.opacity(0.3))
                }
                .disabled(!hasPrevious)
                if !request.isLive {
                    Button { controller.seek(by: -10); scheduleHide() } label: {
                        Image(systemName: "gobackward.10").font(.title).foregroundStyle(.white)
                    }
                }
                Button { controller.togglePlayPause(); scheduleHide() } label: {
                    Image(systemName: controller.isPlaying ? "pause.circle.fill" : "play.circle.fill")
                        .font(.system(size: 72)).foregroundStyle(.white)
                        .shadow(radius: 8)
                }
                if !request.isLive {
                    Button { controller.seek(by: 10); scheduleHide() } label: {
                        Image(systemName: "goforward.10").font(.title).foregroundStyle(.white)
                    }
                }
                Button { step(1) } label: {
                    Image(systemName: "forward.end.fill")
                        .font(.title).foregroundStyle(hasNext ? .white : .white.opacity(0.3))
                }
                .disabled(!hasNext)
            }

            Spacer()

            if !request.isLive {
                VStack(spacing: 4) {
                    Slider(
                        value: Binding(
                            get: { min(isScrubbing ? scrubValue : controller.currentTime,
                                       max(controller.duration, 1)) },
                            set: { scrubValue = $0 }
                        ),
                        in: 0...max(controller.duration, 1),
                        onEditingChanged: { editing in
                            isScrubbing = editing
                            if editing {
                                scrubValue = controller.currentTime
                                hideTask?.cancel()
                            } else {
                                controller.seek(to: scrubValue)
                                scheduleHide()
                            }
                        }
                    )
                    .tint(Theme.accent)
                    HStack {
                        Text(formatTime(isScrubbing ? scrubValue : controller.currentTime))
                        Spacer()
                        if controller.duration > 0 {
                            Text("-\(formatTime(controller.duration - controller.currentTime))")
                        }
                    }
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.white.opacity(0.85))
                }
                .padding(.horizontal)
                .padding(.bottom, 26)
            }
        }
        .background(
            LinearGradient(colors: [.black.opacity(0.55), .clear, .clear, .black.opacity(0.55)],
                           startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
                .allowsHitTesting(false)
        )
    }

    // MARK: Actions

    private func toggleControls() {
        withAnimation(.easeInOut(duration: 0.2)) { showControls.toggle() }
        if showControls { scheduleHide() }
    }

    private func scheduleHide() {
        hideTask?.cancel()
        hideTask = Task {
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.25)) { showControls = false }
        }
    }

    private func skipIntro() {
        let target = store.introSkipTarget(seriesID: request.seriesID,
                                           season: request.season,
                                           currentPosition: controller.currentTime)
        controller.seek(to: target)
        store.learnIntroEnd(seriesID: request.seriesID, season: request.season, position: target)
        scheduleHide()
    }

    private func step(_ delta: Int) {
        saveProgress()
        if request.isLive {
            let index = request.channelIndex + delta
            guard request.channels.indices.contains(index) else { return }
            let channel = request.channels[index]
            guard let url = store.liveURL(for: channel) else { return }
            request.channelIndex = index
            request.title = channel.name
            request.subtitle = ""
            request.url = url
            request.posterURL = channel.logoURL
            store.noteRecentChannel(channel.id)
            controller.load(url: url, startPosition: 0)
            loadEPG()
        } else {
            let index = request.episodeIndex + delta
            guard request.episodes.indices.contains(index) else { return }
            let episode = request.episodes[index]
            guard let url = store.episodeURL(for: episode) else { return }
            request.episodeIndex = index
            request.subtitle = "\(L10n.season) \(episode.season) · \(L10n.episode) \(episode.number)"
            request.url = url
            request.resumeKey = "episode:\(episode.id)"
            request.season = episode.season
            request.posterURL = episode.imageURL ?? request.posterURL
            let resume = store.continueItem(forKey: "episode:\(episode.id)")?.position ?? 0
            controller.load(url: url, startPosition: resume)
        }
        scheduleHide()
    }

    private func advanceAfterEnd() {
        saveProgress()
        if hasNext && !request.isLive {
            step(1)
        } else {
            dismiss()
        }
    }

    private func loadEPG() {
        epg = []
        guard request.isLive, request.channels.indices.contains(request.channelIndex) else { return }
        let channelID = request.channels[request.channelIndex].id
        Task { epg = await store.epg(for: channelID) }
    }

    private func saveProgress() {
        guard !request.isLive, let key = request.resumeKey else { return }
        let parts = key.split(separator: ":")
        guard parts.count == 2, let streamID = Int(parts[1]) else { return }
        let item = ContinueItem(
            resumeKey: key,
            title: request.title,
            subtitle: request.subtitle,
            posterURLString: request.posterURL?.absoluteString,
            position: controller.currentTime,
            duration: controller.duration,
            updatedAt: Date(),
            kind: String(parts[0]),
            streamID: streamID,
            containerExtension: request.url.pathExtension.isEmpty ? "mp4" : request.url.pathExtension,
            seriesID: request.seriesID,
            seriesName: request.seriesName,
            season: request.season,
            episodeNumber: request.episodeIndex >= 0 && request.episodes.indices.contains(request.episodeIndex)
                ? request.episodes[request.episodeIndex].number : nil
        )
        store.saveProgress(item)
    }
}

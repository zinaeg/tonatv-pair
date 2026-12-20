import SwiftUI
import AVFoundation

@main
struct TunaTvApp: App {
    @StateObject private var store = Store()

    init() {
        // Allow playback audio to continue in the background / with silent switch on.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .preferredColorScheme(.dark)
        }
    }
}

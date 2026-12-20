import SwiftUI

/// Dark cinematic theme matching the Android T11 look: near-black background,
/// transparent glass surfaces, crimson accent.
enum Theme {
    static let background = Color(red: 0.043, green: 0.043, blue: 0.063)   // #0B0B10
    static let surface = Color.white.opacity(0.06)
    static let surfaceStrong = Color.white.opacity(0.10)
    static let stroke = Color.white.opacity(0.12)
    static let accent = Color(red: 0.898, green: 0.110, blue: 0.161)       // crimson
    static let gold = Color(red: 0.851, green: 0.643, blue: 0.255)
    static let textPrimary = Color.white
    static let textSecondary = Color.white.opacity(0.65)
    static let corner: CGFloat = 14
}

struct GlassCard: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: Theme.corner))
            .overlay(RoundedRectangle(cornerRadius: Theme.corner).stroke(Theme.stroke, lineWidth: 1))
    }
}

extension View {
    func glassCard() -> some View { modifier(GlassCard()) }
}

/// Tiny bilingual string table. Follows the system language; English is the
/// default label set (same as the Android app), Arabic used when the device
/// language is Arabic. Layouts use leading/trailing so RTL mirrors correctly.
enum L10n {
    static var isArabic: Bool {
        Locale.preferredLanguages.first?.hasPrefix("ar") ?? false
    }
    static func t(_ en: String, _ ar: String) -> String { isArabic ? ar : en }

    static var home: String { t("Home", "الرئيسية") }
    static var live: String { t("Live TV", "بث مباشر") }
    static var movies: String { t("Movies", "أفلام") }
    static var series: String { t("Series", "مسلسلات") }
    static var search: String { t("Search", "بحث") }
    static var settings: String { t("Settings", "الإعدادات") }
    static var favorites: String { t("Favorites", "المفضلة") }
    static var continueWatching: String { t("Continue Watching", "أكمل المشاهدة") }
    static var recentChannels: String { t("Recent Channels", "قنوات شاهدتها مؤخراً") }
    static var all: String { t("All", "الكل") }
    static var play: String { t("Play", "تشغيل") }
    static var resume: String { t("Resume", "استئناف") }
    static var restart: String { t("Start Over", "من البداية") }
    static var skipIntro: String { t("Skip Intro", "تخطي المقدمة") }
    static var nextEpisode: String { t("Next Episode", "الحلقة التالية") }
    static var previousEpisode: String { t("Previous Episode", "الحلقة السابقة") }
    static var season: String { t("Season", "الموسم") }
    static var episode: String { t("Episode", "الحلقة") }
    static var episodes: String { t("episodes", "حلقة") }
    static var connect: String { t("Connect", "اتصال") }
    static var server: String { t("Server URL", "رابط السيرفر") }
    static var username: String { t("Username", "اسم المستخدم") }
    static var password: String { t("Password", "كلمة السر") }
    static var logout: String { t("Log Out", "تسجيل الخروج") }
    static var account: String { t("Account", "الحساب") }
    static var loading: String { t("Loading…", "جارٍ التحميل…") }
    static var noResults: String { t("Nothing here yet", "لا يوجد شيء هنا بعد") }
    static var searchPrompt: String { t("Search channels, movies, series", "ابحث عن قناة أو فيلم أو مسلسل") }
    static var showMore: String { t("Show More", "عرض المزيد") }
    static var now: String { t("Now", "الآن") }
    static var next: String { t("Next", "التالي") }
    static var liveBadge: String { t("LIVE", "مباشر") }
}

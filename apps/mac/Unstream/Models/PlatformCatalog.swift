import Foundation

// MARK: - Platform display metadata
//
// The app's copy of api/shared/platform-registry.ts, which is the source of truth: names, colors
// and payouts must match it (apps/web/tests/unit/platform-registry-copies.test.ts checks the
// payouts). The icons are SF Symbols, since the registry's emoji don't suit native UI; a platform
// with its own logo in BrandIcons.swift (`platformLogos`) draws that instead.

/// Configuration for a platform's display properties
struct PlatformConfig {
    let name: String
    let icon: String
    let color: String
    let searchOnly: Bool
    let artistPayoutPercent: String?

    init(name: String, icon: String, color: String, searchOnly: Bool, artistPayoutPercent: String? = nil) {
        self.name = name
        self.icon = icon
        self.color = color
        self.searchOnly = searchOnly
        self.artistPayoutPercent = artistPayoutPercent
    }
}

/// All known platform configurations, keyed by sourceId
let platformCatalog: [String: PlatformConfig] = [
    // Music platforms
    "bandcamp": PlatformConfig(name: "Bandcamp", icon: "music.note", color: "#1DA0C3", searchOnly: false, artistPayoutPercent: "80-85%"),
    "mirlo": PlatformConfig(name: "Mirlo", icon: "bird", color: "#BE3455", searchOnly: false, artistPayoutPercent: "86-90%"),
    "bandwagon": PlatformConfig(name: "Bandwagon", icon: "car", color: "#FF6B35", searchOnly: false),
    "faircamp": PlatformConfig(name: "Faircamp", icon: "tent", color: "#2D5A27", searchOnly: false, artistPayoutPercent: "90-97%"),
    "qobuz": PlatformConfig(name: "Qobuz", icon: "hifispeaker", color: "#4169E1", searchOnly: false, artistPayoutPercent: "~70%"),
    // Range, not a flat 85%: 15% fee with a 20p minimum (https://jam.coop/docs/about),
    // so cheap releases pay out less. See api/shared/platform-registry.ts.
    "jamcoop": PlatformConfig(name: "Jam.coop", icon: "guitars", color: "#D97706", searchOnly: false, artistPayoutPercent: "82-85%"),
    "beatport": PlatformConfig(name: "Beatport", icon: "slider.vertical.3", color: "#01FF95", searchOnly: false, artistPayoutPercent: "55-70%"),
    "even": PlatformConfig(name: "EVEN", icon: "music.mic", color: "#000000", searchOnly: false, artistPayoutPercent: "~80%"),
    "audius": PlatformConfig(name: "Audius", icon: "headphones", color: "#CC0FE0", searchOnly: false, artistPayoutPercent: "~90%"),
    "acidnation": PlatformConfig(name: "Acid Nation", icon: "flask", color: "#0049FF", searchOnly: false, artistPayoutPercent: "100%"),
    "freegal": PlatformConfig(name: "Freegal", icon: "building.columns", color: "#00A651", searchOnly: false),
    "hoopla": PlatformConfig(name: "Hoopla", icon: "books.vertical", color: "#E31837", searchOnly: false),
    "patreon": PlatformConfig(name: "Patreon", icon: "heart", color: "#FF424D", searchOnly: false, artistPayoutPercent: "86-90%"),
    "liberapay": PlatformConfig(name: "Liberapay", icon: "hands.clap", color: "#F6C915", searchOnly: false, artistPayoutPercent: "~97%"),
    // Profile-link-only patronage options (UNS-217): no payout figure — see platform-registry.ts.
    "venmo": PlatformConfig(name: "Venmo", icon: "dollarsign", color: "#3D95CE", searchOnly: false),
    "paypal": PlatformConfig(name: "PayPal", icon: "p.circle", color: "#0070BA", searchOnly: false),
    "cashapp": PlatformConfig(name: "Cash App", icon: "dollarsign.circle", color: "#00C244", searchOnly: false),
    "steady": PlatformConfig(name: "Steady", icon: "heart.circle", color: "#954FCF", searchOnly: false),
    "tipeee": PlatformConfig(name: "Tipeee", icon: "gift", color: "#D84556", searchOnly: false),
    // The artist's own shop, also a profile link only.
    "bigcartel": PlatformConfig(name: "Big Cartel", icon: "cart", color: "#222222", searchOnly: false),
    // Search-only platforms
    "ampwall": PlatformConfig(name: "Ampwall", icon: "waveform", color: "#1E1E24", searchOnly: true, artistPayoutPercent: "92-95%"),
    "subvert": PlatformConfig(name: "Subvert", icon: "globe", color: "#D9DBDD", searchOnly: true, artistPayoutPercent: "97%"),
    "kofi": PlatformConfig(name: "Ko-fi", icon: "cup.and.saucer", color: "#29ABE0", searchOnly: true, artistPayoutPercent: "92-97%"),
    "buymeacoffee": PlatformConfig(name: "Buy Me a Coffee", icon: "cup.and.saucer", color: "#FFDD00", searchOnly: true, artistPayoutPercent: "~92%"),
    // Official
    "officialsite": PlatformConfig(name: "Official Site", icon: "star", color: "#71717A", searchOnly: false),
    "discogs": PlatformConfig(name: "Discogs", icon: "opticaldisc", color: "#333333", searchOnly: false),
    "wikipedia": PlatformConfig(name: "Wikipedia", icon: "book", color: "#636466", searchOnly: false),
    // Social platforms
    "instagram": PlatformConfig(name: "Instagram", icon: "camera", color: "#E4405F", searchOnly: false),
    "facebook": PlatformConfig(name: "Facebook", icon: "person.2", color: "#1877F2", searchOnly: false),
    "tiktok": PlatformConfig(name: "TikTok", icon: "music.note", color: "#E0E0E0", searchOnly: false),
    "youtube": PlatformConfig(name: "YouTube", icon: "play.rectangle.fill", color: "#FF0000", searchOnly: false),
    "threads": PlatformConfig(name: "Threads", icon: "at", color: "#E0E0E0", searchOnly: false),
    "bluesky": PlatformConfig(name: "Bluesky", icon: "cloud", color: "#0085FF", searchOnly: false),
    "mastodon": PlatformConfig(name: "Mastodon", icon: "bubble.left.and.bubble.right", color: "#6364FF", searchOnly: false),
    "peertube": PlatformConfig(name: "PeerTube", icon: "play.circle", color: "#F1680D", searchOnly: false),
    "newsletter": PlatformConfig(name: "Newsletter", icon: "envelope", color: "#666666", searchOnly: false),
    // Fallback for artist-added custom links (other, other_*)
    "other": PlatformConfig(name: "Link", icon: "globe", color: "#888888", searchOnly: false),
]

/// Social platform IDs for filtering
// Newsletter is official (UNS-221), not social; bandwagon is marketplace (UNS-222).
let socialPlatformIds: Set<String> = ["instagram", "facebook", "tiktok", "youtube", "threads", "bluesky", "mastodon", "peertube"]

/// Marketplace platform IDs — storefronts where fans can directly buy/support
let marketplacePlatformIds: Set<String> = ["bandcamp", "mirlo", "ampwall", "subvert", "qobuz", "beatport", "even", "audius", "acidnation", "jamcoop", "discogs", "bandwagon", "bigcartel"]

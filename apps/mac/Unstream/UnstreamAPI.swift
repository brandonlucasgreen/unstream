import Foundation

/// How strictly the API matches the query against artist names.
/// `exact` is for lookups where the query IS the artist's name (now-playing
/// detection, saved-artist refresh) — partial matches would be other artists.
/// `fuzzy` is for the human-typed search field, where "argent" should be able
/// to find "The Argent Grub".
enum SearchMode: String {
    case exact
    case fuzzy
}

actor UnstreamAPI {
    private let baseURL = "https://unstream.stream/api"
    private let session: URLSession

    // Cache for recent searches
    private var cache: [String: (results: [ArtistResult], timestamp: Date)] = [:]
    private let cacheDuration: TimeInterval = 300 // 5 minutes

    init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 10
        self.session = URLSession(configuration: config)
    }

    func searchArtist(_ name: String, mode: SearchMode = .exact) async throws -> (results: [ArtistResult], hasPendingEnrichment: Bool) {
        let query = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return ([], false) }

        // Check cache first. Keyed by mode too: the fuzzy result set for a name is
        // a superset and must not answer an exact (detection) lookup.
        let cacheKey = "\(mode.rawValue):\(query.lowercased())"
        if let cached = cache[cacheKey],
           Date().timeIntervalSince(cached.timestamp) < cacheDuration {
            return (cached.results, false) // Already enriched if cached
        }

        guard let encodedQuery = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "\(baseURL)/search/sources?query=\(encodedQuery)&mode=\(mode.rawValue)") else {
            throw APIError.invalidURL
        }

        let (data, response) = try await session.data(from: url)

        guard let httpResponse = response as? HTTPURLResponse,
              (200...299).contains(httpResponse.statusCode) else {
            throw APIError.requestFailed
        }

        let searchResponse = try JSONDecoder().decode(SearchResponse.self, from: data)

        return (searchResponse.results, searchResponse.hasPendingEnrichment ?? false)
    }

    func fetchMusicBrainzData(_ query: String) async throws -> MusicBrainzResponse? {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        guard let encodedQuery = trimmed.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "\(baseURL)/search/musicbrainz?query=\(encodedQuery)") else {
            return nil
        }

        do {
            let (data, response) = try await session.data(from: url)

            guard let httpResponse = response as? HTTPURLResponse,
                  (200...299).contains(httpResponse.statusCode) else {
                return nil
            }

            return try JSONDecoder().decode(MusicBrainzResponse.self, from: data)
        } catch {
            print("[UnstreamAPI] MusicBrainz fetch failed: \(error)")
            return nil
        }
    }

    func fetchArtistDirectory() async throws -> [IndieArtist] {
        guard let url = URL(string: "\(baseURL)/artist-directory") else {
            throw APIError.invalidURL
        }

        let (data, response) = try await session.data(from: url)

        guard let httpResponse = response as? HTTPURLResponse,
              (200...299).contains(httpResponse.statusCode) else {
            throw APIError.requestFailed
        }

        struct DirectoryResponse: Decodable {
            let artists: [IndieArtist]?
        }

        let decoded = try JSONDecoder().decode(DirectoryResponse.self, from: data)
        return decoded.artists ?? []
    }

    /// Normalize string for comparison by removing all non-alphanumeric characters
    private func normalizeForComparison(_ str: String) -> String {
        return str.lowercased().filter { $0.isLetter || $0.isNumber }
    }

    // MARK: - Same-name identity
    //
    // Mirrors api/shared/bandcamp-identity.ts (backend and web) and
    // apps/extension/lib/bandcamp-identity.js; BandcampIdentityTests pins the same cases.
    // Honeycrush (Brooklyn) and Honey Crush (Orlando) normalize to the same name, so the name
    // alone grafted Brooklyn's site, socials and bio onto Orlando's card. Only a shared link or
    // release title says two same-name artists are one.

    /// The subdomain of a `*.bandcamp.com` URL, or nil for anything else (custom domains included).
    static func bandcampSubdomain(of urlString: String?) -> String? {
        guard let urlString, let host = URL(string: urlString)?.host?.lowercased(),
              host.hasSuffix(".bandcamp.com") else { return nil }
        let subdomain = String(host.dropLast(".bandcamp.com".count))
        return subdomain.isEmpty ? nil : subdomain
    }

    /// Both sides name a Bandcamp subdomain and they differ. Absence is not conflict.
    static func bandcampSubdomainConflicts(_ mbSubdomain: String?, _ resultUrl: String?) -> Bool {
        guard let mb = mbSubdomain?.lowercased(), !mb.isEmpty,
              let probed = bandcampSubdomain(of: resultUrl) else { return false }
        return mb != probed
    }

    /// What one side of a same-name comparison can be checked on.
    struct IdentityEvidence {
        var urls: [String?]
        var releaseTitles: [String?]
    }

    /// Whether two same-name artists are the same artist. A shared name is never enough on its
    /// own (Brandon, 2026-11-30): they must share at least one link or one release title, and two
    /// different Bandcamp accounts veto the match even then. Honeycrush (Brooklyn) vs Honey Crush
    /// (Orlando), and the three Paracosms, are the cases behind it.
    static func sameArtistByEvidence(_ name: String, _ a: IdentityEvidence, _ b: IdentityEvidence) -> Bool {
        let accountsA = Set(a.urls.compactMap { bandcampSubdomain(of: $0) })
        let accountsB = Set(b.urls.compactMap { bandcampSubdomain(of: $0) })
        if !accountsA.isEmpty && !accountsB.isEmpty && accountsA.isDisjoint(with: accountsB) { return false }

        let linksB = Set(b.urls.compactMap { profileKey($0) })
        if a.urls.contains(where: { profileKey($0).map(linksB.contains) ?? false }) { return true }

        let nameKey = titleKey(name)
        let titlesB = Set(b.releaseTitles.flatMap { titleVariants(titleKey($0), nameKey) })
        return a.releaseTitles.contains { titleVariants(titleKey($0), nameKey).contains(where: titlesB.contains) }
    }

    /// A result's evidence: its links, its Bandcamp sidebar's links, its platforms' release titles.
    static func cardEvidence(_ result: ArtistResult) -> IdentityEvidence {
        IdentityEvidence(
            urls: result.platforms.flatMap { [$0.url] + ($0.bandLinks ?? []).map(Optional.some) },
            releaseTitles: result.platforms.flatMap { ($0.allReleaseTitles ?? []).map(Optional.some) + [$0.latestRelease?.title] }
        )
    }

    /// MusicBrainz's evidence: every link it names, its claimed Bandcamp account (even retired), its titles.
    static func musicBrainzEvidence(_ mb: MusicBrainzResponse) -> IdentityEvidence {
        var urls: [String?] = [mb.bandcampSubdomain.map { "https://\($0).bandcamp.com/" }, mb.officialUrl, mb.discogsUrl, mb.wikipediaUrl]
        urls += (mb.platformUrls ?? []).map(Optional.some)
        urls += (mb.socialLinks ?? []).map { Optional.some($0.url) }
        urls += (mb.relationUrls ?? []).map(Optional.some)
        return IdentityEvidence(urls: urls, releaseTitles: (mb.releaseTitles ?? []).map(Optional.some))
    }

    /// A link reduced to the page it names; nil for search links and Buy Me a Coffee's directory.
    private static func profileKey(_ urlString: String?) -> String? {
        guard let urlString, let components = URLComponents(string: urlString),
              let host = components.host?.lowercased(), !host.isEmpty else { return nil }
        if components.percentEncodedQuery != nil { return nil }
        let bareHost = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        let path = components.percentEncodedPath
        if bareHost == "buymeacoffee.com" && path.hasPrefix("/explore") { return nil }
        if let subdomain = bandcampSubdomain(of: urlString) { return "bandcamp:\(subdomain)" }
        var trimmed = path.lowercased()
        while trimmed.hasSuffix("/") { trimmed.removeLast() }
        return bareHost + trimmed
    }

    private static func titleKey(_ title: String?) -> String {
        let scalars = (title ?? "").decomposedStringWithCompatibilityMapping.unicodeScalars.filter { scalar in
            switch scalar.properties.generalCategory {
            case .nonspacingMark, .spacingMark, .enclosingMark: return false
            default: return true
            }
        }
        return String(String.UnicodeScalarView(scalars)).lowercased().unicodeScalars.filter { scalar in
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .decimalNumber, .letterNumber, .otherNumber: return true
            default: return false
            }
        }.reduce(into: "") { $0.unicodeScalars.append($1) }
    }

    private static let genericTitles: Set<String> = [
        "demo", "demos", "untitled", "single", "singles", "ep", "lp", "live", "intro", "outro", "st",
        "selftitled", "unreleased", "bsides", "rarities", "covers", "remixes", "compilation", "mixtape",
        "instrumentals", "acoustic", "home", "love",
    ]

    private static func isTellingTitle(_ key: String, _ nameKey: String) -> Bool {
        key.count >= 3 && key != nameKey && !genericTitles.contains(key) && !key.allSatisfy { ("0"..."9").contains($0) }
    }

    // Bandcamp writes a release's format into its title ("Salt & Sugar - EP"), MusicBrainz doesn't.
    private static let formatSuffixes = ["deluxeedition", "remastered", "remaster", "deluxe", "single", "ep", "lp"]

    private static func titleVariants(_ key: String, _ nameKey: String) -> [String] {
        var variants = [key]
        for suffix in formatSuffixes where key.hasSuffix(suffix) && key.count - suffix.count >= 4 {
            variants.append(String(key.dropLast(suffix.count)))
        }
        return variants.filter { isTellingTitle($0, nameKey) }
    }

    func mergeWithMusicBrainzData(results: [ArtistResult], mbData: MusicBrainzResponse) -> [ArtistResult] {
        guard let artistName = mbData.artistName else { return results }

        let mbNormalized = normalizeForComparison(artistName)
        let mbEvidence = UnstreamAPI.musicBrainzEvidence(mbData)

        return results.map { result in
            guard result.type == "artist" else { return result }

            let resultNormalized = normalizeForComparison(result.name)

            // Check if artist name matches (exact, contains, or is contained by)
            let isMatch = resultNormalized == mbNormalized ||
                          resultNormalized.contains(mbNormalized) ||
                          mbNormalized.contains(resultNormalized)

            guard isMatch else { return result }

            // The name is never enough: without a shared link or release title the result may be a
            // same-name stranger (Honeycrush / Honey Crush, the three Paracosms).
            guard UnstreamAPI.sameArtistByEvidence(artistName, UnstreamAPI.cardEvidence(result), mbEvidence) else { return result }

            var newPlatforms = result.platforms

            // Add official site if available
            if let officialUrl = mbData.officialUrl,
               !newPlatforms.contains(where: { $0.sourceId == "officialsite" }) {
                newPlatforms.append(PlatformResult(sourceId: "officialsite", url: officialUrl, latestRelease: nil))
            }

            // Add Discogs if available
            if let discogsUrl = mbData.discogsUrl,
               !newPlatforms.contains(where: { $0.sourceId == "discogs" }) {
                newPlatforms.append(PlatformResult(sourceId: "discogs", url: discogsUrl, latestRelease: nil))
            }

            // Add library services for artists with pre-2005 releases
            if mbData.hasPre2005Release == true {
                if !newPlatforms.contains(where: { $0.sourceId == "hoopla" }) {
                    let hooplaUrl = "https://www.hoopladigital.com/search?q=\(result.name.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? result.name)&type=music"
                    newPlatforms.append(PlatformResult(sourceId: "hoopla", url: hooplaUrl, latestRelease: nil))
                }
                if !newPlatforms.contains(where: { $0.sourceId == "freegal" }) {
                    let freegalUrl = "https://www.freegalmusic.com/search-page/\(result.name.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? result.name)"
                    newPlatforms.append(PlatformResult(sourceId: "freegal", url: freegalUrl, latestRelease: nil))
                }
            }

            // Add social links
            if let socialLinks = mbData.socialLinks {
                for social in socialLinks {
                    if !newPlatforms.contains(where: { $0.sourceId == social.platform }) {
                        newPlatforms.append(PlatformResult(sourceId: social.platform, url: social.url, latestRelease: nil))
                    }
                }
            }

            // Phase 2's bio only fills a gap: Phase 1's sources outrank it, so it never replaces
            // one already on screen. A claimed card is never filled — the artist may have turned
            // bios off — and the name must match exactly, because the loose match above would
            // otherwise hand "Ruby" the biography of "Synthetic Ruby".
            let fillsBio = result.bio == nil && result.bioSuppressed != true &&
                result.matchConfidence != "claimed" && resultNormalized == mbNormalized
            let bio = fillsBio ? mbData.bio : result.bio

            return ArtistResult(id: result.id, name: result.name, type: result.type, imageUrl: result.imageUrl, platforms: newPlatforms, claimedSlug: result.claimedSlug, knownSlug: result.knownSlug, matchConfidence: result.matchConfidence, location: result.location, bio: bio, bioSuppressed: result.bioSuppressed, tipsEnabled: result.tipsEnabled)
        }
    }

    /// Fire-and-forget analytics event for artist-level tracking.
    /// Silently ignores errors — analytics should never break the user experience.
    nonisolated func trackAnalyticsEvent(slug: String, metric: String) {
        guard let url = URL(string: "\(baseURL)/analytics/event") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["slug": slug, "metric": metric])
        // Fire and forget — don't await
        Task.detached(priority: .utility) { [session] in
            _ = try? await session.data(for: request)
        }
    }

    /// Fire-and-forget product analytics event (app_events table).
    /// Mirrors the web client's trackAppEvent — sends event_type + app + context.
    nonisolated func trackAppEvent(eventType: String, context: [String: Any] = [:]) {
        guard let url = URL(string: "\(baseURL)/analytics/app-event") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = ["event_type": eventType, "app": "mac", "context": context]
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        Task.detached(priority: .utility) { [session] in
            _ = try? await session.data(for: request)
        }
    }

    func cacheResults(query: String, results: [ArtistResult], mode: SearchMode = .exact) {
        cache["\(mode.rawValue):\(query.lowercased())"] = (results, Date())
    }

    func clearCache() {
        cache.removeAll()
    }

    enum APIError: Error {
        case invalidURL
        case requestFailed
        case decodingError
    }
}

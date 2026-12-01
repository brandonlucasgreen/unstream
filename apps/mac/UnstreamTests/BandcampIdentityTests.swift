import XCTest
@testable import Unstream

/// Same-name artists are one artist only on evidence: a shared link or release title.
///
/// Honeycrush (Brooklyn) and Honey Crush (Orlando, honeycrush.bandcamp.com) normalize to the same
/// name. MusicBrainz knows Brooklyn and lists their (retired) honeyyycrush account; matching on the
/// name alone grafted Brooklyn's official site, socials and bio onto Orlando's card. The same cases
/// are pinned for the backend and web (`bandcamp-identity-conflict.test.ts`) and the extension
/// (`bandcamp-identity-copies.test.ts`); Swift can't be driven from vitest, so the suites agreeing
/// is what keeps the clients on one rule.
final class BandcampIdentityTests: XCTestCase {

    func testSubdomainOfABandcampURL() {
        XCTAssertEqual(UnstreamAPI.bandcampSubdomain(of: "https://honeycrush.bandcamp.com/"), "honeycrush")
        XCTAssertEqual(UnstreamAPI.bandcampSubdomain(of: "https://HoneyCrush.bandcamp.com/music"), "honeycrush")
        XCTAssertNil(UnstreamAPI.bandcampSubdomain(of: "https://bandcamp.com/search?q=honeycrush"))
        // A custom domain may be a Bandcamp site, but the URL can't say so — never a guess.
        XCTAssertNil(UnstreamAPI.bandcampSubdomain(of: "https://honeycrushing.com/"))
        XCTAssertNil(UnstreamAPI.bandcampSubdomain(of: "not a url"))
        XCTAssertNil(UnstreamAPI.bandcampSubdomain(of: nil))
    }

    func testConflictNeedsBothSidesToNameAnAccount() {
        XCTAssertTrue(UnstreamAPI.bandcampSubdomainConflicts("honeyyycrush", "https://honeycrush.bandcamp.com/"))
        XCTAssertFalse(UnstreamAPI.bandcampSubdomainConflicts("honeycrush", "https://honeycrush.bandcamp.com/"))
        // Absence is not conflict.
        XCTAssertFalse(UnstreamAPI.bandcampSubdomainConflicts(nil, "https://honeycrush.bandcamp.com/"))
        XCTAssertFalse(UnstreamAPI.bandcampSubdomainConflicts("honeyyycrush", nil))
        XCTAssertFalse(UnstreamAPI.bandcampSubdomainConflicts("honeyyycrush", "https://honeycrushing.com/"))
    }

    // MARK: - sameArtistByEvidence (same cases as bandcamp-identity-conflict.test.ts)

    private func side(_ urls: [String?], _ titles: [String?] = []) -> UnstreamAPI.IdentityEvidence {
        UnstreamAPI.IdentityEvidence(urls: urls, releaseTitles: titles)
    }

    func testNeverMergesOnTheNameAlone() {
        XCTAssertFalse(UnstreamAPI.sameArtistByEvidence("Paracosm", side(["https://paracosm.bandcamp.com/"]), side(["https://paracosm-orlando.example/"])))
        XCTAssertFalse(UnstreamAPI.sameArtistByEvidence("Paracosm", side([]), side([])))
    }

    func testAcceptsTheSameBandcampAccountOrAnotherSharedLink() {
        XCTAssertTrue(UnstreamAPI.sameArtistByEvidence("Paracosm", side(["https://XParacosm.bandcamp.com/music"]), side(["https://xparacosm.bandcamp.com/"])))
        XCTAssertTrue(UnstreamAPI.sameArtistByEvidence("Boy Harsher", side(["https://www.boyharsher.com/"]), side(["http://boyharsher.com"])))
        XCTAssertTrue(UnstreamAPI.sameArtistByEvidence("Mitski", side(["https://open.qobuz.com/artist/2380061"]), side(["https://open.qobuz.com/artist/2380061/"])))
    }

    func testAcceptsASharedReleaseTitleIncludingBandcampsFormatSuffix() {
        XCTAssertTrue(UnstreamAPI.sameArtistByEvidence("Hop Along", side([], ["paintedshut"]), side([], ["Painted Shut"])))
        XCTAssertTrue(UnstreamAPI.sameArtistByEvidence("The Hospital Flowers", side([], ["saltsugarep"]), side([], ["Salt & Sugar"])))
    }

    func testTwoBandcampAccountsVetoEvenWithASharedTitle() {
        XCTAssertFalse(UnstreamAPI.sameArtistByEvidence("Honeycrush",
            side(["https://honeycrush.bandcamp.com/"], ["Sweet Tooth"]),
            side(["https://honeyyycrush.bandcamp.com/"], ["Sweet Tooth"])))
    }

    func testSearchLinksAndGenericTitlesProveNothing() {
        let searchLinks: [String?] = [
            "https://ampwall.com/explore?searchStyle=search&query=Paracosm",
            "https://duckduckgo.com/?q=site:ko-fi.com+Paracosm",
            "https://buymeacoffee.com/explore-creators",
            "https://bandcamp.com/search?q=Paracosm",
        ]
        XCTAssertFalse(UnstreamAPI.sameArtistByEvidence("Paracosm", side(searchLinks), side(searchLinks)))
        for title in ["Demo", "Live", "Singles", "EP", "2019", "Paracosm", "Self-Titled"] {
            XCTAssertFalse(UnstreamAPI.sameArtistByEvidence("Paracosm", side([], [title]), side([], [title])), title)
        }
    }

    // MARK: - mergeWithMusicBrainzData

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    private let orlando = """
    {"id":"honeycrush","name":"Honey Crush","type":"artist","platforms":[{"sourceId":"bandcamp","url":"https://honeycrush.bandcamp.com/"}],"matchConfidence":"verified"}
    """

    private func brooklyn(bandcampSubdomain: String?) -> String {
        let field = bandcampSubdomain.map { ",\"bandcampSubdomain\":\"\($0)\"" } ?? ""
        return """
        {"query":"honeycrush","artistName":"Honeycrush","officialUrl":"https://honeycrush.example/","socialLinks":[{"platform":"instagram","url":"https://www.instagram.com/honeycrushband/"}]\(field)}
        """
    }

    func testLeavesTheSameNameArtistOnAnotherAccountAlone() async throws {
        let result = try decode(ArtistResult.self, orlando)
        let mbData = try decode(MusicBrainzResponse.self, brooklyn(bandcampSubdomain: "honeyyycrush"))

        let merged = await UnstreamAPI().mergeWithMusicBrainzData(results: [result], mbData: mbData)

        XCTAssertEqual(merged[0].platforms.map(\.sourceId), ["bandcamp"])
    }

    func testStillMergesIntoTheSameAccount() async throws {
        let result = try decode(ArtistResult.self, orlando)
        let mbData = try decode(MusicBrainzResponse.self, brooklyn(bandcampSubdomain: "honeycrush"))

        let merged = await UnstreamAPI().mergeWithMusicBrainzData(results: [result], mbData: mbData)

        XCTAssertTrue(merged[0].platforms.contains { $0.sourceId == "officialsite" })
        XCTAssertTrue(merged[0].platforms.contains { $0.sourceId == "instagram" })
    }

    func testLeavesASofiaCardAloneWhenOrlandoSharesTheName() async throws {
        let sofia = try decode(ArtistResult.self, """
        {"id":"paracosm","name":"Paracosm","type":"artist","platforms":[{"sourceId":"bandcamp","url":"https://paracosm.bandcamp.com/"}],"matchConfidence":"verified"}
        """)
        let orlando = try decode(MusicBrainzResponse.self, """
        {"query":"paracosm","artistName":"Paracosm","officialUrl":"https://paracosmtheband.com/","socialLinks":[{"platform":"tiktok","url":"https://www.tiktok.com/@paracosmband"}],"bandcampSubdomain":null,"homonyms":[{"name":"Paracosm","bandcampSubdomain":"xparacosm","mbid":"7b677a62"}]}
        """)

        let merged = await UnstreamAPI().mergeWithMusicBrainzData(results: [sofia], mbData: orlando)

        XCTAssertEqual(merged[0].platforms.map(\.sourceId), ["bandcamp"])
    }

    func testDoesNotMergeOnTheNameAloneWhenMusicBrainzNamesNoAccount() async throws {
        let result = try decode(ArtistResult.self, orlando)
        let mbData = try decode(MusicBrainzResponse.self, brooklyn(bandcampSubdomain: nil))

        let merged = await UnstreamAPI().mergeWithMusicBrainzData(results: [result], mbData: mbData)

        XCTAssertEqual(merged[0].platforms.map(\.sourceId), ["bandcamp"])
    }

    func testMergesOnASharedReleaseTitle() async throws {
        let result = try decode(ArtistResult.self, """
        {"id":"honeycrush","name":"Honey Crush","type":"artist","platforms":[{"sourceId":"bandcamp","url":"https://honeycrush.bandcamp.com/","allReleaseTitles":["sweettooth"]}],"matchConfidence":"verified"}
        """)
        let mbData = try decode(MusicBrainzResponse.self, """
        {"query":"honeycrush","artistName":"Honey Crush","officialUrl":"https://honeycrush.example/","socialLinks":[],"releaseTitles":["Sweet Tooth"]}
        """)

        let merged = await UnstreamAPI().mergeWithMusicBrainzData(results: [result], mbData: mbData)

        XCTAssertTrue(merged[0].platforms.contains { $0.sourceId == "officialsite" })
    }
}

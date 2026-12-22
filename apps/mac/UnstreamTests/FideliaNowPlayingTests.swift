import XCTest
@testable import Unstream

/// Reading Fidelia's `now_playing` MCP reply (UNS-244). The fixtures are replies Fidelia
/// 2.14.5 sent on a real Mac, trimmed of nothing but the text block's duplicate of
/// `structuredContent` where a test needs one or the other. A reply the parser can't read
/// must come back as unreadable, never as "nothing playing".
final class FideliaNowPlayingTests: XCTestCase {

    /// The `now_playing` payload Fidelia sent while a song played.
    private let playingPayload: [String: Any] = [
        "position_seconds": 12, "queue_length": 1, "queue_position": 1, "repeat": "off",
        "shuffle": false, "state": "playing", "volume": 75,
        "summary": "Playing hold together 20261128 by Kid Lightbulbs, from LP5.",
        "track": [
            "added": "2026-12-22", "album": "LP5", "album_id": "bHA1CmtpZCBsaWdodGJ1bGJz",
            "artist": "Kid Lightbulbs", "composer": "Brandon Lucas Green", "format": "AAC",
            "id": "C49A81F3-4DD4-48BF-9BC3-52041B46C7CC", "seconds": 162,
            "title": "hold together 20261128", "year": 2026
        ]
    ]

    private let expectedTrack = FideliaService.NowPlayingReply.playing(
        artist: "Kid Lightbulbs", title: "hold together 20261128", album: "LP5", duration: 162)

    /// A JSON-RPC reply as Fidelia sends it: the payload as JSON text and as structuredContent.
    private func reply(_ payload: [String: Any], structured: Bool = true, text: Bool = true) throws -> Data {
        var result: [String: Any] = ["isError": false]
        let json = String(decoding: try JSONSerialization.data(withJSONObject: payload), as: UTF8.self)
        result["content"] = [["type": "text", "text": text ? json : "Playing"]]
        if structured { result["structuredContent"] = payload }
        return try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": 1, "result": result])
    }

    private func with(_ changes: [String: Any]) -> [String: Any] {
        playingPayload.merging(changes) { _, new in new }
    }

    func testReadsTheTrackFidelia2145SendsWhilePlaying() throws {
        XCTAssertEqual(FideliaService.parseNowPlaying(try reply(playingPayload)), expectedTrack)
    }

    func testFallsBackToTheTextBlockWithoutStructuredContent() throws {
        XCTAssertEqual(FideliaService.parseNowPlaying(try reply(playingPayload, structured: false)), expectedTrack)
    }

    /// Paused still carries the track; only the state says it isn't playing.
    func testPausedIsNotPlayingEvenWithATrack() throws {
        let paused = with(["state": "paused",
                           "summary": "Paused on hold together 20261128 by Kid Lightbulbs, from LP5."])
        XCTAssertEqual(FideliaService.parseNowPlaying(try reply(paused)), .notPlaying)
        XCTAssertEqual(FideliaService.parseNowPlaying(try reply(with(["state": "stopped", "track": NSNull()]))),
                       .notPlaying)
    }

    func testPortMustBeEmptyOrInRange() {
        XCTAssertTrue(FideliaService.isValidPort(""))
        XCTAssertTrue(FideliaService.isValidPort(" 38412 "))
        XCTAssertFalse(FideliaService.isValidPort("0"))
        XCTAssertFalse(FideliaService.isValidPort("99999"))
        XCTAssertFalse(FideliaService.isValidPort("38412/evil"))
    }

    func testAReplyItCannotReadIsUnreadableNotSilence() throws {
        var noState = playingPayload
        noState.removeValue(forKey: "state")
        let cases: [Data] = [
            try reply(noState),
            try reply(with(["track": NSNull()])),                               // playing, no track
            try reply(with(["track": ["seconds": 162]])),                       // track without names
            try reply(playingPayload, structured: false, text: false),          // prose only
            try JSONSerialization.data(withJSONObject: [                        // tool error
                "jsonrpc": "2.0", "id": 1,
                "result": ["isError": true, "content": [["type": "text", "text": "Fidelia is locked"]]]
            ]),
            Data("<html>".utf8)
        ]
        for data in cases {
            guard case .unreadable = FideliaService.parseNowPlaying(data) else {
                return XCTFail("expected unreadable for \(String(decoding: data, as: UTF8.self))")
            }
        }
    }
}

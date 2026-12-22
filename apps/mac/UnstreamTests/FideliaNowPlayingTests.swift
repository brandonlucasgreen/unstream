import XCTest
@testable import Unstream

/// Reading Fidelia's `now_playing` MCP reply (UNS-244). Fidelia documents the tool but not
/// its field names, so these pin the shapes the parser accepts and, as much, that a reply
/// it can't read is reported as unreadable rather than as "nothing playing".
final class FideliaNowPlayingTests: XCTestCase {

    /// A JSON-RPC `tools/call` reply with `payload` as the tool's JSON text block.
    private func textReply(_ payload: [String: Any]) throws -> Data {
        let text = String(decoding: try JSONSerialization.data(withJSONObject: payload), as: UTF8.self)
        return try JSONSerialization.data(withJSONObject: [
            "jsonrpc": "2.0", "id": 1,
            "result": ["content": [["type": "text", "text": text]]]
        ])
    }

    private func structuredReply(_ payload: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "jsonrpc": "2.0", "id": 1,
            "result": ["content": [["type": "text", "text": "Playing"]], "structuredContent": payload]
        ])
    }

    func testReadsANestedTrackFromTheTextBlock() throws {
        let data = try textReply([
            "state": "playing",
            "track": ["title": "The Butterfly", "artist": "Planxty", "album": "Planxty", "duration": 186.5],
            "position": 42.0
        ])
        XCTAssertEqual(FideliaService.parseNowPlaying(data),
                       .playing(artist: "Planxty", title: "The Butterfly", album: "Planxty", duration: 186.5))
    }

    func testPrefersStructuredContent() throws {
        let data = try structuredReply([
            "playing": true,
            "track": ["title": "Music for a Found Harmonium", "artist": "Patrick Street"]
        ])
        XCTAssertEqual(FideliaService.parseNowPlaying(data),
                       .playing(artist: "Patrick Street", title: "Music for a Found Harmonium", album: nil, duration: nil))
    }

    func testReadsATrackAtTheTopLevelAndAnAlbumObject() throws {
        let data = try textReply([
            "title": "Si Bheag, Si Mhor", "artist": "The Chieftains",
            "album": ["id": "a1", "title": "The Chieftains 4"]
        ])
        XCTAssertEqual(FideliaService.parseNowPlaying(data),
                       .playing(artist: "The Chieftains", title: "Si Bheag, Si Mhor", album: "The Chieftains 4", duration: nil))
    }

    func testPausedAndStoppedAreNotPlaying() throws {
        let paused = try textReply(["state": "paused", "track": ["title": "x", "artist": "y"]])
        let notPlaying = try textReply(["is_playing": false, "track": ["title": "x", "artist": "y"]])
        let idle = try textReply(["track": NSNull()])
        XCTAssertEqual(FideliaService.parseNowPlaying(paused), .notPlaying)
        XCTAssertEqual(FideliaService.parseNowPlaying(notPlaying), .notPlaying)
        XCTAssertEqual(FideliaService.parseNowPlaying(idle), .notPlaying)
    }

    func testAStateValueItDoesNotKnowStillReadsAsPlaying() throws {
        let data = try textReply(["status": "ok", "track": ["title": "x", "artist": "y"]])
        XCTAssertEqual(FideliaService.parseNowPlaying(data),
                       .playing(artist: "y", title: "x", album: nil, duration: nil))
    }

    func testPortMustBeEmptyOrInRange() {
        XCTAssertTrue(FideliaService.isValidPort(""))
        XCTAssertTrue(FideliaService.isValidPort(" 38412 "))
        XCTAssertFalse(FideliaService.isValidPort("0"))
        XCTAssertFalse(FideliaService.isValidPort("99999"))
        XCTAssertFalse(FideliaService.isValidPort("38412/evil"))
    }

    func testAReplyItCannotReadIsUnreadableNotSilence() throws {
        let prose = try JSONSerialization.data(withJSONObject: [
            "jsonrpc": "2.0", "id": 1,
            "result": ["content": [["type": "text", "text": "Planxty — The Butterfly"]]]
        ])
        let toolError = try JSONSerialization.data(withJSONObject: [
            "jsonrpc": "2.0", "id": 1,
            "result": ["isError": true, "content": [["type": "text", "text": "Fidelia is locked"]]]
        ])
        let unknownShape = try textReply(["song": ["name_of_song": "x"]])

        for data in [prose, toolError, unknownShape, Data("<html>".utf8)] {
            guard case .unreadable = FideliaService.parseNowPlaying(data) else {
                return XCTFail("expected unreadable for \(String(decoding: data, as: UTF8.self))")
            }
        }
    }
}

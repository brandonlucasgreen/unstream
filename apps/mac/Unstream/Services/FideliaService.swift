import Foundation

/// Reads what Fidelia (Audiofile Engineering's Mac player) is playing.
///
/// Fidelia has no AppleScript dictionary, and macOS 15.4 stopped third-party apps from
/// reading the system Now Playing info, so neither of the routes the other players use
/// works. What Fidelia does publish is a local MCP server for AI apps
/// (github.com/weareaudiofile/fidelia-mcp): JSON-RPC over HTTP at
/// `http://127.0.0.1:38412/mcp`, behind a bearer token, with a read-only `now_playing`
/// tool. The person turns it on in Fidelia ▸ Settings ▸ Agent ("Let AI apps use
/// Fidelia") and pastes the token shown there into Unstream's settings.
///
/// The server keeps no session: Fidelia's own bridge forwards each message on its own,
/// with no `Mcp-Session-Id`, and gets a plain JSON reply. So `initialize` is only sent
/// by Connect, to check the token, and each poll is a single `tools/call`.
///
/// The token lets an app read the library and control playback, so it lives in the
/// Keychain, like the Plex token.
class FideliaService {
    static let shared = FideliaService()

    static let bundleIdentifier = "com.audiofile.fidelia"
    static let defaultPort = 38412

    private let session: URLSession

    private static let keychainTokenKey = "fideliaAgentToken"
    private static let portDefaultsKey = "fideliaAgentPort"
    private static let enabledDefaultsKey = "fideliaIntegrationEnabled"

    private init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 3 // Short timeout — skip this cycle if Fidelia is busy
        config.timeoutIntervalForResource = 3
        self.session = URLSession(configuration: config)
    }

    // MARK: - Configuration

    /// Whether Fidelia detection is enabled by the user.
    var isEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: FideliaService.enabledDefaultsKey) }
        set { UserDefaults.standard.set(newValue, forKey: FideliaService.enabledDefaultsKey) }
    }

    /// The port set in Fidelia ▸ Settings ▸ Agent. Empty means the default, 38412.
    var port: String {
        get { UserDefaults.standard.string(forKey: FideliaService.portDefaultsKey) ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: FideliaService.portDefaultsKey) }
    }

    /// The token from Fidelia ▸ Settings ▸ Agent (stored in Keychain).
    var token: String? {
        get { KeychainHelper.load(key: FideliaService.keychainTokenKey) }
        set {
            if let value = newValue, !value.isEmpty {
                KeychainHelper.save(key: FideliaService.keychainTokenKey, value: value)
            } else {
                KeychainHelper.delete(key: FideliaService.keychainTokenKey)
            }
        }
    }

    /// Whether the service has the minimum configuration needed to attempt detection.
    var isConfigured: Bool {
        guard isEnabled, let token = token, !token.isEmpty else { return false }
        return true
    }

    /// A port typed in Settings: empty means the default; anything else must be 1–65535.
    static func isValidPort(_ value: String) -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        guard let number = Int(trimmed) else { return false }
        return (1...65535).contains(number)
    }

    /// Fidelia listens on 127.0.0.1 only (not `localhost`, which can resolve to ::1 first).
    private var endpoint: URL? {
        let trimmed = port.trimmingCharacters(in: .whitespacesAndNewlines)
        guard FideliaService.isValidPort(trimmed) else { return nil }
        let portNumber = Int(trimmed) ?? FideliaService.defaultPort
        return URL(string: "http://127.0.0.1:\(portNumber)/mcp")
    }

    // MARK: - API Methods

    /// Check the token by sending MCP's `initialize`. Returns Fidelia's server name on success.
    func validateConnection(completion: @escaping (Result<String, FideliaError>) -> Void) {
        let message: [String: Any] = [
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": [
                "protocolVersion": "2025-06-18",
                "capabilities": [String: Any](),
                "clientInfo": [
                    "name": "Unstream",
                    "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
                ]
            ]
        ]
        guard let request = makeRequest(message) else {
            completion(.failure(.notConfigured))
            return
        }

        session.dataTask(with: request) { data, response, error in
            if let error = error {
                print("[FideliaService] Connection error: \(error.localizedDescription)")
                completion(.failure(.connectionFailed))
                return
            }
            guard let httpResponse = response as? HTTPURLResponse else {
                completion(.failure(.invalidResponse))
                return
            }
            if httpResponse.statusCode == 401 {
                completion(.failure(.unauthorized))
                return
            }
            guard httpResponse.statusCode == 200, let data = data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let result = json["result"] as? [String: Any] else {
                completion(.failure(.httpError(statusCode: httpResponse.statusCode)))
                return
            }
            let serverInfo = result["serverInfo"] as? [String: Any]
            let name = serverInfo?["title"] as? String ?? serverInfo?["name"] as? String
            completion(.success(name ?? "Fidelia"))
        }.resume()
    }

    /// Ask Fidelia what it is playing. Returns nil when nothing is playing, Fidelia isn't
    /// answering, or the reply can't be read (logged, not surfaced).
    func getNowPlaying() -> (artist: String?, title: String?, album: String?, duration: Double?)? {
        guard isConfigured else { return nil }

        let message: [String: Any] = [
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": ["name": "now_playing", "arguments": [String: Any]()]
        ]
        guard let request = makeRequest(message) else { return nil }

        // Synchronous fetch with semaphore (matches the Plex and Parachord detection)
        let semaphore = DispatchSemaphore(value: 0)
        var trackInfo: (artist: String?, title: String?, album: String?, duration: Double?)? = nil

        session.dataTask(with: request) { data, response, error in
            defer { semaphore.signal() }

            if let error = error {
                // Usually "Let AI apps use Fidelia" is off, or Fidelia uses another port.
                print("[FideliaService] Not answering: \(error.localizedDescription)")
                return
            }
            guard let httpResponse = response as? HTTPURLResponse else { return }

            if httpResponse.statusCode == 401 {
                print("[FideliaService] Unauthorized — the token in Fidelia ▸ Settings ▸ Agent has changed")
                DispatchQueue.main.async {
                    NotificationCenter.default.post(name: .fideliaAuthError, object: nil)
                }
                return
            }
            guard httpResponse.statusCode == 200, let data = data else {
                print("[FideliaService] Unexpected status: \(httpResponse.statusCode)")
                return
            }

            switch FideliaService.parseNowPlaying(data) {
            case .playing(let artist, let title, let album, let duration):
                trackInfo = (artist, title, album, duration)
            case .notPlaying:
                break
            case .unreadable(let reason):
                // A 200 we can't read is a failure, not "nothing playing" — say so.
                let preview = String(decoding: data.prefix(400), as: UTF8.self)
                print("[FideliaService] Can't read now_playing reply (\(reason)): \(preview)")
            }
        }.resume()

        _ = semaphore.wait(timeout: .now() + 3.0)
        return trackInfo
    }

    private func makeRequest(_ message: [String: Any]) -> URLRequest? {
        guard let url = endpoint, let token = token, !token.isEmpty,
              let body = try? JSONSerialization.data(withJSONObject: message) else { return nil }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // Streamable HTTP clients must accept both; Fidelia answers plain JSON.
        request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    // MARK: - Response Parsing

    enum NowPlayingReply: Equatable {
        case playing(artist: String?, title: String?, album: String?, duration: Double?)
        case notPlaying
        case unreadable(String)
    }

    /// Read a `tools/call` reply for `now_playing`.
    ///
    /// Fidelia documents the tool ("the track, where in it, the volume, shuffle and
    /// repeat, and where in the queue") but not its field names. Its other tools answer
    /// JSON with snake_case keys (`by_album`, `next_offset`), so this reads the result's
    /// `structuredContent`, or else the JSON in its first text block, and looks for the
    /// track under `track` (or the reply itself) and the state under `state`, `playing`
    /// or `is_playing`. When it finds no track it says so rather than reporting silence.
    static func parseNowPlaying(_ data: Data) -> NowPlayingReply {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return .unreadable("not JSON")
        }
        if let error = json["error"] as? [String: Any] {
            return .unreadable("error \(error["message"] as? String ?? "")")
        }
        guard let result = json["result"] as? [String: Any] else {
            return .unreadable("no result")
        }
        if result["isError"] as? Bool == true {
            return .unreadable("tool error")
        }
        guard let payload = payload(of: result) else {
            return .unreadable("no JSON content")
        }

        if isStopped(payload) { return .notPlaying }

        guard let track = (payload["track"] as? [String: Any])
                ?? (payload["now_playing"] as? [String: Any])
                ?? (payload["current"] as? [String: Any])
                ?? (text(payload["title"]) != nil ? payload : nil) else {
            // Nothing loaded: Fidelia answers with no track when idle.
            if payload["track"] is NSNull || payload.isEmpty { return .notPlaying }
            return .unreadable("no track")
        }

        let title = text(track["title"]) ?? text(track["name"])
        let artist = text(track["artist"]) ?? text(track["album_artist"])
        let album = text(track["album"]) ?? text((track["album"] as? [String: Any])?["title"])
        let duration = number(track["duration"]) ?? number(track["duration_seconds"])

        guard artist != nil || title != nil else { return .unreadable("track has no title or artist") }
        return .playing(artist: artist, title: title, album: album, duration: duration)
    }

    private static func payload(of result: [String: Any]) -> [String: Any]? {
        if let structured = result["structuredContent"] as? [String: Any] {
            return structured
        }
        let blocks = result["content"] as? [[String: Any]] ?? []
        for block in blocks where block["type"] as? String == "text" {
            if let text = block["text"] as? String,
               let data = text.data(using: .utf8),
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                return object
            }
        }
        return nil
    }

    /// Paused or stopped. Only an explicit `false` or a stop word counts: a reply with no
    /// state, or a state value we didn't guess, reads as playing, so an unexpected field
    /// can't switch detection off.
    private static func isStopped(_ payload: [String: Any]) -> Bool {
        for key in ["playing", "is_playing"] {
            if let playing = payload[key] as? Bool { return !playing }
        }
        let stopWords: Set<String> = ["paused", "stopped", "idle"]
        for key in ["state", "player_state", "status"] {
            if let state = payload[key] as? String, stopWords.contains(state.lowercased()) { return true }
        }
        return false
    }

    private static func text(_ value: Any?) -> String? {
        guard let string = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !string.isEmpty else { return nil }
        return string
    }

    private static func number(_ value: Any?) -> Double? {
        (value as? NSNumber)?.doubleValue
    }

    // MARK: - Disconnect

    /// Remove the Fidelia configuration and disable detection.
    func disconnect() {
        token = nil
        port = ""
        isEnabled = false
    }
}

// MARK: - Notification Names

extension Notification.Name {
    /// Posted when Fidelia returns a 401: the token was replaced in Fidelia's settings.
    static let fideliaAuthError = Notification.Name("fideliaAuthError")
}

// MARK: - Errors

enum FideliaError: LocalizedError {
    case notConfigured
    case connectionFailed
    case unauthorized
    case invalidResponse
    case httpError(statusCode: Int)

    var errorDescription: String? {
        switch self {
        case .notConfigured:
            return "Paste the token from Fidelia ▸ Settings ▸ Agent"
        case .connectionFailed:
            return "Fidelia isn't answering. Open Fidelia and turn on Settings ▸ Agent ▸ Let AI apps use Fidelia."
        case .unauthorized:
            return "Fidelia turned the token away. Copy it again from Fidelia ▸ Settings ▸ Agent."
        case .invalidResponse:
            return "Invalid response from Fidelia"
        case .httpError(let code):
            return "Fidelia answered with an error (\(code))"
        }
    }
}

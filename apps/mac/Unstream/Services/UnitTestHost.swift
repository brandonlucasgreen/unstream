import Foundation

/// Whether this process is the host app for UnstreamTests.
///
/// The unit tests run inside a real launch of Unstream.app (`TEST_HOST` in project.yml), so
/// without a check the app's own startup runs alongside them: the menu bar item, Sparkle's
/// update check, the welcome window, Apple events to Music. Any of those can raise a macOS
/// prompt or dialog that holds the suite until someone clicks it. On 2026-11-30 a keychain
/// prompt held one test for almost eight hours: the test build is unsigned, and the keychain
/// item it read belonged to the installed, Developer ID-signed app.
///
/// Tests call the code they test directly; none of them needs the app to have launched.
enum UnitTestHost {
    static let isActive = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
}

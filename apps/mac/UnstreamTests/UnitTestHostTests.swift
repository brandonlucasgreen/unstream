import XCTest
@testable import Unstream

/// Everything that keeps the app's startup, Apple events and keychain out of the test run
/// keys off UnitTestHost.isActive. If Xcode stopped setting the variable it reads, those
/// guards would quietly switch off and the next macOS prompt would stall the suite again.
final class UnitTestHostTests: XCTestCase {
    func testTheHostKnowsItIsRunningTests() {
        XCTAssertTrue(UnitTestHost.isActive)
    }
}

import XCTest

final class ConnectionUITests: XCTestCase {
    @MainActor
    func testFirstLaunchRequiresACompleteAddress() {
        continueAfterFailure = false
        let app = XCUIApplication()
        // Override the saved address for this launch only. Never contact a workspace.
        app.launchArguments = ["-soulstack.serverURL", ""]
        app.launch()
        let address = app.textFields["workspace-address"]
        let connect = app.buttons["workspace-connect"]
        XCTAssertTrue(address.waitForExistence(timeout: 12))
        XCTAssertTrue(connect.exists)
        XCTAssertFalse(connect.isEnabled)
        address.tap()
        address.typeText("https:")
        XCTAssertFalse(connect.isEnabled)
        address.typeText("//workspace.invalid/")
        let enabled = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "enabled == true"), object: connect
        )
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed)
    }
}

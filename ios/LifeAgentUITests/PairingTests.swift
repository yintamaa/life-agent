import XCTest

final class PairingTests: XCTestCase {
    func testFirstLaunchAndInvalidInvite() {
        let app = XCUIApplication()
        continueAfterFailure = false
        app.launch()
        let ready = app.staticTexts["你好，我是小刺"].waitForExistence(timeout: 30)
        XCTAssertTrue(ready, app.alerts.firstMatch.exists ? app.alerts.firstMatch.label : "未进入配对页")
        XCTAssertTrue(app.buttons["扫码连接"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["扫码连接"].isHittable)
        app.buttons["输入 Hub 配对码"].tap()
        let field = app.textFields["12 位配对码"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("ZZZZZZZZZZZZ")
        app.buttons["请求配对"].tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "请核对 12 位配对码")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "ZZZZZZZZZZZZ")
        app.buttons["返回"].tap()
        XCTAssertTrue(app.buttons["扫码连接"].waitForExistence(timeout: 5))
    }
}

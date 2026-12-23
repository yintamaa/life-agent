import Foundation
import XCTest
@testable import LifeCore

final class SourceVersionTests: XCTestCase {
    func testProjectContentByStableRepositoryID() throws {
        let url = URL(string: "https://api.github.com/repositories/123/contents/App.xcodeproj/project.pbxproj?ref=main")!
        let request = try SourceVersion.request(for: url)
        XCTAssertEqual(request.url, url)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "application/vnd.github.raw+json")
        let raw = try SourceVersion.request(for: URL(string: "https://example.org/project.pbxproj")!)
        XCTAssertNil(raw.value(forHTTPHeaderField: "Accept"))
        XCTAssertThrowsError(try SourceVersion.request(for: URL(string: "https://name@api.github.com/project")!))
    }

    func testReleaseSettingsOnly() throws {
        let project = """
        { objects = {
            app = { productType = "com.apple.product-type.application"; buildConfigurationList = config; };
            config = { buildConfigurations = (debug, release, ); };
            debug = { name = Debug; buildSettings = { MARKETING_VERSION = 1.0.0; CURRENT_PROJECT_VERSION = 15; }; };
            release = { name = Release; buildSettings = { MARKETING_VERSION = 0.10.0; CURRENT_PROJECT_VERSION = 3; }; };
            other = { name = Release; buildSettings = { MARKETING_VERSION = 9.9.9; CURRENT_PROJECT_VERSION = 40; }; };
        }; }
        """
        let latest = try SourceVersion.release(in: Data(project.utf8))
        XCTAssertEqual(latest, try SourceVersion("0.10.0", build: "3"))
        XCTAssertGreaterThan(latest, try SourceVersion("0.9.1", build: "10"))
        XCTAssertLessThan(latest, try SourceVersion("0.10.0", build: "4"))
        for invalid in ["", "404", project.replacingOccurrences(of: "com.apple.product-type.application", with: "com.apple.product-type.bundle.unit-test"),
                        project.replacingOccurrences(of: "Debug", with: "Release"),
                        project.replacingOccurrences(of: "config;", with: "missing;")] {
            XCTAssertThrowsError(try SourceVersion.release(in: Data(invalid.utf8)))
        }
    }

    func testRejectMalformedVersionsAndUntrustedSources() async {
        for invalid in ["0.1", "0..3", "0.1.3-beta", "1.invalid.2.3", "-1.0.1", "01.0.0"] {
            XCTAssertThrowsError(try SourceVersion(invalid, build: "1"))
        }
        for invalid in ["0", "-1", "3.2", "x"] {
            XCTAssertThrowsError(try SourceVersion("1.2.3", build: invalid))
        }
        do {
            _ = try await SourceVersion.latest(project: URL(string: "http://example.org/project")!)
            XCTFail("insecure URL")
        } catch { XCTAssertEqual((error as? URLError)?.code, .badURL) }
    }
}

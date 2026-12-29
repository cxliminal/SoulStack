import Foundation
import CoreLocation

@MainActor
final class LocationSpy: WeatherLocationManager {
    var servicesEnabled = true
    var authorizationStatus = CLAuthorizationStatus.notDetermined
    var prompts = 0
    var fixes = 0

    func requestWhenInUseAuthorization() { prompts += 1 }
    func requestLocation() { fixes += 1 }
}

@main @MainActor
struct LocationBridgeChecks {
    static func main() async throws {
        let suite = "local.soulstack.weather.tests." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let manager = LocationSpy()
        let bridge = LocationBridge(manager: manager, defaults: defaults)
        var fixes = 0
        var failures = 0
        var promptsNeeded = 0
        func receive(_ value: Any?, _ error: String?) {
            if let result = value as? [String: Double], result["latitude"] == 30 {
                precondition(error == nil)
                fixes += 1
            } else if let result = value as? [String: Bool], result["authorizationRequired"] == true {
                promptsNeeded += 1
            } else {
                precondition(error != nil)
                failures += 1
            }
        }

        manager.servicesEnabled = false
        bridge.request(replyHandler: receive)
        precondition(failures == 1 && manager.prompts == 0)
        manager.servicesEnabled = true
        bridge.request(replyHandler: receive)
        bridge.request(userInitiated: true, replyHandler: receive)
        bridge.authorizationChanged()
        precondition(manager.prompts == 1 && manager.fixes == 0 && failures == 1)
        manager.authorizationStatus = .authorizedAlways
        bridge.authorizationChanged()
        bridge.authorizationChanged()
        bridge.request(replyHandler: receive)
        precondition(manager.fixes == 1)
        bridge.receivedLocation(latitude: 30, longitude: 120, accuracy: 1000)
        bridge.receivedLocation(latitude: 30, longitude: 120, accuracy: 1000)
        bridge.locationFailed(temporary: true)
        precondition(fixes == 3 && manager.fixes == 1 && failures == 1)

        manager.authorizationStatus = .authorizedAlways
        let reopened = LocationBridge(manager: manager, defaults: defaults)
        reopened.request(replyHandler: receive)
        reopened.authorizationChanged()
        precondition(manager.prompts == 1 && manager.fixes == 2)
        manager.authorizationStatus = .denied
        reopened.authorizationChanged()
        reopened.request(replyHandler: receive)
        manager.authorizationStatus = .restricted
        reopened.request(replyHandler: receive)
        precondition(failures == 4 && manager.prompts == 1 && manager.fixes == 2)

        // A reset or a timeout must not prompt again on automatic refresh.
        manager.authorizationStatus = .notDetermined
        let retry = LocationBridge(manager: manager, defaults: defaults, timeout: .milliseconds(10))
        retry.request(replyHandler: receive)
        precondition(promptsNeeded == 1 && manager.prompts == 1)
        retry.request(userInitiated: true, replyHandler: receive)
        retry.request(replyHandler: receive)
        try await Task.sleep(for: .milliseconds(100))
        precondition(manager.prompts == 2 && failures == 6)
        retry.request(replyHandler: receive)
        precondition(promptsNeeded == 2 && manager.prompts == 2)
        manager.authorizationStatus = .authorizedAlways
        retry.authorizationChanged()
        precondition(manager.fixes == 2)
        retry.request(replyHandler: receive)
        retry.locationFailed(temporary: true)
        retry.locationFailed(temporary: true)
        retry.locationFailed(temporary: true)
        precondition(manager.fixes == 4 && failures == 7)
        retry.request(replyHandler: receive)
        try await Task.sleep(for: .milliseconds(100))
        retry.locationFailed(temporary: true)
        precondition(manager.fixes == 5 && failures == 8 && manager.prompts == 2)

        // First launch after upgrading an already-authorized installation.
        defaults.removePersistentDomain(forName: suite)
        let upgraded = LocationBridge(manager: manager, defaults: defaults)
        upgraded.request(replyHandler: receive)
        manager.authorizationStatus = .notDetermined
        upgraded.authorizationChanged()
        upgraded.locationFailed(temporary: true)
        upgraded.request(replyHandler: receive)
        precondition(promptsNeeded == 4 && manager.prompts == 2 && manager.fixes == 6)
        print("PASS")
    }
}

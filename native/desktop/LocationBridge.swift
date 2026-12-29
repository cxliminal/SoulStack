#if DESKTOP_TEST
// The QA executable must never construct a CLLocationManager, including when
// the page is reloaded or a test explicitly asks the widget to relocate.
@MainActor
final class LocationBridge {
    func request(userInitiated: Bool, replyHandler: @escaping (Any?, String?) -> Void) {
        replyHandler(["latitude": 31.2, "longitude": 121.4, "accuracy": 1000.0], nil)
    }
}
#else
@preconcurrency import CoreLocation

@MainActor
protocol WeatherLocationManager: AnyObject {
    var servicesEnabled: Bool { get }
    var authorizationStatus: CLAuthorizationStatus { get }
    func requestWhenInUseAuthorization()
    func requestLocation()
}

extension CLLocationManager: WeatherLocationManager {
    var servicesEnabled: Bool { Self.locationServicesEnabled() }
}

// One native permission flow and one position fix serve every waiting view.
// The saved flag limits automatic prompts. Only Core Location grants access.
@MainActor
final class LocationBridge: NSObject, CLLocationManagerDelegate {
    private enum Phase { case idle, authorizing, locating }
    private static let promptedKey = "WeatherLocationPrompted"
    private static let denied = "定位权限未开启，请在系统设置中允许 SoulStack 使用位置。"
    private let manager: WeatherLocationManager
    private let defaults: UserDefaults
    private let timeout: Duration
    private var pending: [(Any?, String?) -> Void] = []
    private var phase = Phase.idle
    private var retried = false
    private var timer: Task<Void, Never>?

    override convenience init() {
        let manager = CLLocationManager()
        self.init(manager: manager, defaults: .standard)
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        manager.distanceFilter = kCLDistanceFilterNone
    }

    init(manager: WeatherLocationManager, defaults: UserDefaults, timeout: Duration = .seconds(12)) {
        self.manager = manager
        self.defaults = defaults
        self.timeout = timeout
        super.init()
    }

    func request(userInitiated: Bool = false, replyHandler: @escaping (Any?, String?) -> Void) {
        pending.append(replyHandler)
        guard phase == .idle else { return }
        guard manager.servicesEnabled else {
            finish(nil, "系统定位服务未开启。")
            return
        }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            begin()
        case .notDetermined:
            guard userInitiated || !defaults.bool(forKey: Self.promptedKey) else {
                finish(["authorizationRequired": true], nil)
                return
            }
            defaults.set(true, forKey: Self.promptedKey)
            phase = .authorizing
            startTimer("定位权限请求超时，请重试。")
            manager.requestWhenInUseAuthorization()
        case .denied, .restricted:
            finish(nil, Self.denied)
        @unknown default:
            finish(nil, "当前系统无法使用定位。")
        }
    }

    private func begin() {
        // Upgrades may already have permission before this flag exists.
        if !defaults.bool(forKey: Self.promptedKey) { defaults.set(true, forKey: Self.promptedKey) }
        phase = .locating
        retried = false
        startTimer("定位响应超时，请重试。")
        manager.requestLocation()
    }

    private func startTimer(_ message: String) {
        timer?.cancel()
        timer = Task { [weak self, timeout] in
            do { try await Task.sleep(for: timeout) } catch { return }
            guard !Task.isCancelled else { return }
            self?.finish(nil, message)
        }
    }

    private func finish(_ value: Any?, _ error: String?) {
        timer?.cancel()
        timer = nil
        phase = .idle
        let handlers = pending
        pending.removeAll()
        for handler in handlers { handler(value, error) }
    }

    func authorizationChanged() {
        guard phase != .idle else { return }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            // The initial delegate notification can follow an authorized request.
            if phase == .authorizing { begin() }
        case .denied, .restricted:
            finish(nil, Self.denied)
        case .notDetermined:
            if phase == .locating { finish(["authorizationRequired": true], nil) }
        default:
            break
        }
    }

    func receivedLocation(latitude: Double, longitude: Double, accuracy: Double) {
        guard phase == .locating else { return }
        finish(["latitude": latitude, "longitude": longitude, "accuracy": accuracy], nil)
    }

    func locationFailed(temporary: Bool) {
        guard phase == .locating else { return }
        if temporary && !retried && manager.servicesEnabled {
            authorizationChanged()
            guard phase == .locating else { return }
            retried = true
            manager.requestLocation()
        } else {
            finish(nil, "暂时无法获取位置，请检查系统定位权限后重试。")
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor [weak self] in self?.authorizationChanged() }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last, location.horizontalAccuracy >= 0 else { return }
        let latitude = location.coordinate.latitude
        let longitude = location.coordinate.longitude
        let accuracy = location.horizontalAccuracy
        Task { @MainActor [weak self] in
            self?.receivedLocation(latitude: latitude, longitude: longitude, accuracy: accuracy)
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let temporary = (error as? CLError)?.code == .locationUnknown
        Task { @MainActor [weak self] in self?.locationFailed(temporary: temporary) }
    }
}
#endif

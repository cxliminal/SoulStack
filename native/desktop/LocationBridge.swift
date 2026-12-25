@preconcurrency import CoreLocation

// WKWebView does not consistently surface navigator.geolocation permission
// prompts on the macOS versions supported by SoulStack. Keep the permission
// request in the native app and return one coordinate to the page.
@MainActor
final class LocationBridge: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var reply: ((Any?, String?) -> Void)?
    private var timeout: Task<Void, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        manager.distanceFilter = kCLDistanceFilterNone
    }

    func request(replyHandler: @escaping (Any?, String?) -> Void) {
        guard reply == nil else {
            replyHandler(nil, "定位请求正在进行中，请稍候。")
            return
        }
        guard CLLocationManager.locationServicesEnabled() else {
            replyHandler(nil, "系统定位服务未开启。")
            return
        }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            begin(replyHandler)
        case .notDetermined:
            reply = replyHandler
            manager.requestWhenInUseAuthorization()
            timeout?.cancel()
            timeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 12_000_000_000)
                guard !Task.isCancelled else { return }
                self?.finish(nil, "定位权限请求超时，请重试。")
            }
        case .denied, .restricted:
            replyHandler(nil, "定位权限未开启，请在系统设置中允许 SoulStack 使用位置。")
        @unknown default:
            replyHandler(nil, "当前系统无法使用定位。")
        }
    }

    private func begin(_ handler: @escaping (Any?, String?) -> Void) {
        reply = handler
        timeout?.cancel()
        timeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 12_000_000_000)
            guard !Task.isCancelled else { return }
            self?.finish(nil, "定位响应超时，请重试。")
        }
        manager.requestLocation()
    }

    private func finish(_ value: Any?, _ error: String?) {
        timeout?.cancel()
        timeout = nil
        let handler = reply
        reply = nil
        handler?(value, error)
    }

    private func authorizationChanged(_ status: CLAuthorizationStatus) {
        guard reply != nil else { return }
        switch status {
        case .authorizedAlways, .authorizedWhenInUse:
            if let pending = reply { begin(pending) }
        case .denied, .restricted:
            finish(nil, "定位权限未开启，请在系统设置中允许 SoulStack 使用位置。")
        default:
            break
        }
    }

    private func receivedLocation(latitude: Double, longitude: Double, accuracy: Double) {
        finish([
            "latitude": latitude,
            "longitude": longitude,
            "accuracy": accuracy,
        ], nil)
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor [weak self] in self?.authorizationChanged(status) }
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
        if let locationError = error as? CLError, locationError.code == .locationUnknown {
            Task { @MainActor [weak self] in self?.manager.requestLocation() }
            return
        }
        Task { @MainActor [weak self] in
            self?.finish(nil, "暂时无法获取位置，请检查系统定位权限后重试。")
        }
    }
}

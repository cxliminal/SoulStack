import SwiftUI

@main
struct SoulStackMobileApp: App {
    @AppStorage("soulstack.serverURL") private var serverURL = ""

    var body: some Scene {
        WindowGroup {
            ContentView(serverURL: $serverURL)
        }
    }
}

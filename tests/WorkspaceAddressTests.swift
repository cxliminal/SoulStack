import Foundation

@main
enum WorkspaceAddressTests {
    static func main() {
        let initial = WorkspaceAddress("  https://workspace.example/?mobileToken=pairing#today  ")!
        precondition(initial.contains(initial.url))
        precondition(initial.contains(URL(string: "https://WORKSPACE.example:443/#tasks")!))
        precondition(!initial.contains(URL(string: "http://workspace.example/#today")!))
        precondition(!initial.contains(URL(string: "https://workspace.example:8000/")!))
        precondition(!initial.contains(URL(string: "https://workspace.example.invalid/")!))
        precondition(initial.mayOpenInBrowser(URL(string: "https://docs.example/")!))
        precondition(!initial.mayOpenInBrowser(URL(string: "https://docs.example/?mobileToken=pairing")!))
        precondition(!initial.mayOpenInBrowser(URL(string: "custom:link")!))
        let local = WorkspaceAddress("http://127.0.0.1:4761/?mobileToken=app")!
        precondition(local.contains(URL(string: "http://127.0.0.1:4761/#music")!))
        precondition(!local.contains(URL(string: "http://127.0.0.1/")!))
        for value in ["", "https:", "file:///tmp/index.html", "https://me:pass@example.org", "http://a:99999"] {
            precondition(WorkspaceAddress(value) == nil, "Invalid workspace address")
        }
        print("WorkspaceAddress passed initial navigation, pairing, routes, origins and external link checks")
    }
}

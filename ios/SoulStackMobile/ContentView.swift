import SwiftUI

struct ContentView: View {
    @Binding var serverURL: String
    @State private var draftURL = ""
    @State private var showingSettings = false

    var body: some View {
        Group {
            if let url = normalizedURL(serverURL) {
                SoulStackWebView(url: url, onSettings: { showingSettings = true })
                    .ignoresSafeArea(.container, edges: .bottom)
                    .sheet(isPresented: $showingSettings) {
                        ConnectionSettings(serverURL: $serverURL, draftURL: $draftURL)
                    }
            } else {
                ConnectionSettings(serverURL: $serverURL, draftURL: $draftURL)
            }
        }
        .onAppear {
            if draftURL.isEmpty { draftURL = serverURL }
        }
    }

    private func normalizedURL(_ value: String) -> URL? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let url = URL(string: trimmed), ["http", "https"].contains(url.scheme?.lowercased()) else {
            return nil
        }
        return url
    }
}

private struct ConnectionSettings: View {
    @Binding var serverURL: String
    @Binding var draftURL: String
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    private var canConnect: Bool {
        let value = draftURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: value), let scheme = url.scheme?.lowercased() else { return false }
        return ["http", "https"].contains(scheme) && url.host != nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("http://192.168.1.20:4761/?mobileToken=…", text: $draftURL)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                        .autocorrectionDisabled()
                        .focused($focused)
                } header: {
                    Text("SoulStack 工作区地址")
                } footer: {
                    Text("请输入完整的 SoulStack 地址。局域网地址请保留 ?mobileToken=…，令牌来自 npm run mobile:serve 输出的手机地址。")
                }

                Section {
                    Button("连接 SoulStack") {
                        let value = draftURL.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard let url = URL(string: value), ["http", "https"].contains(url.scheme?.lowercased()) else {
                            focused = true
                            return
                        }
                        serverURL = url.absoluteString
                        dismiss()
                    }
                    .disabled(!canConnect)

                    if !serverURL.isEmpty {
                        Button("清除连接地址", role: .destructive) {
                            serverURL = ""
                            draftURL = ""
                        }
                    }
                }
            }
            .navigationTitle("连接 SoulStack")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !serverURL.isEmpty {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("完成") { dismiss() }
                    }
                }
            }
        }
    }
}

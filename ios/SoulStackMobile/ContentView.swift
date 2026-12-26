import SwiftUI

struct ContentView: View {
    @Binding var serverURL: String
    @State private var draftURL = ""
    @State private var showingSettings = false

    var body: some View {
        Group {
            if let address = WorkspaceAddress(serverURL) {
                SoulStackWebView(address: address, onSettings: {
                    draftURL = serverURL
                    showingSettings = true
                })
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
}

private struct ConnectionSettings: View {
    @Binding var serverURL: String
    @Binding var draftURL: String
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    private var canConnect: Bool {
        WorkspaceAddress(draftURL) != nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("http://192.168.1.20:4761/?mobileToken=…", text: $draftURL)
                        .accessibilityIdentifier("workspace-address")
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
                        guard let address = WorkspaceAddress(draftURL) else {
                            focused = true
                            return
                        }
                        serverURL = address.url.absoluteString
                        dismiss()
                    }
                    .disabled(!canConnect)
                    .accessibilityIdentifier("workspace-connect")

                    if !serverURL.isEmpty {
                        Button("清除连接地址", role: .destructive) {
                            serverURL = ""
                            draftURL = ""
                            dismiss()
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

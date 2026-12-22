import SwiftUI
import WebKit

/// Minimal dashboard shell for the Pegboard mesh console.
///
/// Loads the mesh GUI (default http://127.0.0.1:4173) in a WKWebView.
/// A settings sheet lets the user point the app at any node's GUI URL
/// (LAN IP, tailnet address, or mesh IP).
struct ContentView: View {
    @AppStorage("guiURL") private var guiURL: String = "http://127.0.0.1:4173"
    @State private var showingSettings = false
    @State private var draftURL: String = ""
    @State private var isLoading = false

    var body: some View {
        NavigationStack {
            DashboardView(guiURL: $guiURL) {
                showingSettings = true
            }
            .navigationTitle("Pegboard")
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button {
                        draftURL = guiURL
                        showingSettings = true
                    } label: {
                        Image(systemName: "gearshape")
                    }
                }
            }
            .sheet(isPresented: $showingSettings) {
                SettingsSheet(guiURL: $guiURL, draftURL: $draftURL) {
                    showingSettings = false
                }
            }
        }
    }
}

/// WebView wrapper with pull-to-refresh and error state.
struct DashboardView: View {
    @Binding var guiURL: String
    var onConfigure: () -> Void
    @State private var webConfig: WebConfig?
    @State private var loadError: String?
    @State private var isLoading = false

    var body: some View {
        Group {
            if let cfg = webConfig {
                DashboardWebView(config: cfg, guiURL: $guiURL, onConfigure: onConfigure, loadError: $loadError, isLoading: $isLoading)
                    .overlay(alignment: .top) {
                        if isLoading {
                            ProgressView().padding(8).background(.ultraThinMaterial, in: Capsule())
                                .padding(.top, 4)
                        }
                    }
            } else {
                VStack(spacing: 16) {
                    Image(systemName: "network")
                        .font(.system(size: 44))
                        .foregroundStyle(.secondary)
                    Text("No mesh node configured")
                        .font(.headline)
                    Text("Point Pegboard at a running mesh console (the desktop app's dashboard URL), or start one on this device.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 40)
                    Button("Configure node") { onConfigure() }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
        .task {
            guard !guiURL.isEmpty else { return }
            webConfig = WebConfig(url: normalized(guiURL))
        }
    }

    private func normalized(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasPrefix("http://") || t.hasPrefix("https://") { return t }
        return "http://\(t)"
    }
}

/// UIViewRepresentable wrapping WKWebView with keyboard-aware input handling
/// so the on-screen keyboard works in the folded-laptop form factor.
struct DashboardWebView: UIViewRepresentable {
    let config: WebConfig
    @Binding var guiURL: String
    var onConfigure: () -> Void
    @Binding var loadError: String?
    @Binding var isLoading: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let wk = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        wk.navigationDelegate = context.coordinator
        wk.uiDelegate = context.coordinator
        wk.allowsBackForwardNavigationGestures = true
        wk.scrollView.keyboardDismissMode = .onDrag
        // Keep the web content area above the keyboard when the Duo folds into
        // laptop mode and the system keyboard appears.
        NotificationCenter.default.addObserver(
            context.coordinator,
            selector: #selector(Coordinator.keyboardWillShow(_:)),
            name: UIResponder.keyboardWillShowNotification,
            object: nil)
        NotificationCenter.default.addObserver(
            context.coordinator,
            selector: #selector(Coordinator.keyboardWillChange(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil)
        NotificationCenter.default.addObserver(
            context.coordinator,
            selector: #selector(Coordinator.keyboardWillHide(_:)),
            name: UIResponder.keyboardWillHideNotification,
            object: nil)
        context.coordinator.webView = wk
        if let url = URL(string: config.url) {
            wk.load(URLRequest(url: url))
        }
        return wk
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let parent: DashboardWebView
        weak var webView: WKWebView?

        init(_ parent: DashboardWebView) { self.parent = parent }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            DispatchQueue.main.async { self.parent.isLoading = true }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            DispatchQueue.main.async { self.parent.isLoading = false }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            DispatchQueue.main.async { self.parent.isLoading = false }
            report(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            DispatchQueue.main.async { self.parent.isLoading = false }
            report(error)
        }

        private func report(_ error: Error) {
            let ns = error as NSError
            DispatchQueue.main.async {
                self.parent.loadError = "Can't reach \(self.parent.config.url)\n\(ns.localizedDescription)"
            }
        }

        // Keyboard handling: when the soft keyboard appears (folded Duo /
        // laptop mode), shrink the web view so focused inputs stay visible.
        @objc func keyboardWillShow(_ note: Notification) {
            guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            adjust(for: frame.height)
        }

        @objc func keyboardWillChange(_ note: Notification) {
            guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            adjust(for: frame.height)
        }

        @objc func keyboardWillHide(_ note: Notification) {
            adjust(for: 0)
        }

        private func adjust(for height: CGFloat) {
            guard let webView else { return }
            // Simple approach: let WKWebView handle it via its own
            // keyboard-avoidance; the scroll view inset keeps inputs visible.
            webView.scrollView.contentInset.bottom = height > 0 ? height : 0
            webView.scrollView.verticalScrollIndicatorInsets = UIEdgeInsets(top: 0, left: 0, bottom: height > 0 ? height : 0, right: 0)
        }
    }
}

struct WebConfig {
    let url: String
}

/// Node configuration sheet.
struct SettingsSheet: View {
    @Binding var guiURL: String
    @Binding var draftURL: String
    var onClose: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Mesh node dashboard URL") {
                    TextField("http://192.168.1.10:4173", text: $draftURL)
                        .textContentType(.URL)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                }
                Section {
                    Text("Examples:")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text("• http://192.168.1.10:4173 (LAN)")
                        .font(.caption)
                    Text("• http://10.0.0.5:4173 (mesh)")
                        .font(.caption)
                } header: {
                    Text("Node")
                } footer: {
                    Text("Use the node's LAN IP, tailnet address, or mesh (tinc) IP. The desktop app runs the dashboard on port 4173.")
                }
            }
            .navigationTitle("Node")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let t = draftURL.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !t.isEmpty { guiURL = t.hasPrefix("http") ? t : "http://\(t)" }
                        dismiss()
                    }
                    .disabled(draftURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

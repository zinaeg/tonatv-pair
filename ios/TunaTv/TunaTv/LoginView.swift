import SwiftUI

struct LoginView: View {
    @EnvironmentObject var store: Store
    @State private var kind: AccountKind = .xtream
    @State private var server = ""
    @State private var username = ""
    @State private var password = ""
    @State private var m3uURL = ""
    @FocusState private var focusedField: Field?

    private enum Field { case server, username, password, m3u }

    private var canConnect: Bool {
        if store.isConnecting { return false }
        switch kind {
        case .xtream:
            return !server.trimmingCharacters(in: .whitespaces).isEmpty
                && !username.isEmpty && !password.isEmpty
        case .m3u:
            return m3uURL.lowercased().hasPrefix("http")
        }
    }

    var body: some View {
        ZStack {
            BackdropView()
            ScrollView {
                VStack(spacing: 22) {
                    Image("Logo")
                        .resizable().scaledToFit()
                        .frame(width: 170, height: 170)
                        .shadow(color: .black.opacity(0.6), radius: 18, y: 8)
                    Text("TunaTv")
                        .font(.largeTitle.bold())
                        .foregroundStyle(.white)
                    Text(L10n.t("Your subscription, beautifully played.",
                                "اشتراكك، يشتغل بشكل جميل."))
                        .font(.subheadline)
                        .foregroundStyle(Theme.textSecondary)

                    VStack(spacing: 14) {
                        Picker("", selection: $kind) {
                            Text("Xtream Codes").tag(AccountKind.xtream)
                            Text("M3U").tag(AccountKind.m3u)
                        }
                        .pickerStyle(.segmented)

                        if kind == .xtream {
                            field(L10n.server, text: $server, icon: "server.rack",
                                  keyboard: .URL, focus: .server)
                            field(L10n.username, text: $username, icon: "person",
                                  keyboard: .default, focus: .username)
                            SecureField(L10n.password, text: $password)
                                .textFieldStyle(LoginFieldStyle(icon: "lock"))
                                .focused($focusedField, equals: .password)
                                .submitLabel(.go)
                                .onSubmit { connect() }
                        } else {
                            field(L10n.t("M3U Playlist URL", "رابط قائمة M3U"),
                                  text: $m3uURL, icon: "link", keyboard: .URL, focus: .m3u)
                        }

                        if let error = store.connectionError {
                            Text(error)
                                .font(.footnote)
                                .foregroundStyle(.red.opacity(0.9))
                                .multilineTextAlignment(.center)
                        }

                        Button(action: connect) {
                            HStack {
                                if store.isConnecting { ProgressView().tint(.white) }
                                Text(L10n.connect).font(.headline)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                            .background(canConnect ? Theme.accent : Theme.accent.opacity(0.4),
                                        in: RoundedRectangle(cornerRadius: 12))
                            .foregroundStyle(.white)
                        }
                        .disabled(!canConnect)

                        Text(L10n.t("Your login stays on this device only.",
                                    "بيانات دخولك بتفضل على الجهاز ده بس."))
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                    }
                    .padding(20)
                    .glassCard()
                    .frame(maxWidth: 460)
                }
                .padding()
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func field(_ placeholder: String, text: Binding<String>, icon: String,
                       keyboard: UIKeyboardType, focus: Field) -> some View {
        TextField(placeholder, text: text)
            .textFieldStyle(LoginFieldStyle(icon: icon))
            .keyboardType(keyboard)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($focusedField, equals: focus)
            .submitLabel(.next)
    }

    private func connect() {
        guard canConnect else { return }
        let credentials = Credentials(
            kind: kind,
            server: server.trimmingCharacters(in: .whitespaces),
            username: username.trimmingCharacters(in: .whitespaces),
            password: password,
            m3uURL: m3uURL.trimmingCharacters(in: .whitespaces)
        )
        Task { await store.connect(with: credentials) }
    }
}

struct LoginFieldStyle: TextFieldStyle {
    let icon: String
    func _body(configuration: TextField<Self._Label>) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .foregroundStyle(Theme.textSecondary)
                .frame(width: 20)
            configuration
                .foregroundStyle(.white)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.stroke, lineWidth: 1))
    }
}

import SwiftUI
import AVKit

@main
struct ConfereApp: App {
    init() { TemporaryMedia.clear() }
    var body: some Scene { WindowGroup { ConnectionView().tint(Color(red: 0.38, green: 0.28, blue: 0.71)) } }
}

struct ConnectionView: View {
    @AppStorage("serverAddress") private var storedAddress = ""
    @State private var address = ""
    @State private var key = ""
    @State private var server: Server?
    @State private var message = ""
    @State private var connecting = false

    var body: some View {
        if let server {
            OrdersView(server: server) {
                self.server = nil
                AccessKey.clear()
                key = ""
            }
        } else {
            NavigationStack {
                Form {
                    Section {
                        TextField("https://pedidos.exemplo.com", text: $address)
                            .textContentType(.URL)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        SecureField("Chave de acesso", text: $key)
                            .textContentType(.password)
                        Button("Conectar", action: connect).disabled(connecting || address.isEmpty)
                        if connecting { ProgressView("Conectando…") }
                        if !message.isEmpty { Text(message).foregroundStyle(.red) }
                    } header: {
                        Text("Servidor de pedidos")
                    }
                }
                .navigationTitle("Confere")
                .onAppear {
                    address = storedAddress
                    key = AccessKey.get()
                    if !address.isEmpty && !key.isEmpty { connect() }
                }
            }
        }
    }

    private func connect() {
        connecting = true
        message = ""
        Task {
            defer { connecting = false }
            do {
                let connection = try Server(address: address, token: key)
                _ = try await connection.orders()
                try AccessKey.save(connection.token)
                storedAddress = connection.base.absoluteString
                server = connection
            } catch { message = error.localizedDescription }
        }
    }
}

struct OrdersView: View {
    let server: Server
    let onDisconnect: () -> Void
    @State private var records: [Order] = []
    @State private var search = ""
    @State private var creating = false
    @State private var message = ""
    @State private var loading = true

    private var filtered: [Order] {
        guard !search.isEmpty else { return records }
        return records.filter {
            [$0.buyer, $0.invoice, $0.tracking, $0.qr, $0.displayNumber]
                .contains { $0.localizedStandardContains(search) }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button { creating = true } label: {
                        Label("Cadastro em lote", systemImage: "viewfinder")
                            .fontWeight(.semibold)
                    }
                }
                Section("Pedidos") {
                    if loading { ProgressView("Buscando pedidos…") }
                    if !message.isEmpty { Text(message).foregroundStyle(.red) }
                    if !loading && message.isEmpty && filtered.isEmpty {
                        Text(search.isEmpty ? "Nenhum pedido registrado." : "Nenhum pedido encontrado.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(filtered) { order in
                        NavigationLink(value: order.id) {
                            VStack(alignment: .leading, spacing: 5) {
                                Text(order.buyer).font(.headline)
                                Text([order.displayNumber, order.tracking].filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(.subheadline).foregroundStyle(.secondary)
                                Text(order.registered.formatted(date: .numeric, time: .shortened))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            .navigationTitle("Confere")
            .searchable(text: $search, prompt: "Nome, NF ou rastreio")
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Sair", action: onDisconnect) } }
            .refreshable { await load() }
            .task { await load() }
            .navigationDestination(for: String.self) { id in
                OrderDetail(server: server, id: id, onChange: { Task { await load() } })
            }
            .sheet(isPresented: $creating) {
                NavigationStack {
                    BatchOrderView(server: server) { order in
                        records.removeAll { $0.id == order.id }
                        records.insert(order, at: 0)
                    }
                }
            }
        }
    }

    private func load() async {
        defer { loading = false }
        do {
            records = try await server.orders()
            message = ""
        } catch { message = error.localizedDescription }
    }
}

struct OrderEditor: View {
    let server: Server
    let order: Order
    let onSave: (Order?) -> Void
    @State private var fields: OrderFields
    @State private var busy = false
    @State private var message = ""
    @State private var failed = false
    @State private var capture: CaptureKind?
    @Environment(\.dismiss) private var dismiss

    init(server: Server, order: Order, onSave: @escaping (Order?) -> Void) {
        self.server = server
        self.order = order
        self.onSave = onSave
        _fields = State(initialValue: OrderFields(order))
    }

    var body: some View {
        Form {
            Section("Etiqueta de envio") {
                Button { camera() } label: { Label("Fotografar etiqueta", systemImage: "viewfinder") }
                    .disabled(busy)
                Text("Aproxime a câmera até a etiqueta inteira, incluindo o QR code, preencher a imagem. Evite reflexos.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            OrderDataFields(fields: $fields).disabled(busy)
            Section {
                if busy { ProgressView() }
                if !message.isEmpty { Text(message).foregroundStyle(failed ? Color.red : Color.secondary) }
                Button("Salvar alterações") { save() }
                    .disabled(busy || fields.buyer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .navigationTitle("Editar pedido")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() }.disabled(busy) } }
        .interactiveDismissDisabled(busy)
        .fullScreenCover(item: $capture) { mode in
            Camera(kind: mode) { result in
                capture = nil
                guard let result else { return }
                do {
                    guard case .photo(let data) = try result.get() else { throw AppError.invalidMedia }
                    read(data)
                } catch { report(error) }
            }.ignoresSafeArea()
        }
    }

    private func camera() {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            report(AppError.response("Câmera indisponível neste iPhone."))
            return
        }
        capture = .label
    }

    private func report(_ error: Error) {
        failed = true
        message = error.localizedDescription
    }

    private func read(_ data: Data) {
        busy = true
        failed = false
        message = "Lendo QR code e texto da etiqueta…"
        Task {
            defer { busy = false }
            do {
                let label = try await server.scan(data)
                fields.apply(label)
                let names = ["buyer": "nome", "address": "endereço", "invoice": "nota fiscal", "tracking": "rastreio"]
                let missing = label.review?.missing.compactMap { names[$0] } ?? []
                if label.ocr.isEmpty {
                    message = label.qr.isEmpty
                        ? "Etiqueta ilegível. Tire outra foto de perto, sem sombra ou reflexos."
                        : "QR code lido. Tire outra foto ou preencha os dados da etiqueta."
                } else if label.review?.unclear == true {
                    message = "O texto ficou pouco nítido. Confira a transcrição ou tire outra foto."
                } else {
                    message = "Etiqueta lida. Confira os dados sugeridos."
                    if !missing.isEmpty { message += " Campos para revisar: " + missing.joined(separator: ", ") + "." }
                }
            } catch { report(error) }
        }
    }

    private func save() {
        busy = true
        failed = false
        message = "Salvando…"
        Task {
            defer { busy = false }
            do {
                let updated = try await server.update(order.id, fields: fields)
                onSave(updated.order)
            } catch { report(error) }
        }
    }
}

struct OrderDataFields: View {
    @Binding var fields: OrderFields

    var body: some View {
        Section("Dados do pedido") {
            TextField("Nome do comprador", text: $fields.buyer)
            TextField("Endereço", text: $fields.address, axis: .vertical)
            TextField("Número da nota fiscal", text: $fields.invoice).keyboardType(.numbersAndPunctuation)
            TextField("Código de rastreio", text: $fields.tracking).textInputAutocapitalization(.characters)
            TextField("Conteúdo do QR code", text: $fields.qr, axis: .vertical).autocorrectionDisabled()
            DisclosureGroup("Texto transcrito") {
                TextEditor(text: $fields.ocr).frame(minHeight: 100)
            }
        }
        Section {
            Toggle("Apagar após 60 dias", isOn: $fields.autoDelete)
        } footer: {
            Text("O servidor apaga o registro e os arquivos 60 dias após o cadastro.")
        }
    }
}

struct BatchOrderView: View {
    enum Step: Int, CaseIterable {
        case label = 1, media, review
        var title: String {
            switch self {
            case .label: return "Etiqueta"
            case .media: return "Mídias"
            case .review: return "Conferir"
            }
        }
    }

    struct PendingUpload {
        let id = UUID().uuidString.lowercased()
        let captured: Captured
    }

    let server: Server
    let onSave: (Order) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var step = Step.label
    @State private var draftID = UUID().uuidString.lowercased()
    @State private var draftCreated = false
    @State private var fields = OrderFields()
    @State private var items: [Attachment] = []
    @State private var selected: Attachment?
    @State private var pending: PendingUpload?
    @State private var capture: CaptureKind?
    @State private var opening = false
    @State private var scanning = false
    @State private var uploading = false
    @State private var saving = false
    @State private var confirmDiscard = false
    @State private var usedCamera = false
    @State private var count = 0
    @State private var status = ""
    @State private var labelStatus = ""
    @State private var failed = false

    private var occupied: Bool { opening || scanning || uploading || saving }
    private var canSave: Bool {
        !occupied && pending == nil && !fields.buyer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                ForEach(Step.allCases, id: \.rawValue) { item in
                    Text("\(item.rawValue)  \(item.title)")
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .foregroundStyle(item == step ? Color.accentColor : Color.secondary)
                        .background(item == step ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.08),
                                    in: RoundedRectangle(cornerRadius: 8))
                }
            }
            .padding(.horizontal)
            .padding(.vertical, 10)
            if count > 0 {
                Text(count == 1 ? "1 pedido salvo neste lote" : "\(count) pedidos salvos neste lote")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Form {
                if step == .label { labelStep }
                if step == .media { mediaStep }
                if step == .review { reviewStep }
                if !status.isEmpty { Text(status).foregroundStyle(failed ? Color.red : Color.secondary) }
            }
        }
        .navigationTitle("Cadastro em lote")
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(draftCreated || occupied)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Encerrar") {
                    if draftCreated { confirmDiscard = true }
                    else { dismiss() }
                }.disabled(occupied)
            }
        }
        .confirmationDialog("Descartar o pedido em andamento?", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("Descartar pedido e mídias", role: .destructive) { discard() }
            Button("Continuar pedido", role: .cancel) {}
        }
        .fullScreenCover(item: $capture) { kind in
            Camera(kind: kind) { result in
                capture = nil
                guard let result else { return }
                switch result {
                case .failure(let error): report(error)
                case .success(let media):
                    if kind == .label, case .photo(let image) = media { start(image) }
                    else {
                        pending = PendingUpload(captured: media)
                        upload()
                    }
                }
            }.ignoresSafeArea()
        }
        .sheet(item: $selected) { item in
            NavigationStack { AttachmentViewer(server: server, id: draftID, item: item) }
        }
    }

    private var labelStep: some View {
        Section("Etiqueta de envio") {
            Button { camera(.label) } label: {
                Label("Fotografar etiqueta", systemImage: "viewfinder").fontWeight(.semibold)
            }.disabled(occupied)
            Button(draftCreated ? "Continuar para mídias" : "Continuar sem foto") { start(nil) }.disabled(occupied)
            if opening { ProgressView("Abrindo pedido…") }
        }
    }

    private var mediaStep: some View {
        Group {
            Section("Fotos e vídeos") {
                Button { camera(.photo) } label: { Label("Tirar foto", systemImage: "camera") }
                    .disabled(uploading || pending != nil)
                Button { camera(.video) } label: { Label("Gravar vídeo", systemImage: "video") }
                    .disabled(uploading || pending != nil)
                if uploading { ProgressView("Comprimindo e enviando…") }
                if scanning { ProgressView("Lendo etiqueta…") }
                if let pending, !uploading {
                    Button("Reenviar arquivo") { upload() }
                    Button("Remover da fila", role: .destructive) {
                        clean(pending)
                        self.pending = nil
                        status = ""
                    }
                }
                ForEach(items) { item in
                    Button { selected = item } label: {
                        Label(item.name, systemImage: item.isVideo ? "play.rectangle" : "photo")
                    }
                    .swipeActions {
                        Button("Remover", role: .destructive) { remove(item) }.disabled(uploading)
                    }
                }
            }
            Section {
                Button("Conferir pedido") { go(.review) }
                    .fontWeight(.semibold)
                    .disabled(occupied || pending != nil)
                Button("Rever etiqueta") { go(.label) }.disabled(occupied || pending != nil)
            }
        }
    }

    private var reviewStep: some View {
        Group {
            Section {
                Text(items.count == 1 ? "1 arquivo enviado" : "\(items.count) arquivos enviados")
                if !labelStatus.isEmpty { Text(labelStatus).font(.footnote).foregroundStyle(.secondary) }
                Button("Voltar às mídias") { go(.media) }.disabled(occupied)
            }
            OrderDataFields(fields: $fields).disabled(occupied)
            Section {
                Button("Salvar e próxima") { save(next: true) }.fontWeight(.semibold).disabled(!canSave)
                Button("Salvar e encerrar") { save(next: false) }.disabled(!canSave)
                if saving { ProgressView("Salvando…") }
            }
        }
    }

    private func go(_ step: Step) {
        status = ""
        failed = false
        self.step = step
    }

    private func camera(_ mode: CaptureKind) {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            report(AppError.response("Câmera indisponível neste iPhone."))
            return
        }
        capture = mode
    }

    private func start(_ image: Data?) {
        opening = true
        status = ""
        Task {
            do {
                if !draftCreated {
                    let draft = try await server.createDraft(draftID)
                    draftCreated = true
                    items = draft.media
                }
                scanning = image != nil
                opening = false
                go(.media)
                if let image {
                    usedCamera = true
                    do {
                        let result = try await server.scan(image)
                        fields.apply(result)
                        labelStatus = result.ocr.isEmpty || result.review?.unclear == true
                            ? "Confira o texto e complete os campos em branco."
                            : "Etiqueta lida. Confira os dados sugeridos."
                    } catch {
                        labelStatus = "Não foi possível ler a etiqueta. Revise os dados ou tire outra foto."
                    }
                }
            } catch { report(error) }
            opening = false
            scanning = false
        }
    }

    private func upload() {
        guard let pending, !uploading else { return }
        uploading = true
        status = ""
        Task {
            defer { uploading = false }
            do {
                let item: Attachment
                switch pending.captured {
                case .photo(let data):
                    item = try await server.uploadPhoto(data, order: draftID, uploadID: pending.id)
                case .video(let source):
                    let compressed = try await TemporaryMedia.compressedVideo(source)
                    defer { try? FileManager.default.removeItem(at: compressed) }
                    item = try await server.uploadVideo(compressed, order: draftID, uploadID: pending.id)
                }
                if !items.contains(where: { $0.id == item.id }) { items.append(item) }
                clean(pending)
                self.pending = nil
                failed = false
                status = "Arquivo enviado."
            } catch { report(error) }
        }
    }

    private func clean(_ item: PendingUpload) {
        if case .video(let file) = item.captured { try? FileManager.default.removeItem(at: file) }
    }

    private func remove(_ item: Attachment) {
        uploading = true
        Task {
            defer { uploading = false }
            do {
                try await server.removeDraftMedia(item, order: draftID)
                items.removeAll { $0.id == item.id }
                failed = false
                status = "Arquivo removido."
            } catch { report(error) }
        }
    }

    private func save(next: Bool) {
        saving = true
        status = ""
        Task {
            defer { saving = false }
            do {
                let order = try await server.saveDraft(draftID, fields: fields)
                onSave(order)
                count += 1
                if next {
                    draftID = UUID().uuidString.lowercased()
                    draftCreated = false
                    fields = OrderFields()
                    items = []
                    labelStatus = ""
                    go(.label)
                    if usedCamera { camera(.label) }
                    usedCamera = false
                } else { dismiss() }
            } catch { report(error) }
        }
    }

    private func discard() {
        saving = true
        Task {
            defer { saving = false }
            do {
                if draftCreated { try await server.discardDraft(draftID) }
                if let pending { clean(pending) }
                dismiss()
            } catch { report(error) }
        }
    }

    private func report(_ error: Error) {
        failed = true
        status = error.localizedDescription
    }
}

struct OrderDetail: View {
    let server: Server
    let id: String
    let onChange: () -> Void
    @State private var order: Order?
    @State private var message = ""
    @State private var failed = false
    @State private var busy = false
    @State private var capture: CaptureKind?
    @State private var editing = false
    @State private var viewing: Attachment?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            if let order {
                Section("Fotos e vídeos") {
                    Button { camera(.photo) } label: { Label("Tirar foto", systemImage: "camera") }.disabled(busy)
                    Button { camera(.video) } label: { Label("Gravar vídeo", systemImage: "video") }.disabled(busy)
                    if order.media.isEmpty && !busy { Text("Nenhum arquivo anexado.").foregroundStyle(.secondary) }
                    ForEach(order.media) { item in
                        Button { viewing = item } label: {
                            Label(item.name, systemImage: item.isVideo ? "play.rectangle" : "photo")
                        }
                    }
                }
                Section("Dados do pedido") {
                    record("Comprador", order.buyer)
                    record("Endereço", order.address)
                    record("Nota fiscal", order.invoice)
                    record("Rastreio", order.tracking)
                    if !order.qr.isEmpty { record("Conteúdo do QR code", order.qr) }
                    record("Registrado em", order.registered.formatted(date: .numeric, time: .shortened))
                    if let expires = order.expiration {
                        record("Apagar em", expires.formatted(date: .numeric, time: .shortened))
                    }
                }
            }
            if busy { ProgressView() }
            if !message.isEmpty { Text(message).foregroundStyle(failed ? Color.red : Color.secondary) }
        }
        .navigationTitle(order?.displayNumber ?? "Pedido")
        .navigationBarBackButtonHidden(busy)
        .toolbar {
            if order != nil { ToolbarItem(placement: .topBarTrailing) { Button("Editar") { editing = true }.disabled(busy) } }
        }
        .task { await load() }
        .refreshable { await load() }
        .sheet(isPresented: $editing) {
            if let order {
                NavigationStack {
                    OrderEditor(server: server, order: order) { updated in
                        self.order = updated
                        editing = false
                        onChange()
                        if updated == nil { dismiss() }
                    }
                }
            }
        }
        .sheet(item: $viewing) { item in
            NavigationStack { AttachmentViewer(server: server, id: id, item: item) }
        }
        .fullScreenCover(item: $capture) { mode in
            Camera(kind: mode) { result in
                capture = nil
                guard let result else { return }
                do { upload(try result.get()) } catch { report(error) }
            }.ignoresSafeArea()
        }
    }

    private func record(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(value.isEmpty ? "—" : value).textSelection(.enabled)
        }
    }

    private func load() async {
        do { order = try await server.order(id) }
        catch { report(error) }
    }

    private func report(_ error: Error) {
        failed = true
        message = error.localizedDescription
    }

    private func camera(_ kind: CaptureKind) {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            report(AppError.response("Câmera indisponível neste iPhone."))
            return
        }
        capture = kind
    }

    private func upload(_ captured: Captured) {
        busy = true
        failed = false
        message = "Comprimindo e enviando para o servidor…"
        Task {
            defer { busy = false }
            do {
                switch captured {
                case .photo(let data): try await server.uploadPhoto(data, order: id)
                case .video(let source):
                    defer { try? FileManager.default.removeItem(at: source) }
                    let file = try await TemporaryMedia.compressedVideo(source)
                    defer { try? FileManager.default.removeItem(at: file) }
                    try await server.uploadVideo(file, order: id)
                }
                message = "Arquivo salvo no servidor."
                await load()
                onChange()
            } catch {
                report(AppError.response(error.localizedDescription + " Capture novamente para reenviar."))
            }
        }
    }
}

struct AttachmentViewer: View {
    let server: Server
    let id: String
    let item: Attachment
    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var file: URL?
    @State private var player: AVPlayer?
    @State private var message = ""

    var body: some View {
        Group {
            if let image {
                ScrollView([.vertical, .horizontal]) {
                    Image(uiImage: image).resizable().scaledToFit()
                        .containerRelativeFrame(.horizontal)
                }
            } else if let player {
                VideoPlayer(player: player)
            } else if !message.isEmpty {
                Text(message).foregroundStyle(.red).padding()
            } else {
                ProgressView("Abrindo arquivo…")
            }
        }
        .navigationTitle(item.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fechar") { dismiss() } } }
        .task {
            do {
                if item.isVideo {
                    let media = try await server.video(item, order: id)
                    if Task.isCancelled { try? FileManager.default.removeItem(at: media); return }
                    file = media
                    player = AVPlayer(url: media)
                } else {
                    let data = try await server.photo(item, order: id)
                    guard let photo = UIImage(data: data) else { throw AppError.invalidMedia }
                    image = photo
                }
            } catch {
                if !Task.isCancelled { message = error.localizedDescription }
            }
        }
        .onDisappear {
            player?.pause()
            player = nil
            if let file { try? FileManager.default.removeItem(at: file) }
        }
    }
}

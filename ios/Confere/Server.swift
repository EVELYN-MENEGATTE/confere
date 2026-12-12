import Foundation
import Security

struct Attachment: Codable, Identifiable {
    let id: String
    let type: String
    let name: String
    let bytes: Int
    var isVideo: Bool { type == "video" }
}

struct Order: Codable, Identifiable {
    let id: String
    let number: Int
    let buyer: String
    let address: String
    let invoice: String
    let tracking: String
    let qr: String
    let ocr: String
    let created_at: Double
    let expires_at: Double?
    let media: [Attachment]

    var registered: Date { Date(timeIntervalSince1970: created_at / 1000) }
    var expiration: Date? { expires_at.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var displayNumber: String { String(format: "#%04d", number) }
}

struct OrderFields: Codable {
    var buyer = ""
    var address = ""
    var invoice = ""
    var tracking = ""
    var qr = ""
    var ocr = ""
    var autoDelete = false

    init() {}

    init(_ order: Order) {
        buyer = order.buyer
        address = order.address
        invoice = order.invoice
        tracking = order.tracking
        qr = order.qr
        ocr = order.ocr
        autoDelete = order.expiration != nil
    }

    mutating func apply(_ scan: LabelScan) {
        if !scan.buyer.isEmpty { buyer = scan.buyer }
        if !scan.address.isEmpty { address = scan.address }
        if !scan.invoice.isEmpty { invoice = scan.invoice }
        if !scan.tracking.isEmpty { tracking = scan.tracking }
        if !scan.qr.isEmpty { qr = scan.qr }
        if !scan.ocr.isEmpty { ocr = scan.ocr }
    }
}

struct LabelScan: Decodable {
    struct Review: Decodable {
        let unclear: Bool
        let missing: [String]
    }

    let buyer: String
    let address: String
    let invoice: String
    let tracking: String
    let qr: String
    let ocr: String
    let review: Review?
}

enum AppError: LocalizedError {
    case response(String)
    case invalidServer
    case invalidMedia

    var errorDescription: String? {
        switch self {
        case .response(let message): return message
        case .invalidServer: return "Informe o endereço HTTPS do servidor, sem usuário, senha ou parâmetros."
        case .invalidMedia: return "Não foi possível preparar o arquivo. Tente capturar novamente."
        }
    }
}

struct Server {
    private struct Failure: Decodable { let error: String }
    struct Update: Decodable {
        let order: Order?
        init(from decoder: Decoder) throws {
            if let decoded = try? decoder.singleValueContainer().decode(Order.self) {
                order = decoded
            } else {
                struct Result: Decodable { let deleted: Bool }
                let result = try decoder.singleValueContainer().decode(Result.self)
                guard result.deleted else { throw AppError.response("Resposta inválida do servidor.") }
                order = nil
            }
        }
    }

    let base: URL
    let token: String
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 16 * 60
        config.timeoutIntervalForResource = 45 * 60
        return URLSession(configuration: config)
    }()

    init(address: String, token: String) throws {
        guard let parts = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              let url = parts.url else { throw AppError.invalidServer }
        self.base = url
        self.token = token.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func request(_ path: String, _ method: String = "GET", query: [URLQueryItem] = []) -> URLRequest {
        let url = base.appendingPathComponent("api").appendingPathComponent(path)
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        if !query.isEmpty { parts.queryItems = query }
        var request = URLRequest(url: parts.url!)
        request.httpMethod = method
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        return request
    }

    private func verify(_ response: URLResponse, data: Data? = nil) throws {
        guard let http = response as? HTTPURLResponse else { throw AppError.response("Resposta inválida do servidor.") }
        guard (200..<300).contains(http.statusCode) else {
            let detail = data.flatMap { try? JSONDecoder().decode(Failure.self, from: $0).error }
            throw AppError.response(detail ?? "Não foi possível concluir a operação (HTTP \(http.statusCode)).")
        }
    }

    private func json<Value: Decodable>(_ request: URLRequest) async throws -> Value {
        let (data, response) = try await Self.session.data(for: request)
        try verify(response, data: data)
        return try JSONDecoder().decode(Value.self, from: data)
    }

    func orders() async throws -> [Order] { try await json(request("orders")) }

    func order(_ id: String) async throws -> Order { try await json(request("orders/" + id)) }

    private func encode(_ fields: OrderFields, into request: URLRequest) throws -> URLRequest {
        var request = request
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(fields)
        return request
    }

    func createDraft(_ id: String) async throws -> Order {
        struct Input: Encodable { let id: String }
        var call = request("drafts", "POST")
        call.setValue("application/json", forHTTPHeaderField: "Content-Type")
        call.httpBody = try JSONEncoder().encode(Input(id: id))
        return try await json(call)
    }

    func saveDraft(_ id: String, fields: OrderFields) async throws -> Order {
        try await json(encode(fields, into: request("drafts/" + id + "/save", "POST")))
    }

    private struct Deletion: Decodable { let deleted: Bool }

    func discardDraft(_ id: String) async throws {
        let _: Deletion = try await json(request("drafts/" + id, "DELETE"))
    }

    func removeDraftMedia(_ item: Attachment, order: String) async throws {
        let _: Deletion = try await json(request("orders/\(order)/media/\(item.id)", "DELETE"))
    }

    func update(_ id: String, fields: OrderFields) async throws -> Update {
        try await json(encode(fields, into: request("orders/" + id, "PATCH")))
    }

    func scan(_ photo: Data) async throws -> LabelScan {
        var request = request("scan", "POST")
        request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await Self.session.upload(for: request, from: photo)
        try verify(response, data: data)
        return try JSONDecoder().decode(LabelScan.self, from: data)
    }

    private func mediaRequest(_ order: String, type: String, uploadID: String?) -> URLRequest {
        let photo = type == "photo"
        var query = [
            URLQueryItem(name: "type", value: type),
            URLQueryItem(name: "name", value: photo ? "Foto do produto" : "Vídeo do produto")
        ]
        if let uploadID {
            query.append(URLQueryItem(name: "upload_id", value: uploadID))
            query.append(URLQueryItem(name: "draft", value: "1"))
        }
        var call = request("orders/\(order)/media", "POST", query: query)
        call.setValue(photo ? "image/jpeg" : "video/mp4", forHTTPHeaderField: "Content-Type")
        return call
    }

    @discardableResult
    func uploadPhoto(_ photo: Data, order: String, uploadID: String? = nil) async throws -> Attachment {
        let call = mediaRequest(order, type: "photo", uploadID: uploadID)
        let (data, response) = try await Self.session.upload(for: call, from: photo)
        try verify(response, data: data)
        return try JSONDecoder().decode(Attachment.self, from: data)
    }

    @discardableResult
    func uploadVideo(_ file: URL, order: String, uploadID: String? = nil) async throws -> Attachment {
        let call = mediaRequest(order, type: "video", uploadID: uploadID)
        let (data, response) = try await Self.session.upload(for: call, fromFile: file)
        try verify(response, data: data)
        return try JSONDecoder().decode(Attachment.self, from: data)
    }

    func photo(_ item: Attachment, order: String) async throws -> Data {
        let (data, response) = try await Self.session.data(for: request("orders/\(order)/media/\(item.id)"))
        try verify(response, data: data)
        return data
    }

    func video(_ item: Attachment, order: String) async throws -> URL {
        let (source, response) = try await Self.session.download(for: request("orders/\(order)/media/\(item.id)"))
        defer { try? FileManager.default.removeItem(at: source) }
        try verify(response)
        let destination = try TemporaryMedia.file(extension: "mp4")
        try FileManager.default.moveItem(at: source, to: destination)
        return destination
    }
}

enum AccessKey {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "Confere",
         kSecAttrAccount as String: "Servidor"]
    }

    static func get() -> String {
        var attributes = query
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(attributes as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    static func save(_ key: String) throws {
        let content = Data(key.utf8)
        let updated = SecItemUpdate(query as CFDictionary, [kSecValueData as String: content] as CFDictionary)
        if updated == errSecSuccess { return }
        var attributes = query
        attributes[kSecValueData as String] = content
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard updated == errSecItemNotFound, SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else {
            throw AppError.response("Não foi possível guardar a chave no iPhone.")
        }
    }

    static func clear() { SecItemDelete(query as CFDictionary) }
}

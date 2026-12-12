import SwiftUI
import AVFoundation
import UniformTypeIdentifiers

enum TemporaryMedia {
    private static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("ConfereMedia", isDirectory: true)

    static func clear() { try? FileManager.default.removeItem(at: folder) }

    static func file(extension suffix: String) throws -> URL {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(UUID().uuidString).appendingPathExtension(suffix)
    }

    static func compressedVideo(_ source: URL) async throws -> URL {
        let asset = AVURLAsset(url: source)
        let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset1920x1080)
            ?? AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetMediumQuality)
        guard let export, export.supportedFileTypes.contains(.mp4) else { throw AppError.invalidMedia }
        let output = try file(extension: "mp4")
        export.outputURL = output
        export.outputFileType = .mp4
        export.shouldOptimizeForNetworkUse = true
        await export.export()
        guard export.status == .completed else {
            try? FileManager.default.removeItem(at: output)
            throw export.error ?? AppError.invalidMedia
        }
        return output
    }
}

enum CaptureKind: String, Identifiable {
    case label, photo, video
    var id: String { rawValue }
}

enum Captured {
    case photo(Data)
    case video(URL)
}

struct Camera: UIViewControllerRepresentable {
    let kind: CaptureKind
    let completion: (Result<Captured, Error>?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [kind == .video ? UTType.movie.identifier : UTType.image.identifier]
        picker.cameraCaptureMode = kind == .video ? .video : .photo
        picker.videoQuality = .typeHigh
        picker.videoMaximumDuration = .greatestFiniteMagnitude
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let camera: Camera
        init(_ camera: Camera) { self.camera = camera }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { camera.completion(nil) }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            do {
                if let source = info[.mediaURL] as? URL {
                    defer { try? FileManager.default.removeItem(at: source) }
                    let file = try TemporaryMedia.file(extension: source.pathExtension.isEmpty ? "mov" : source.pathExtension)
                    try FileManager.default.copyItem(at: source, to: file)
                    camera.completion(.success(.video(file)))
                    return
                }
                guard let image = info[.originalImage] as? UIImage else { throw AppError.invalidMedia }
                let format = UIGraphicsImageRendererFormat()
                format.scale = image.scale
                format.opaque = true
                let oriented = UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
                    image.draw(in: CGRect(origin: .zero, size: image.size))
                }
                var photo: Data?
                let qualities: [CGFloat] = camera.kind == .label ? [0.92] : [0.85, 0.74, 0.63, 0.52]
                for quality in qualities {
                    photo = oriented.jpegData(compressionQuality: quality)
                    if photo.map({ $0.count <= 1_000_000 }) == true { break }
                }
                guard let photo else { throw AppError.invalidMedia }
                camera.completion(.success(.photo(photo)))
            } catch {
                camera.completion(.failure(error))
            }
        }
    }
}

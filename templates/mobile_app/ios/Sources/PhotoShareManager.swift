import Photos
import UIKit

final class PhotoShareManager: NSObject {
    private var saveCompletion: (([String: Any]) -> Void)?

    func savePhoto(pngBase64: String, completion: @escaping ([String: Any]) -> Void) {
        guard let image = Self.decodeImage(from: pngBase64) else {
            completion(["ok": false, "error": "invalid_image"])
            return
        }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { [weak self] status in
            guard let self = self else { return }
            guard status == .authorized || status == .limited else {
                DispatchQueue.main.async {
                    completion(["ok": false, "error": "permission_denied"])
                }
                return
            }
            DispatchQueue.main.async {
                self.saveCompletion = completion
                UIImageWriteToSavedPhotosAlbum(
                    image,
                    self,
                    #selector(self.image(_:didFinishSavingWithError:contextInfo:)),
                    nil
                )
            }
        }
    }

    func sharePhoto(
        pngBase64: String,
        caption: String,
        from viewController: UIViewController?,
        completion: @escaping ([String: Any]) -> Void
    ) {
        guard let image = Self.decodeImage(from: pngBase64), let presenter = viewController else {
            completion(["ok": false, "error": "invalid_image"])
            return
        }
        var items: [Any] = [image]
        if !caption.isEmpty {
            items.append(caption)
        }
        let activity = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let pop = activity.popoverPresentationController {
            pop.sourceView = presenter.view
            pop.sourceRect = CGRect(
                x: presenter.view.bounds.midX,
                y: presenter.view.bounds.midY,
                width: 1,
                height: 1
            )
            pop.permittedArrowDirections = []
        }
        presenter.present(activity, animated: true) {
            completion(["ok": true])
        }
    }

    @objc private func image(
        _ image: UIImage,
        didFinishSavingWithError error: Error?,
        contextInfo: UnsafeRawPointer
    ) {
        let cb = saveCompletion
        saveCompletion = nil
        if let err = error {
            cb?(["ok": false, "error": err.localizedDescription])
        } else {
            cb?(["ok": true])
        }
    }

    private static func decodeImage(from raw: String) -> UIImage? {
        let stripped: String
        if let idx = raw.range(of: "base64,") {
            stripped = String(raw[idx.upperBound...])
        } else {
            stripped = raw
        }
        guard let data = Data(base64Encoded: stripped, options: .ignoreUnknownCharacters) else {
            return nil
        }
        return UIImage(data: data)
    }
}

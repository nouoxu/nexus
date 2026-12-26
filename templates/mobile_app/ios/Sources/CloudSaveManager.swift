import Foundation

final class CloudSaveManager {
    private static let cloudKey = "nexus_cloud_save_v1"
    private let store = NSUbiquitousKeyValueStore.default

    init() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleExternalChange(_:)),
            name: NSUbiquitousKeyValueStore.didChangeExternallyNotification,
            object: store
        )
        store.synchronize()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    func load() -> String {
        store.synchronize()
        return store.string(forKey: Self.cloudKey) ?? ""
    }

    func save(_ payload: String) -> Bool {
        store.set(payload, forKey: Self.cloudKey)
        return store.synchronize()
    }

    @objc private func handleExternalChange(_ notification: Notification) {
        store.synchronize()
    }
}

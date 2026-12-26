import AVFoundation
import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private weak var webViewController: NexusWebViewController?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        configureAmbientAudioSession()

        let win = UIWindow(windowScene: windowScene)
        let rootVC = NexusWebViewController()
        self.webViewController = rootVC
        win.rootViewController = rootVC
        win.backgroundColor = UIColor(red: 0.027, green: 0.051, blue: 0.098, alpha: 1.0)
        win.makeKeyAndVisible()
        self.window = win
    }

    func sceneWillResignActive(_ scene: UIScene) {
        webViewController?.notifyLifecycle("pause")
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        webViewController?.notifyLifecycle("pause")
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        configureAmbientAudioSession()
        webViewController?.notifyLifecycle("resume")
    }

    private func configureAmbientAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.ambient, options: [.mixWithOthers])
            try session.setActive(true)
        } catch {
            // Non-fatal on Simulator or restricted audio routes.
        }
    }
}

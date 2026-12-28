import AVFoundation
import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private weak var metalVC: NexusMetalViewController?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        configureAudioSession()

        let win = UIWindow(windowScene: windowScene)
        let rootVC = NexusMetalViewController()
        self.metalVC = rootVC
        win.rootViewController = rootVC
        win.backgroundColor = UIColor(red: 0.027, green: 0.051, blue: 0.098, alpha: 1.0)
        win.makeKeyAndVisible()
        self.window = win
    }

    func sceneWillResignActive(_ scene: UIScene) {
        metalVC?.setPaused(true)
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        metalVC?.setPaused(true)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        configureAudioSession()
        metalVC?.setPaused(false)
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.ambient, options: [.mixWithOthers])
            try session.setActive(true)
        } catch {
            // Non-fatal on Simulator or restricted routes.
        }
    }
}

import GameKit
import UIKit

final class GameCenterManager: NSObject, GKGameCenterControllerDelegate {
    private let config: NexusRuntimeConfig
    private var authenticating = false

    init(config: NexusRuntimeConfig) {
        self.config = config
        super.init()
    }

    func signIn(from viewController: UIViewController?, completion: @escaping ([String: Any]) -> Void) {
        let local = GKLocalPlayer.local
        if local.isAuthenticated {
            completion(["signedIn": true, "playerId": local.gamePlayerID])
            return
        }
        guard !authenticating else {
            completion(["signedIn": false, "playerId": ""])
            return
        }
        authenticating = true
        local.authenticateHandler = { [weak self, weak viewController] authVC, error in
            guard let self = self else { return }
            self.authenticating = false
            if let vc = authVC, let presenter = viewController, presenter.presentedViewController == nil {
                presenter.present(vc, animated: true)
                return
            }
            if error != nil || !local.isAuthenticated {
                completion(["signedIn": false, "playerId": ""])
                return
            }
            completion(["signedIn": true, "playerId": local.gamePlayerID])
        }
    }

    func unlockAchievement(logicalId: String, completion: @escaping (Bool) -> Void) {
        let mappedId = config.iosAchievementId(for: logicalId)
        guard !mappedId.isEmpty, GKLocalPlayer.local.isAuthenticated else {
            completion(false)
            return
        }
        let achievement = GKAchievement(identifier: mappedId)
        achievement.percentComplete = 100.0
        achievement.showsCompletionBanner = true
        GKAchievement.report([achievement]) { error in
            completion(error == nil)
        }
    }

    func submitScore(logicalBoardId: String, score: Int, completion: @escaping (Bool) -> Void) {
        let mappedId = config.iosLeaderboardId(for: logicalBoardId)
        guard !mappedId.isEmpty, GKLocalPlayer.local.isAuthenticated else {
            completion(false)
            return
        }
        GKLeaderboard.submitScore(
            score,
            context: 0,
            player: GKLocalPlayer.local,
            leaderboardIDs: [mappedId]
        ) { error in
            completion(error == nil)
        }
    }

    func showAchievements(from viewController: UIViewController?) -> Bool {
        guard let presenter = viewController, GKLocalPlayer.local.isAuthenticated else {
            return false
        }
        let gcVC = GKGameCenterViewController(state: .achievements)
        gcVC.gameCenterDelegate = self
        gcVC.modalPresentationStyle = .formSheet
        presenter.present(gcVC, animated: true)
        return true
    }

    func showLeaderboard(logicalBoardId: String, from viewController: UIViewController?) -> Bool {
        guard let presenter = viewController, GKLocalPlayer.local.isAuthenticated else {
            return false
        }
        let mappedId = config.iosLeaderboardId(for: logicalBoardId)
        let gcVC: GKGameCenterViewController
        if !mappedId.isEmpty {
            gcVC = GKGameCenterViewController(leaderboardID: mappedId, playerScope: .global, timeScope: .allTime)
        } else {
            gcVC = GKGameCenterViewController(state: .leaderboards)
        }
        gcVC.gameCenterDelegate = self
        gcVC.modalPresentationStyle = .formSheet
        presenter.present(gcVC, animated: true)
        return true
    }

    func gameCenterViewControllerDidFinish(_ gameCenterViewController: GKGameCenterViewController) {
        gameCenterViewController.dismiss(animated: true)
    }
}

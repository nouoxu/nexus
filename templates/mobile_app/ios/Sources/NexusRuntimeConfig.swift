import Foundation

struct NexusStoreIdEntry: Codable {
    let logicalId: String
    let iosId: String
    let androidId: String

    enum CodingKeys: String, CodingKey {
        case logicalId = "logical_id"
        case iosId = "ios_id"
        case androidId = "android_id"
    }
}

struct NexusRuntimeConfig: Codable {
    let protocolVersion: String
    let appName: String
    let iosBundleId: String
    let androidApplicationId: String
    let monetizationMode: String
    let unlockProductId: String
    let trialContentLimit: Int
    let restorePurchasesEnabled: Bool
    let adFree: Bool
    let supportsIpad: Bool
    let phoneMaxRenderPixels: Int
    let tabletMaxRenderPixels: Int
    let enableGyroParallax: Bool
    let defaultLocale: String
    let supportedLocales: [String]
    let achievements: [NexusStoreIdEntry]
    let leaderboards: [NexusStoreIdEntry]

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol"
        case appName
        case iosBundleId
        case androidApplicationId
        case monetizationMode
        case unlockProductId
        case trialContentLimit
        case restorePurchasesEnabled
        case adFree
        case supportsIpad
        case phoneMaxRenderPixels
        case tabletMaxRenderPixels
        case enableGyroParallax
        case defaultLocale
        case supportedLocales
        case achievements
        case leaderboards
    }

    static func load(from wwwRoot: URL) -> NexusRuntimeConfig {
        let cfgUrl = wwwRoot.appendingPathComponent("mobile_runtime_config.json")
        if let data = try? Data(contentsOf: cfgUrl),
           let parsed = try? JSONDecoder().decode(NexusRuntimeConfig.self, from: data) {
            return parsed
        }
        return NexusRuntimeConfig(
            protocolVersion: "NXMB1",
            appName: Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "NexusApp",
            iosBundleId: Bundle.main.bundleIdentifier ?? "",
            androidApplicationId: "",
            monetizationMode: "paid",
            unlockProductId: "",
            trialContentLimit: 0,
            restorePurchasesEnabled: true,
            adFree: true,
            supportsIpad: true,
            phoneMaxRenderPixels: 1_382_400,
            tabletMaxRenderPixels: 4_194_304,
            enableGyroParallax: true,
            defaultLocale: "en",
            supportedLocales: ["en"],
            achievements: [],
            leaderboards: []
        )
    }

    func iosAchievementId(for logicalId: String) -> String {
        if let match = achievements.first(where: { $0.logicalId == logicalId }) {
            return match.iosId
        }
        return logicalId
    }

    func iosLeaderboardId(for logicalId: String) -> String {
        if let match = leaderboards.first(where: { $0.logicalId == logicalId }) {
            return match.iosId
        }
        return logicalId
    }
}

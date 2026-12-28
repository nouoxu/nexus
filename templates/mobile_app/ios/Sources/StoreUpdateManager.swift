import Foundation
import UIKit

final class StoreUpdateManager {
    private let bundleId: String
    private let localVersion: String
    private var storeUrl: URL?
    private var inFlight = false
    private let onResult: (Int32, String) -> Void

    init(bundleId: String, onResult: @escaping (Int32, String) -> Void) {
        self.bundleId = bundleId
        self.localVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0.0"
        self.onResult = onResult
    }

    func checkForUpdate() {
        guard !inFlight, !bundleId.isEmpty else { return }
        inFlight = true
        onResult(1, "") // UPDATE_CHECKING
        let cc = currentCountryCode()
        queryLookup(countryCode: cc, allowRetryWithoutCountry: cc != nil)
    }

    func openStore() {
        guard let url = storeUrl else { return }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }

    private func currentCountryCode() -> String? {
        let raw: String?
        if #available(iOS 16.0, *) {
            raw = Locale.current.region?.identifier
        } else {
            raw = Locale.current.regionCode
        }
        guard let code = raw?.lowercased(), code.count == 2,
              code.allSatisfy({ $0.isASCII && $0.isLetter }) else {
            return nil
        }
        return code
    }

    private func queryLookup(countryCode: String?, allowRetryWithoutCountry: Bool) {
        var comps = URLComponents(string: "https://itunes.apple.com/lookup")
        var items = [URLQueryItem(name: "bundleId", value: bundleId)]
        if let cc = countryCode {
            items.append(URLQueryItem(name: "country", value: cc))
        }
        comps?.queryItems = items
        guard let url = comps?.url else {
            finish(4, "")
            return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6.0)
        req.httpMethod = "GET"
        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            guard let self = self else { return }
            if error != nil {
                self.finish(4, "")
                return
            }
            if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                self.finish(4, "")
                return
            }
            guard let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let results = obj["results"] as? [[String: Any]] else {
                self.finish(4, "")
                return
            }
            if results.isEmpty {
                if allowRetryWithoutCountry {
                    self.queryLookup(countryCode: nil, allowRetryWithoutCountry: false)
                    return
                }
                self.finish(4, "")
                return
            }
            let entry = results[0]
            guard let remoteVer = entry["version"] as? String, !remoteVer.isEmpty else {
                self.finish(4, "")
                return
            }
            if let viewUrlStr = entry["trackViewUrl"] as? String, let parsed = URL(string: viewUrlStr) {
                self.storeUrl = parsed
            } else if let trackId = entry["trackId"] as? Int {
                self.storeUrl = URL(string: "https://apps.apple.com/app/id\(trackId)")
            }
            if Self.isNewerSemver(remoteVer, than: self.localVersion) {
                self.finish(2, remoteVer) // UPDATE_AVAILABLE
            } else {
                self.finish(3, "") // UPDATE_UP_TO_DATE
            }
        }.resume()
    }

    private func finish(_ status: Int32, _ version: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.inFlight = false
            self.onResult(status, version)
        }
    }

    private static func parseVersionParts(_ raw: String) -> [Int] {
        var s = raw
        if s.hasPrefix("v") || s.hasPrefix("V") {
            s.removeFirst()
        }
        var parts: [Int] = []
        var val = 0
        var hasDigit = false
        for ch in s.utf8 {
            if ch >= 48 && ch <= 57 {
                val = val * 10 + Int(ch - 48)
                hasDigit = true
            } else if ch == 46 {
                if !hasDigit { break }
                parts.append(val)
                val = 0
                hasDigit = false
            } else {
                break
            }
        }
        if hasDigit {
            parts.append(val)
        }
        return parts
    }

    static func isNewerSemver(_ remote: String, than local: String) -> Bool {
        let r = parseVersionParts(remote)
        if r.isEmpty { return false }
        let l = parseVersionParts(local)
        let count = max(r.count, l.count)
        for i in 0..<count {
            let rv = i < r.count ? r[i] : 0
            let lv = i < l.count ? l[i] : 0
            if rv > lv { return true }
            if rv < lv { return false }
        }
        return false
    }
}

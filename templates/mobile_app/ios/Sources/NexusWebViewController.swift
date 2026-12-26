import UIKit
import WebKit

final class NexusWebViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private static let kvPrefix = "nx_kv_"

    private var webView: WKWebView!
    private var wwwRoot: URL!
    private var runtimeConfig: NexusRuntimeConfig!
    private var storeManager: StoreKitManager!
    private var gameCenterManager: GameCenterManager!
    private var cloudSaveManager: CloudSaveManager!
    private var motionManager: MotionManager!
    private var hapticsManager: HapticsManager!
    private var photoShareManager: PhotoShareManager!
    private var wantMotionWhenActive = false

    override var prefersStatusBarHidden: Bool { return true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { return .all }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        if UIDevice.current.userInterfaceIdiom == .pad && (runtimeConfig?.supportsIpad ?? true) {
            return .all
        }
        return .portrait
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.027, green: 0.051, blue: 0.098, alpha: 1.0)

        let resUrl = Bundle.main.resourceURL ?? Bundle.main.bundleURL
        self.wwwRoot = resUrl.appendingPathComponent("www", isDirectory: true)
        self.runtimeConfig = NexusRuntimeConfig.load(from: wwwRoot)
        self.hapticsManager = HapticsManager()
        self.gameCenterManager = GameCenterManager(config: runtimeConfig)
        self.cloudSaveManager = CloudSaveManager()
        self.photoShareManager = PhotoShareManager()
        self.storeManager = StoreKitManager(defaultProductId: runtimeConfig.unlockProductId) { [weak self] unlocked in
            self?.emitEvent("entitlement", payload: ["unlocked": unlocked])
        }
        self.motionManager = MotionManager { [weak self] sample in
            self?.emitEvent("motion", payload: sample)
        }

        let userContent = WKUserContentController()
        userContent.add(self, name: "nexusMobile")

        let bootPayload: [String: Any] = [
            "caps": buildCapabilities(),
            "unlocked": storeManager.isUnlocked,
            "kv": loadAllPersistedKV()
        ]
        let bootJson = Self.encodeJson(bootPayload) ?? "{}"
        let bootScript = WKUserScript(
            source: "window.__NEXUS_IOS_BOOT__ = \(bootJson);",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        userContent.addUserScript(bootScript)
        #if DEBUG
        let debugScriptSrc = """
        (function(){
          function send(lvl, parts){
            try {
              var msg = Array.prototype.map.call(parts, function(p){
                if (p && p.stack) return String(p.stack);
                if (typeof p === 'object') { try { return JSON.stringify(p); } catch(_) { return String(p); } }
                return String(p);
              }).join(' ');
              window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.nexusMobile.postMessage({
                op: 'debugLog', reqId: 0, payload: { level: lvl, msg: msg }
              });
            } catch(_) {}
          }
          var origErr = console.error;
          console.error = function(){ send('error', arguments); origErr && origErr.apply(console, arguments); };
          window.addEventListener('error', function(e){ send('onerror', [e && (e.message || e.type), e && e.filename, e && e.lineno]); });
          window.addEventListener('unhandledrejection', function(e){ send('rejection', [e && e.reason]); });
        })();
        """
        userContent.addUserScript(WKUserScript(source: debugScriptSrc, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #endif

        let wkConfig = WKWebViewConfiguration()
        wkConfig.userContentController = userContent
        wkConfig.allowsInlineMediaPlayback = true
        wkConfig.mediaTypesRequiringUserActionForPlayback = []
        wkConfig.setURLSchemeHandler(
            NexusAssetSchemeHandler(wwwRoot: wwwRoot),
            forURLScheme: NexusAssetSchemeHandler.scheme
        )

        let wv = WKWebView(frame: view.bounds, configuration: wkConfig)
        wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        wv.navigationDelegate = self
        #if DEBUG
        if #available(iOS 16.4, *) {
            wv.isInspectable = true
        }
        #endif
        wv.isOpaque = false
        wv.backgroundColor = view.backgroundColor
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsLinkPreview = false
        view.addSubview(wv)
        self.webView = wv

        if let startUrl = URL(string: "\(NexusAssetSchemeHandler.scheme)://\(NexusAssetSchemeHandler.originHost)/index.html") {
            wv.load(URLRequest(url: startUrl))
        }
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        emitViewportUpdate()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            self?.emitViewportUpdate()
        }
    }

    func notifyLifecycle(_ kind: String) {
        if kind == "pause" {
            motionManager?.stop()
        } else if kind == "resume" && wantMotionWhenActive {
            _ = motionManager?.start()
        }
        emitEvent(kind, payload: [:])
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let op = body["op"] as? String else { return }
        let reqId = (body["reqId"] as? Int) ?? 0
        let payload = (body["payload"] as? [String: Any]) ?? [:]

        switch op {
        case "storageSet":
            if let key = payload["key"] as? String, let val = payload["value"] as? String {
                UserDefaults.standard.set(val, forKey: Self.kvPrefix + key)
            }
        case "storageRemove":
            if let key = payload["key"] as? String {
                UserDefaults.standard.removeObject(forKey: Self.kvPrefix + key)
            }
        case "storageFlush":
            UserDefaults.standard.synchronize()
        case "triggerHaptic":
            let style = (payload["style"] as? String) ?? "light"
            _ = hapticsManager.trigger(style: style)
        case "startMotion":
            wantMotionWhenActive = runtimeConfig.enableGyroParallax
            if wantMotionWhenActive {
                _ = motionManager.start()
            }
        case "stopMotion":
            wantMotionWhenActive = false
            motionManager.stop()
        case "cloudLoad":
            let data = cloudSaveManager.load()
            resolve(reqId, value: data)
        case "cloudSave":
            let data = (payload["payload"] as? String) ?? ""
            let ok = cloudSaveManager.save(data)
            resolve(reqId, value: ok)
        case "loadProduct":
            let pid = (payload["productId"] as? String) ?? runtimeConfig.unlockProductId
            Task { [weak self] in
                guard let self = self else { return }
                let info = await self.storeManager.loadProduct(productId: pid)
                self.resolve(reqId, value: info)
            }
        case "purchase":
            let pid = (payload["productId"] as? String) ?? runtimeConfig.unlockProductId
            Task { [weak self] in
                guard let self = self else { return }
                let res = await self.storeManager.purchase(productId: pid)
                self.resolve(reqId, value: res)
            }
        case "restorePurchases":
            Task { [weak self] in
                guard let self = self else { return }
                let res = await self.storeManager.restorePurchases()
                self.resolve(reqId, value: res)
            }
        case "signInGameServices":
            gameCenterManager.signIn(from: self) { [weak self] res in
                self?.resolve(reqId, value: res)
            }
        case "unlockAchievement":
            let logicalId = (payload["logicalId"] as? String) ?? ""
            gameCenterManager.unlockAchievement(logicalId: logicalId) { [weak self] ok in
                self?.resolve(reqId, value: ok)
            }
        case "submitScore":
            let boardId = (payload["boardId"] as? String) ?? ""
            let score = (payload["score"] as? Int) ?? Int((payload["score"] as? Double) ?? 0)
            gameCenterManager.submitScore(logicalBoardId: boardId, score: score) { [weak self] ok in
                self?.resolve(reqId, value: ok)
            }
        case "showAchievements":
            let ok = gameCenterManager.showAchievements(from: self)
            resolve(reqId, value: ok)
        case "showLeaderboard":
            let boardId = (payload["boardId"] as? String) ?? ""
            let ok = gameCenterManager.showLeaderboard(logicalBoardId: boardId, from: self)
            resolve(reqId, value: ok)
        case "savePhoto":
            let b64 = (payload["pngBase64"] as? String) ?? ""
            photoShareManager.savePhoto(pngBase64: b64) { [weak self] res in
                self?.resolve(reqId, value: res)
            }
        case "sharePhoto":
            let b64 = (payload["pngBase64"] as? String) ?? ""
            let caption = (payload["caption"] as? String) ?? ""
            photoShareManager.sharePhoto(pngBase64: b64, caption: caption, from: self) { [weak self] res in
                self?.resolve(reqId, value: res)
            }
        #if DEBUG
        case "debugLog":
            let level = (payload["level"] as? String) ?? "info"
            let msg = (payload["msg"] as? String) ?? ""
            print("[NexusJS][\(level)] \(msg)")
            fflush(stdout)
        #endif
        default:
            if reqId > 0 {
                reject(reqId, message: "unknown_op:\(op)")
            }
        }
    }

    private func buildCapabilities() -> [String: Any] {
        let isPad = (UIDevice.current.userInterfaceIdiom == .pad)
        var insets = view.safeAreaInsets
        if insets == .zero {
            let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            if let winInsets = scene?.windows.first?.safeAreaInsets {
                insets = winInsets
            }
        }
        let locale = Locale.preferredLanguages.first ?? runtimeConfig.defaultLocale
        return [
            "protocol": "NXMB1",
            "platform": "ios",
            "deviceClass": isPad ? "tablet" : "phone",
            "hasHaptics": hapticsManager.hasHaptics,
            "hasMotion": runtimeConfig.enableGyroParallax && motionManager.isAvailable,
            "supportsPen": isPad,
            "locale": locale,
            "safeArea": [
                "top": Double(insets.top),
                "bottom": Double(insets.bottom),
                "left": Double(insets.left),
                "right": Double(insets.right)
            ]
        ]
    }

    private func loadAllPersistedKV() -> [String: String] {
        var out: [String: String] = [:]
        for (key, value) in UserDefaults.standard.dictionaryRepresentation() {
            if key.hasPrefix(Self.kvPrefix), let s = value as? String {
                let rawKey = String(key.dropFirst(Self.kvPrefix.count))
                out[rawKey] = s
            }
        }
        return out
    }

    #if DEBUG
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        print("[NexusNav] didFinish \(webView.url?.absoluteString ?? "")")
        fflush(stdout)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        print("[NexusNav] didFail \(error.localizedDescription)")
        fflush(stdout)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        print("[NexusNav] didFailProvisional \(error.localizedDescription)")
        fflush(stdout)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        print("[NexusNav] webContentProcessDidTerminate")
        fflush(stdout)
    }
    #endif

    private func emitViewportUpdate() {
        motionManager?.updateOrientation()
        let insets = view.safeAreaInsets
        let payload: [String: Any] = [
            "width": Double(view.bounds.width),
            "height": Double(view.bounds.height),
            "safeArea": [
                "top": Double(insets.top),
                "bottom": Double(insets.bottom),
                "left": Double(insets.left),
                "right": Double(insets.right)
            ]
        ]
        emitEvent("viewport", payload: payload)
    }

    private func emitEvent(_ event: String, payload: [String: Any]) {
        guard webView != nil, let json = Self.encodeJson(payload) else { return }
        let escapedEvent = event.replacingOccurrences(of: "\"", with: "")
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(
                "window.__nexusMobileEmit && window.__nexusMobileEmit(\"\(escapedEvent)\", \(json));",
                completionHandler: nil
            )
        }
    }

    private func resolve(_ reqId: Int, value: Any) {
        guard reqId > 0 else { return }
        let jsonValue = Self.encodeAnyJson(value)
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(
                "window.__nexusMobileResolve && window.__nexusMobileResolve(\(reqId), \(jsonValue));",
                completionHandler: nil
            )
        }
    }

    private func reject(_ reqId: Int, message: String) {
        guard reqId > 0 else { return }
        let msgJson = Self.encodeAnyJson(message)
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(
                "window.__nexusMobileReject && window.__nexusMobileReject(\(reqId), \(msgJson));",
                completionHandler: nil
            )
        }
    }

    private static func encodeJson(_ dict: [String: Any]) -> String? {
        guard JSONSerialization.isValidJSONObject(dict),
              let data = try? JSONSerialization.data(withJSONObject: dict, options: []) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    private static func encodeAnyJson(_ value: Any) -> String {
        if let dict = value as? [String: Any], JSONSerialization.isValidJSONObject(dict),
           let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
           let str = String(data: data, encoding: .utf8) {
            return str
        }
        if let b = value as? Bool {
            return b ? "true" : "false"
        }
        if let s = value as? String {
            if let data = try? JSONSerialization.data(withJSONObject: [s], options: []),
               let arr = String(data: data, encoding: .utf8),
               arr.count >= 2 {
                return String(arr.dropFirst().dropLast())
            }
            return "\"\""
        }
        return "null"
    }
}

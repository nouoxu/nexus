import QuartzCore
import UIKit

private weak var gActiveMetalVC: NexusMetalViewController?

final class NexusMetalView: UIView {
    override class var layerClass: AnyClass { CAMetalLayer.self }
    var metalLayer: CAMetalLayer { layer as! CAMetalLayer }
}

final class NexusMetalViewController: UIViewController {
    private var config: NexusRuntimeConfig!
    private var storeKit: StoreKitManager!
    private var gameCenter: GameCenterManager!
    private var cloudSave: CloudSaveManager!
    private var haptics: HapticsManager!
    private var motion: MotionManager!
    private var photoShare: PhotoShareManager!
    private var storeUpdate: StoreUpdateManager!

    private var displayLink: CADisplayLink?
    private var gameStarted = false
    private var paused = false
    private var touchMap: [ObjectIdentifier: Int64] = [:]
    private var nextTouchId: Int64 = 1

    private var metalView: NexusMetalView { view as! NexusMetalView }

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func loadView() {
        let v = NexusMetalView(frame: UIScreen.main.bounds)
        v.isMultipleTouchEnabled = true
        v.isExclusiveTouch = true
        v.backgroundColor = UIColor(red: 0.027, green: 0.051, blue: 0.098, alpha: 1.0)
        v.contentScaleFactor = UIScreen.main.scale
        view = v
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        gActiveMetalVC = self

        let wwwRoot = Bundle.main.resourceURL?.appendingPathComponent("www") ?? Bundle.main.bundleURL
        config = NexusRuntimeConfig.load(from: wwwRoot)
        haptics = HapticsManager()
        cloudSave = CloudSaveManager()
        gameCenter = GameCenterManager(config: config)
        photoShare = PhotoShareManager()
        storeKit = StoreKitManager(defaultProductId: config.unlockProductId) { [weak self] unlocked in
            self?.syncIapState(unlocked: unlocked, status: unlocked ? 2 : 0)
        }
        let lookupBundleId = config.iosBundleId.isEmpty ? (Bundle.main.bundleIdentifier ?? "") : config.iosBundleId
        storeUpdate = StoreUpdateManager(bundleId: lookupBundleId) { status, version in
            nexus_ios_host_set_update_state(status, version)
        }
        motion = MotionManager { sample in
            let gx = (sample["gx"] as? Double) ?? 0.0
            let gy = (sample["gy"] as? Double) ?? 0.0
            let gz = (sample["gz"] as? Double) ?? -1.0
            let deg = Int32((sample["screenOrientationDeg"] as? Int) ?? 0)
            nexus_ios_host_push_motion(gx, gy, gz, deg)
        }

        pushDeviceInfo()

        nexus_ios_host_register_callbacks(
            { kind in
                DispatchQueue.main.async {
                    gActiveMetalVC?.handleHaptic(kind: kind)
                }
            },
            { action in
                DispatchQueue.main.async {
                    gActiveMetalVC?.handleIap(action: action)
                }
            },
            { action, rawId in
                let idStr = rawId.map { String(cString: $0) } ?? ""
                DispatchQueue.main.async {
                    gActiveMetalVC?.handleGames(action: action, logicalId: idStr)
                }
            },
            { rawVal in
                guard let rawVal = rawVal else { return }
                let str = String(cString: rawVal)
                DispatchQueue.main.async {
                    _ = gActiveMetalVC?.cloudSave.save(str)
                }
            },
            { outBuf, cap in
                guard let outBuf = outBuf, cap > 1, let vc = gActiveMetalVC else { return 0 }
                let str = vc.cloudSave.load()
                let utf8 = Array(str.utf8.prefix(Int(cap) - 1))
                for i in 0..<utf8.count {
                    outBuf[i] = CChar(bitPattern: utf8[i])
                }
                outBuf[utf8.count] = 0
                return Int32(utf8.count)
            },
            { enabled in
                DispatchQueue.main.async {
                    if enabled != 0 {
                        _ = gActiveMetalVC?.motion.start()
                    } else {
                        gActiveMetalVC?.motion.stop()
                    }
                }
            },
            { rgbaPtr, w, h, titlePtr in
                guard let rgbaPtr = rgbaPtr, w > 0, h > 0 else { return }
                let byteCount = Int(w) * Int(h) * 4
                let data = Data(bytes: rgbaPtr, count: byteCount)
                let title = titlePtr.map { String(cString: $0) } ?? ""
                DispatchQueue.main.async {
                    gActiveMetalVC?.handleShareRgba(data: data, width: Int(w), height: Int(h), title: title)
                }
            }
        )
        nexus_ios_host_register_update_callback { action in
            DispatchQueue.main.async {
                if action == 0 {
                    gActiveMetalVC?.storeUpdate.checkForUpdate()
                } else {
                    gActiveMetalVC?.storeUpdate.openStore()
                }
            }
        }

        storeKit.startListeningForTransactions()
        Task { @MainActor in
            let unlocked = await self.storeKit.refreshEntitlements()
            let prod = await self.storeKit.loadProduct(productId: self.config.unlockProductId)
            let price = (prod["displayPrice"] as? String) ?? ""
            nexus_ios_host_set_iap_state(unlocked ? 1 : 0, 0, price)
        }
        _ = motion.start()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        pushMetrics()
        let rawLayer = Unmanaged.passUnretained(metalView.metalLayer).toOpaque()
        nexus_ios_host_set_surface(rawLayer)
        if !gameStarted {
            gameStarted = true
            _ = nexus_ios_host_start()
        }
        startDisplayLink()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let scale = view.window?.screen.scale ?? UIScreen.main.scale
        metalView.contentScaleFactor = scale
        metalView.metalLayer.contentsScale = scale
        metalView.metalLayer.drawableSize = CGSize(
            width: max(1, (view.bounds.width * scale).rounded()),
            height: max(1, (view.bounds.height * scale).rounded())
        )
        pushMetrics()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            self?.motion.updateOrientation()
            self?.pushMetrics()
        }
    }

    deinit {
        displayLink?.invalidate()
        motion?.stop()
    }

    private func pushDeviceInfo() {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        nexus_ios_host_set_device_info(
            isPad ? 1 : 0,
            Self.detectLocaleCode(),
            haptics.hasHaptics ? 1 : 0,
            motion.isAvailable ? 1 : 0
        )
    }

    func setPaused(_ isPaused: Bool) {
        if !isPaused && isViewLoaded { pushDeviceInfo() }
        paused = isPaused
        nexus_ios_host_set_background(isPaused ? 1 : 0)
        if isPaused {
            motion?.stop()
            displayLink?.isPaused = true
        } else {
            motion?.updateOrientation()
            _ = motion?.start()
            pushMetrics()
            displayLink?.isPaused = false
        }
    }

    private func startDisplayLink() {
        guard displayLink == nil else {
            displayLink?.isPaused = false
            return
        }
        let dl = CADisplayLink(target: self, selector: #selector(onTick(_:)))
        if #available(iOS 15.0, *) {
            dl.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
        }
        dl.add(to: .main, forMode: .common)
        displayLink = dl
    }

    @objc private func onTick(_ link: CADisplayLink) {
        guard gameStarted, !paused else { return }
        pushMetrics()
        _ = nexus_ios_host_step()
    }

    private func pushMetrics() {
        let bounds = view.bounds
        let scale = view.window?.screen.scale ?? UIScreen.main.scale
        let w = max(1, Int64(bounds.width.rounded()))
        let h = max(1, Int64(bounds.height.rounded()))
        let pw = max(1, Int64((bounds.width * scale).rounded()))
        let ph = max(1, Int64((bounds.height * scale).rounded()))
        let sa = view.safeAreaInsets
        let sx = Int64(sa.left.rounded())
        let sy = Int64(sa.top.rounded())
        let sw = max(1, w - Int64((sa.left + sa.right).rounded()))
        let sh = max(1, h - Int64((sa.top + sa.bottom).rounded()))
        var flags: Int64 = 1 | 2 // visible | focused
        if paused { flags = 4 }  // minimized
        nexus_ios_host_set_metrics(w, h, pw, ph, Int64((scale * 1000.0).rounded()), sx, sy, sw, sh, flags)
    }

    private func idForTouch(_ touch: UITouch, create: Bool) -> Int64 {
        let key = ObjectIdentifier(touch)
        if let existing = touchMap[key] { return existing }
        guard create else { return 0 }
        let tid = nextTouchId
        nextTouchId += 1
        touchMap[key] = tid
        return tid
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let tid = idForTouch(t, create: true)
            let p = t.location(in: view)
            let press = t.maximumPossibleForce > 0 ? Double(t.force / t.maximumPossibleForce) : 1.0
            nexus_ios_host_push_touch(15, tid, Double(p.x), Double(p.y), press) // EVENT_TOUCH_DOWN
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let tid = idForTouch(t, create: true)
            let p = t.location(in: view)
            let press = t.maximumPossibleForce > 0 ? Double(t.force / t.maximumPossibleForce) : 1.0
            nexus_ios_host_push_touch(16, tid, Double(p.x), Double(p.y), press) // EVENT_TOUCH_MOVE
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let key = ObjectIdentifier(t)
            let tid = touchMap.removeValue(forKey: key) ?? 0
            let p = t.location(in: view)
            nexus_ios_host_push_touch(17, tid, Double(p.x), Double(p.y), 0.0) // EVENT_TOUCH_UP
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let key = ObjectIdentifier(t)
            let tid = touchMap.removeValue(forKey: key) ?? 0
            let p = t.location(in: view)
            nexus_ios_host_push_touch(18, tid, Double(p.x), Double(p.y), 0.0) // EVENT_TOUCH_CANCEL
        }
    }

    private func handleHaptic(kind: Int32) {
        let style: String
        switch kind {
        case 1: style = "medium"
        case 2: style = "heavy"
        case 3: style = "success"
        case 4: style = "warning"
        case 5: style = "error"
        case 6: style = "soft"
        default: style = "light"
        }
        _ = haptics.trigger(style: style)
    }

    private func handleIap(action: Int32) {
        nexus_ios_host_set_iap_state(0, 1, nil)
        Task { @MainActor in
            if action == 0 {
                let res = await self.storeKit.purchase(productId: self.config.unlockProductId)
                let ok = (res["ok"] as? Bool) ?? false
                let cancelled = (res["cancelled"] as? Bool) ?? false
                self.syncIapState(unlocked: ok, status: ok ? 2 : (cancelled ? 4 : 5))
            } else {
                let res = await self.storeKit.restorePurchases()
                let ok = (res["unlocked"] as? Bool) ?? ((res["ok"] as? Bool) ?? false)
                self.syncIapState(unlocked: ok, status: ok ? 3 : 4)
            }
        }
    }

    private func syncIapState(unlocked: Bool, status: Int32) {
        nexus_ios_host_set_iap_state(unlocked ? 1 : 0, status, nil)
    }

    private func handleGames(action: Int32, logicalId: String) {
        if action == 0 {
            gameCenter.unlockAchievement(logicalId: logicalId) { _ in }
        } else {
            _ = gameCenter.showAchievements(from: self)
        }
    }

    private func handleShareRgba(data: Data, width: Int, height: Int, title: String) {
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let provider = CGDataProvider(data: data as CFData),
              let cgImg = CGImage(
                width: width,
                height: height,
                bitsPerComponent: 8,
                bitsPerPixel: 32,
                bytesPerRow: width * 4,
                space: cs,
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                provider: provider,
                decode: nil,
                shouldInterpolate: true,
                intent: .defaultIntent
              ) else { return }
        let uiImg = UIImage(cgImage: cgImg)
        var items: [Any] = [uiImg]
        if !title.isEmpty { items.append(title) }
        let ac = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let pop = ac.popoverPresentationController {
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = []
        }
        present(ac, animated: true)
    }

    private static func detectLocaleCode() -> Int32 {
        let id = (Locale.preferredLanguages.first ?? "en").lowercased()
        if id.hasPrefix("zh-hant") || id.hasPrefix("zh-tw") || id.hasPrefix("zh-hk") || id.hasPrefix("zh-mo") { return 2 }
        if id.hasPrefix("zh") { return 0 }
        if id.hasPrefix("ja") { return 3 }
        if id.hasPrefix("ko") { return 4 }
        if id.hasPrefix("de") { return 5 }
        if id.hasPrefix("fr") { return 6 }
        if id.hasPrefix("es") { return 7 }
        return 1
    }
}

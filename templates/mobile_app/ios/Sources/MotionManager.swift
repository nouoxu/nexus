import CoreMotion
import UIKit

final class MotionManager {
    private let motion = CMMotionManager()
    private let queue: OperationQueue = {
        let q = OperationQueue()
        q.name = "com.nexus.motion"
        q.maxConcurrentOperationCount = 1
        return q
    }()

    private var active = false
    private let orientationLock = NSLock()
    private var cachedOrientationDeg: Int = 0
    private let onSample: ([String: Any]) -> Void

    var isAvailable: Bool {
        return motion.isDeviceMotionAvailable
    }

    init(onSample: @escaping ([String: Any]) -> Void) {
        self.onSample = onSample
    }

    func start() -> Bool {
        guard motion.isDeviceMotionAvailable else { return false }
        if active { return true }
        updateOrientation()
        active = true
        motion.deviceMotionUpdateInterval = 1.0 / 30.0
        motion.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: queue) { [weak self] data, _ in
            guard let self = self, self.active, let data = data else { return }
            let deg = self.readCachedOrientationDeg()
            let gx = data.gravity.x
            let gy = data.gravity.y
            let gz = data.gravity.z
            let safeRoll = atan2(gx, max(0.001, hypot(gy, gz)))
            let safePitch = atan2(gy, -gz)
            let sample: [String: Any] = [
                "pitch": safePitch,
                "roll": safeRoll,
                "gx": gx,
                "gy": gy,
                "gz": gz,
                "screenOrientationDeg": deg
            ]
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.active else { return }
                self.onSample(sample)
            }
        }
        return true
    }

    func updateOrientation() {
        let apply = { [weak self] in
            guard let self = self else { return }
            let deg: Int
            switch Self.activeOrientation() {
            case .landscapeLeft: deg = 90
            case .portraitUpsideDown: deg = 180
            case .landscapeRight: deg = 270
            default: deg = 0
            }
            self.orientationLock.lock()
            self.cachedOrientationDeg = deg
            self.orientationLock.unlock()
        }
        if Thread.isMainThread {
            apply()
        } else {
            DispatchQueue.main.async(execute: apply)
        }
    }

    private func readCachedOrientationDeg() -> Int {
        orientationLock.lock()
        let deg = cachedOrientationDeg
        orientationLock.unlock()
        return deg
    }

    func stop() {
        active = false
        if motion.isDeviceMotionActive {
            motion.stopDeviceMotionUpdates()
        }
    }

    private static func activeOrientation() -> UIInterfaceOrientation {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first?.interfaceOrientation ?? .portrait
    }
}

import Foundation
import StoreKit

final class StoreKitManager {
    private static let entitlementKey = "nx_entitlement_unlocked"

    private let defaultProductId: String
    private var updatesTask: Task<Void, Never>?
    private let onEntitlementChanged: (Bool) -> Void

    private(set) var isUnlocked: Bool {
        didSet {
            UserDefaults.standard.set(isUnlocked, forKey: Self.entitlementKey)
        }
    }

    init(defaultProductId: String, onEntitlementChanged: @escaping (Bool) -> Void) {
        self.defaultProductId = defaultProductId
        self.onEntitlementChanged = onEntitlementChanged
        self.isUnlocked = UserDefaults.standard.bool(forKey: Self.entitlementKey)
        startListeningForTransactions()
        Task {
            await refreshEntitlements()
        }
    }

    deinit {
        updatesTask?.cancel()
    }

    func startListeningForTransactions() {
        updatesTask = Task.detached { [weak self] in
            for await result in Transaction.updates {
                guard let self = self else { return }
                if case .verified(let transaction) = result {
                    if transaction.productID == self.defaultProductId {
                        let active = (transaction.revocationDate == nil)
                        await self.applyUnlocked(active)
                    }
                    await transaction.finish()
                }
            }
        }
    }

    @discardableResult
    func refreshEntitlements() async -> Bool {
        guard !defaultProductId.isEmpty else {
            return isUnlocked
        }
        var found = false
        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result,
               transaction.productID == defaultProductId,
               transaction.revocationDate == nil {
                found = true
                break
            }
        }
        await applyUnlocked(found)
        return found
    }

    func loadProduct(productId: String) async -> [String: Any] {
        let pid = productId.isEmpty ? defaultProductId : productId
        guard !pid.isEmpty else {
            return ["productId": "", "displayPrice": "", "currencyCode": "USD", "title": ""]
        }
        do {
            let products = try await Product.products(for: [pid])
            if let product = products.first {
                let currency = product.priceFormatStyle.locale.currencyCode ?? "USD"
                return [
                    "productId": product.id,
                    "displayPrice": product.displayPrice,
                    "currencyCode": currency,
                    "title": product.displayName
                ]
            }
        } catch {
            // Fall through with empty metadata when store is unreachable offline.
        }
        return [
            "productId": pid,
            "displayPrice": "",
            "currencyCode": "USD",
            "title": "Full Unlock"
        ]
    }

    func purchase(productId: String) async -> [String: Any] {
        let pid = productId.isEmpty ? defaultProductId : productId
        guard !pid.isEmpty else {
            return ["status": "unavailable", "unlocked": isUnlocked, "error": "missing_product_id"]
        }
        do {
            let products = try await Product.products(for: [pid])
            guard let product = products.first else {
                return ["status": "failed", "unlocked": isUnlocked, "error": "product_not_found"]
            }
            let result = try await product.purchase()
            switch result {
            case .success(let verification):
                switch verification {
                case .verified(let transaction):
                    await transaction.finish()
                    await applyUnlocked(true)
                    return ["status": "purchased", "unlocked": true]
                case .unverified(_, let error):
                    return ["status": "failed", "unlocked": isUnlocked, "error": error.localizedDescription]
                }
            case .userCancelled:
                return ["status": "cancelled", "unlocked": isUnlocked]
            case .pending:
                return ["status": "pending", "unlocked": isUnlocked]
            @unknown default:
                return ["status": "failed", "unlocked": isUnlocked, "error": "unknown_purchase_state"]
            }
        } catch {
            return ["status": "failed", "unlocked": isUnlocked, "error": error.localizedDescription]
        }
    }

    func restorePurchases() async -> [String: Any] {
        do {
            try await AppStore.sync()
        } catch {
            // Still check cached currentEntitlements below if user cancels sign-in.
        }
        let unlockedNow = await refreshEntitlements()
        return [
            "status": unlockedNow ? "restored" : "none",
            "unlocked": unlockedNow
        ]
    }

    @MainActor
    private func applyUnlocked(_ value: Bool) {
        let changed = (value != isUnlocked)
        isUnlocked = value
        if changed {
            onEntitlementChanged(value)
        }
    }
}

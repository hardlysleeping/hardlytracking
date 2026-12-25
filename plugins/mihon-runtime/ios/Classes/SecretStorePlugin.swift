import Foundation
import Capacitor
import Security

/**
 The reader's own AI provider key, in the iOS Keychain.

 `src/lib/ai/secrets.ts` asks for it through `registerPlugin("SecretStore")`; the password never
 enters the library database, an export, a backup or a sync document, and it is never logged.

 Each entry is a Keychain generic password in this app's own service, readable only after the
 first unlock and marked `ThisDeviceOnly`: it does not sync to iCloud Keychain and is not carried
 in a device backup, so a restored phone has to be given the key again.

 The class lives in this package because `plugins/mihon-runtime` is the app's one local iOS
 Capacitor package: `cap sync` scans its `ios` source for `@objc(...)` classes and writes each into
 `packageClassList`, and the pod's `source_files` glob compiles every file under `ios/Classes`.

 The contract the web app reads:
   get({key})       -> { value: "..." } when saved, {} when not
   set({key,value}) -> {}
   remove({key})    -> {}
 */
@objc(SecretStorePlugin)
public class SecretStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecretStorePlugin"
    public let jsName = "SecretStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
    ]

    private let service = "ing.hardlysleep.hardlytracking.secrets"

    private func baseQuery(_ name: String) -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword as String,
            kSecAttrService as String: service,
            kSecAttrAccount as String: name,
        ]
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let name = call.getString("key"), !name.isEmpty else {
            call.reject("A key name is required.")
            return
        }
        var query = baseQuery(name)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne as String
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            call.resolve()
            return
        }
        guard status == errSecSuccess,
              let data = item as? Data,
              let text = String(data: data, encoding: .utf8) else {
            call.reject("The Keychain could not read the saved key.")
            return
        }
        call.resolve(["value": text])
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let name = call.getString("key"), !name.isEmpty else {
            call.reject("A key name is required.")
            return
        }
        guard let value = call.getString("value") else {
            call.reject("A value is required.")
            return
        }
        let data = Data(value.utf8)
        let query = baseQuery(name)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String,
        ]
        let updated = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updated == errSecItemNotFound {
            var add = query
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String
            let added = SecItemAdd(add as CFDictionary, nil)
            if added != errSecSuccess {
                call.reject("The Keychain refused to save the key.")
                return
            }
        } else if updated != errSecSuccess {
            call.reject("The Keychain refused to save the key.")
            return
        }
        call.resolve()
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let name = call.getString("key"), !name.isEmpty else {
            call.reject("A key name is required.")
            return
        }
        let status = SecItemDelete(baseQuery(name) as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            call.resolve()
            return
        }
        call.reject("The Keychain refused to remove the key.")
    }
}

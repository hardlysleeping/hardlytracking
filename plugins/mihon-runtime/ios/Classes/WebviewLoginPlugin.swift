import Capacitor
import UIKit
import WebKit

/// User-initiated sign-in only. The remote page has neither the app's data store
/// nor its Capacitor message handlers.
@objc(WebviewLoginPlugin)
public class WebviewLoginPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WebviewLoginPlugin"
    public let jsName = "WebviewLogin"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)]

    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController,
                  presenter.presentedViewController == nil else {
                call.reject("Close the current sheet before signing in.")
                return
            }
            guard let raw = call.getString("url"), let url = URL(string: raw),
                  let host = call.getString("sourceHost")?.lowercased(), !host.isEmpty,
                  let site = url.host?.lowercased(), site == host || site.hasSuffix("." + host),
                  url.scheme?.lowercased() == "https", url.user == nil, url.password == nil else {
                call.reject("Sign-in requires an HTTPS page on the approved source site.")
                return
            }
            let page = SourceSignIn()
            page.site = url
            page.host = host
            page.call = call
            let sheet = UINavigationController(rootViewController: page)
            sheet.isModalInPresentation = true
            presenter.present(sheet, animated: true)
        }
    }
}

private final class SourceSignIn: UIViewController, WKNavigationDelegate {
    var site: URL!
    var host = ""
    var call: CAPPluginCall?
    private var browser: WKWebView!

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        browser = WKWebView(frame: .zero, configuration: config)
        browser.navigationDelegate = self
        view = browser
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancelLogin))
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(saveLogin))
        navigationItem.rightBarButtonItem?.isEnabled = false
        title = site.host
        browser.load(URLRequest(url: site))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, url.scheme?.lowercased() == "https" else {
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame?.isMainFrame == true {
            title = url.host
            navigationItem.rightBarButtonItem?.isEnabled = false
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        title = webView.url?.host
        navigationItem.rightBarButtonItem?.isEnabled = true
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        finish(nil, error: error.localizedDescription)
    }

    @objc private func cancelLogin() {
        finish(["cancelled": true])
    }

    @objc private func saveLogin() {
        navigationItem.rightBarButtonItem?.isEnabled = false
        browser.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self = self, self.call != nil else { return }
            let now = Date()
            let pairs = cookies.compactMap { cookie -> String? in
                let domain = cookie.domain.lowercased()
                guard domain == self.host || (domain.hasPrefix(".") && (domain == "." + self.host || self.host.hasSuffix(domain))),
                      cookie.path == "/", cookie.expiresDate.map({ $0 > now }) ?? true else { return nil }
                var result = "\(cookie.name)=\(cookie.value); Domain=\(self.host); Path=/; Secure"
                if let expiry = cookie.expiresDate {
                    result += "; Max-Age=\(Int(expiry.timeIntervalSince(now)))"
                }
                return result
            }
            guard !pairs.isEmpty else {
                self.finish(nil, error: "No sign-in cookies were found for " + self.host + ".")
                return
            }
            self.browser.evaluateJavaScript("navigator.userAgent", in: nil, in: .defaultClient) { result in
                var answer: [String: Any] = ["cookies": pairs]
                if case .success(let value) = result, let agent = value as? String {
                    answer["userAgent"] = agent
                }
                self.finish(answer)
            }
        }
    }

    private func finish(_ answer: [String: Any]?, error: String? = nil) {
        guard let pending = call else { return }
        call = nil
        browser.stopLoading()
        dismiss(animated: true) {
            if let answer = answer { pending.resolve(answer) }
            else { pending.reject(error ?? "Sign-in failed.") }
        }
    }
}

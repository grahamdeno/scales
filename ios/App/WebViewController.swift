import UIKit
import WebKit
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Shows Scales and answers what it asks of the phone: haptics, the daily backup file, the app icon, appearance,
/// Apple Intelligence, and downloads. (Build 39 took out Scales Plus, StoreKit and reminders.)
/// From build 40 the web app is inside the app (WebScheme.swift) and everything it saves is also kept in a file the
/// app owns (NativeStore.swift). Nothing is loaded from the internet.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    private let home = WebScheme.home
    private let scheme = WebScheme()
    let store = NativeStore()
    private var content: WKUserContentController!
    private var web: WKWebView!
    private var ready = false          // Scales has started and can take scripts
    private let haptics = Haptics()
    // 2.36.0: Scales Full, the one purchase (FullStore.swift). The page asks; this answers with facts.
    private let full = FullStore()
    private var queued: [String] = []  // scripts waiting for that
    // If the page can't start (it should never happen now that it is inside the app), a plain screen says so and
    // offers Try again.
    private var offline: UIView?
    private var offsetWatch: NSKeyValueObservation?   // 2.39.0: keeps the web view's own scroll at the top

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        content = WKUserContentController()
        content.add(WeakHandler(self), name: "scales")
        full.onChange = { [weak self] in self?.sendFull() }
        config.userContentController = content
        config.setURLSchemeHandler(scheme, forURLScheme: WebScheme.scheme)

        web = ScalesWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = false
        web.allowsLinkPreview = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        // 1.87.0: the page never zooms or slides under a stray touch. Scales scrolls inside its own views and
        // lifts its sheets above the keyboard itself, so the web view's own scrolling and zoom are off.
        web.scrollView.isScrollEnabled = false
        web.scrollView.minimumZoomScale = 1
        web.scrollView.maximumZoomScale = 1
        web.scrollView.pinchGestureRecognizer?.isEnabled = false
        web.scrollView.showsVerticalScrollIndicator = false
        web.scrollView.showsHorizontalScrollIndicator = false
        web.isOpaque = false
        // The ground Scales opens on, so nothing flashes while it loads: pistachio, or plum in Dark (2.6.0).
        web.backgroundColor = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0x3B / 255, green: 0x22 / 255, blue: 0x40 / 255, alpha: 1)
                : UIColor(red: 0xB9 / 255, green: 0xC9 / 255, blue: 0xA3 / 255, alpha: 1)
        }
        web.scrollView.backgroundColor = web.backgroundColor
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        view = web
        // 2.8.0: the Appearance chosen in Settings (Automatic, Light or Dark) holds from the first frame.
        applyLook(UserDefaults.standard.string(forKey: Self.lookKey) ?? "")
        NotificationCenter.default.addObserver(forName: UIAccessibility.voiceOverStatusDidChangeNotification, object: nil, queue: .main) { [weak self] _ in self?.sendA11y() }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.store.flush() }
        NotificationCenter.default.addObserver(forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main) { [weak self] _ in self?.sendTextScale() }
        // 2.39.0 (1.3): the keyboard. The page is told how much of the screen it covers and makes room itself; the web
        // view's own scroll position stays at the top, so iOS can't push the page up under the status bar to show a field.
        NotificationCenter.default.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] n in self?.keyboardMoved(n) }
        NotificationCenter.default.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in self?.sendKeyboard(0) }
        offsetWatch = web.scrollView.observe(\.contentOffset, options: [.new]) { sv, _ in
            if sv.contentOffset != .zero { DispatchQueue.main.async { sv.contentOffset = .zero } }
        }
        if store.exists && !legacyCheck { start() }
        // Otherwise the web version's data is brought over first, once the view is in a window (viewDidAppear).
    }

    private var legacy: LegacyReader?
    private static let checksKey = "scales.legacyChecks"
    /// The web version's data is looked for on the first launch and, until thoughts have been found there or it has
    /// been read empty five times (a new install), on later launches too, adding only what is missing.
    private var legacyCheck: Bool { UserDefaults.standard.integer(forKey: Self.checksKey) < 5 }

    private func migrate() {
        guard legacy == nil, let host = view.window else { return }
        let reader = LegacyReader()
        legacy = reader
        reader.read(in: host) { [weak self] found in
            guard let self else { return }
            self.legacy = nil
            guard let found else {
                // Couldn't read it. With no file yet, Scales doesn't start empty: it says so and offers Try again.
                if self.store.exists { self.start() } else { self.failed() }
                return
            }
            self.store.merge(found)
            let d = UserDefaults.standard
            let hasOld = NativeStore.thoughtKeys.contains { (found[$0] ?? "").count > 2 }
            d.set(hasOld ? 5 : d.integer(forKey: Self.checksKey) + 1, forKey: Self.checksKey)
            self.start()
        }
    }

    /// The scripts that run before the page (rebuilt each time, so a reload gets the file as it is now), then the page.
    private func start() {
        content.removeAllUserScripts()
        // 1.83.2: the build number, shown in About, so a TestFlight copy says which build it is.
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        // 2.6.0: a TestFlight copy says so, so tests meant only for TestFlight can show there and nowhere else.
        let testflight = Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt"
        // 2.37.0: the App Store version ("1.1"), shown first in Settings, Version.
        let appVersion = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "").filter { $0.isNumber || $0 == "." }
        // 2.33.0: the iPhone's text size (Settings, Display, Text Size, and Larger Text) as a scale for the page's type.
        content.addUserScript(WKUserScript(source: "window.scalesNative = { version: 1, platform: 'ios', build: '\(build)', testflight: \(testflight), look: true, bundled: true, appVersion: '\(appVersion)', textScale: \(Self.textScale()) };",
                                           injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if let url = Bundle.main.url(forResource: "NativeStore", withExtension: "js"), let js = try? String(contentsOf: url, encoding: .utf8) {
            content.addUserScript(WKUserScript(source: store.seedScript() + "\n" + js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        ready = false
        web.load(URLRequest(url: home))
    }

    /// 2.38.0, Share Sheet import: gives the page what was shared to Scales ({id, text, source, at} entries from the App
    /// Group inbox), when Scales opens and each time it comes to the front. The page adds each as a new thought, skips any
    /// id it already added, and answers inboxDone; only then are the entries removed. Before the page is up it waits:
    /// "ready" delivers it.
    func deliverInbox() {
        guard ready else { return }
        let items = Inbox.read()
        guard !items.isEmpty, let data = try? JSONEncoder().encode(items), let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.scalesInbox && window.scalesInbox(\(json))", completionHandler: nil)
    }

    // MARK: The keyboard (2.39.0, 1.3)

    private func keyboardMoved(_ n: Notification) {
        guard let end = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let inView = view.convert(end, from: nil)
        sendKeyboard(max(0, view.bounds.maxY - inView.minY))
    }

    private func sendKeyboard(_ h: CGFloat) {
        run("window.scalesKeyboard && window.scalesKeyboard(\(Int(h.rounded())))")
        web.scrollView.contentOffset = .zero
    }

    // MARK: Share as a card (2.39.0, 1.3)
    // The page draws the card and sends it as PNG data. Share opens the iPhone's share sheet with the picture; Save image
    // adds it to Photos (asking first, once). Nothing else is sent anywhere.

    private static func cardImage(_ value: Any?) -> UIImage? {
        guard let s = value as? String, !s.isEmpty, s.count < 40_000_000, let d = Data(base64Encoded: s) else { return nil }
        return UIImage(data: d)
    }

    private func shareCard(_ image: UIImage) {
        let sheet = UIActivityViewController(activityItems: [image], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 1, height: 1)
        present(sheet, animated: true)
    }

    @objc private func cardSaved(_ image: UIImage, didFinishSavingWithError error: Error?, contextInfo: UnsafeMutableRawPointer?) {
        run("window.scalesImageSaved && window.scalesImageSaved({ ok: \(error == nil) })")
    }

    /// Run a script in Scales now, or once it has started.
    func run(_ script: String) {
        guard ready else { queued.append(script); return }
        web.evaluateJavaScript(script, completionHandler: nil)
    }

    // MARK: Messages from Scales

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // Only Scales itself, in the main frame, can ask the phone for anything.
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == WebScheme.scheme,
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "store":
            store.apply(body)
        case "ready":
            ready = true
            queued.forEach { web.evaluateJavaScript($0, completionHandler: nil) }
            queued.removeAll()
            sendIcon(); sendA11y()
            deliverInbox()
            publishThemeFromStore()
        case "inboxDone":
            // 2.38.0: the page has added these and saved them. Only now do they leave the inbox, and only these.
            // The store file is written now (flush is synchronous), so iOS stopping the app in the next half second
            // can't lose text that has already left the inbox.
            if let ids = body["ids"] as? [String], !ids.isEmpty { store.flush(); try? Inbox.remove(ids: ids) }
        case "haptic":
            // 1.84.1: a named style (Haptics.swift); older pages send none and get a tick.
            haptics.play(body["style"] as? String ?? "tick")
        case "icon":
            // Automatic is the main icon, which follows the Home Screen's Light, Dark or Tinted style (Pistachio in Light,
            // Plum in Dark). Pistachio, Plum and Bone stay fixed (2.2.0). iOS says the icon changed itself.
            let pick = body["name"] as? String ?? ""
            let name: String? = Self.fixedIcons[pick]
            // 1.86.1: when iOS refuses, the page is told why instead of the choice quietly snapping back.
            guard UIApplication.shared.supportsAlternateIcons else { sendIcon(error: "this build has no alternate icons"); return }
            guard UIApplication.shared.alternateIconName != name else { sendIcon(); return }
            UIApplication.shared.setAlternateIconName(name) { err in
                DispatchQueue.main.async { self.sendIcon(error: err.map { "\(pick): \($0.localizedDescription)" }) }
            }
        case "look":
            // 2.8.0: Settings, Appearance. Light or Dark overrides the phone; Automatic follows it. The status bar,
            // keyboard and loading color follow too, and the choice is kept for the next launch.
            let look = body["value"] as? String ?? ""
            UserDefaults.standard.set(look, forKey: Self.lookKey)
            applyLook(look)
        case "bar":
            // 2.37.0: the page says which status bar the top of the screen needs: light words on plum, dark on pistachio.
            let want: UIStatusBarStyle = (body["style"] as? String) == "light" ? .lightContent : .darkContent
            if want != barStyle { barStyle = want; setNeedsStatusBarAppearanceUpdate() }
            // Keyboard and Home indicator follow the surface under the hand: dark on plum sheets, even in Light mode.
            applyKeyboardLook((body["keyboard"] as? String) == "dark")
        case "theme":
            // The Share Sheet reads the chosen colors from the App Group.
            saveTheme(body["value"] as? String ?? "")
        case "save":
            save(json: body["json"] as? String ?? "", day: body["day"] as? String ?? "")
        case "backup":
            backupNow(json: body["json"] as? String ?? "", stamp: body["stamp"] as? String ?? "")
        case "aiStatus":
            sendAIStatus()
        case "full":
            sendFull()
        case "fullBuy":
            Task { let note = await full.buy(); sendFull(note: note) }
        case "fullRestore":
            Task { let note = await full.restore(); sendFull(note: note) }
        case "shareImage":
            if let image = Self.cardImage(body["png"]) { shareCard(image) }
        case "saveImage":
            if let image = Self.cardImage(body["png"]) {
                UIImageWriteToSavedPhotosAlbum(image, self, #selector(cardSaved(_:didFinishSavingWithError:contextInfo:)), nil)
            } else { run("window.scalesImageSaved && window.scalesImageSaved({ ok: false })") }
        case "ai":
            generate(id: body["id"] as? String ?? "", instructions: body["instructions"] as? String ?? "", prompt: body["prompt"] as? String ?? "")
        default:
            break
        }
    }

    /// Whether VoiceOver is on (1.81.0): the quiet fade never dims the screen for someone who isn't looking at it.
    /// 2.33.0: how much bigger or smaller the iPhone's chosen text size is than the standard one (Large = 1).
    /// The page multiplies its type by this, and caps it so the layout still holds.
    static func textScale() -> Double {
        switch UIApplication.shared.preferredContentSizeCategory {
        case .extraSmall: return 0.82
        case .small: return 0.88
        case .medium: return 0.94
        case .large: return 1.0
        case .extraLarge: return 1.12
        case .extraExtraLarge: return 1.24
        case .extraExtraExtraLarge: return 1.35
        case .accessibilityMedium: return 1.6
        case .accessibilityLarge: return 1.9
        case .accessibilityExtraLarge: return 2.35
        case .accessibilityExtraExtraLarge: return 2.75
        case .accessibilityExtraExtraExtraLarge: return 3.1
        default: return 1.0
        }
    }

    private func sendTextScale() {
        run("window.scalesTextScale && window.scalesTextScale(\(Self.textScale()))")
    }

    private func sendA11y() {
        run("window.scalesA11y && window.scalesA11y({ voiceOver: \(UIAccessibility.isVoiceOverRunning) })")
    }

    // MARK: Apple Intelligence (2.6.0, a TestFlight test)
    // The page asks for one short piece of writing at a time and does all the counting itself. Apple's on-device
    // model writes it; nothing leaves the phone. On a phone without Apple Intelligence the page is told so.

    /// 2.36.0: tell the page what Apple holds about Scales Full: { owned, since, price, found, note }.
    private func sendFull(note: String = "") {
        Task {
            await full.refresh()
            runJSON("scalesFull", [full.snapshot(note: note)])
        }
    }

    private func sendAIStatus() {
        var status = "unsupported"
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available: status = "available"
            case .unavailable(let reason): status = "unavailable: \(reason)"
            @unknown default: status = "unavailable"
            }
        }
        #endif
        runJSON("scalesAI", [status])
    }

    private func generate(id: String, instructions: String, prompt: String) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            Task { @MainActor in
                do {
                    let session = LanguageModelSession(instructions: instructions)
                    let answer = try await session.respond(to: prompt)
                    self.runJSON("scalesAIResult", [id, answer.content, ""])
                } catch {
                    self.runJSON("scalesAIResult", [id, "", "\(error)"])
                }
            }
            return
        }
        #endif
        runJSON("scalesAIResult", [id, "", "unsupported"])
    }

    /// Calls window.<name> with string arguments, passed safely as JSON, if the page has it.
    private func runJSON(_ name: String, _ args: [String]) {
        guard let data = try? JSONSerialization.data(withJSONObject: args), let json = String(data: data, encoding: .utf8) else { return }
        run("window.\(name) && window.\(name).apply(null, \(json))")
    }

    /// 2.37.0: the status bar the page asked for; until it asks, it follows Light or Dark.
    private var barStyle: UIStatusBarStyle = .default
    override var preferredStatusBarStyle: UIStatusBarStyle { barStyle }

    /// The fixed icons, by the name the page uses. Automatic is the main icon and has no entry.
    private static let lookKey = "scales.look"
    private func applyLook(_ look: String) {
        let style: UIUserInterfaceStyle = look == "light" ? .light : look == "dark" ? .dark : .unspecified
        overrideUserInterfaceStyle = style
        view.window?.overrideUserInterfaceStyle = style
        setNeedsStatusBarAppearanceUpdate()
    }

    /// Dark keyboard and Home indicator whenever a plum sheet is up, so Light mode never raises a white keyboard over plum.
    private func applyKeyboardLook(_ dark: Bool) {
        web.overrideUserInterfaceStyle = dark ? .dark : .unspecified
    }

    private static let themeKey = "scales.theme"
    private func saveTheme(_ value: String) {
        let theme = value == "stone" ? "stone" : "pistachio"
        UserDefaults(suiteName: Inbox.group)?.set(theme, forKey: Self.themeKey)
    }

    /// On launch, copy the page's saved Colors into the App Group so Share Sheet matches before the page posts again.
    private func publishThemeFromStore() {
        guard let raw = store.data["scales.next.ui.v1"],
              let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] else {
            saveTheme("pistachio"); return
        }
        saveTheme((obj["theme"] as? String) ?? "pistachio")
    }

    // 2.39.1: the page's colors follow the phone's real Light or Dark, read from the window. The web view itself may be
    // darkened for the keyboard on plum sheets (applyKeyboardLook), which the page must not mistake for Dark mode.
    private var watchingAppearance = false
    private func sendAppearance() {
        guard let w = view.window else { return }
        let dark = w.traitCollection.userInterfaceStyle == .dark
        run("window.scalesAppearance && window.scalesAppearance('\(dark ? "dark" : "light")')")
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        view.window?.overrideUserInterfaceStyle = overrideUserInterfaceStyle
        if !watchingAppearance, let w = view.window {
            watchingAppearance = true
            w.registerForTraitChanges([UITraitUserInterfaceStyle.self]) { [weak self] (_: UIWindow, _: UITraitCollection) in self?.sendAppearance() }
        }
        sendAppearance()
        if web.url == nil && (!store.exists || legacyCheck) { migrate() }
    }

    private static let fixedIcons = ["pistachio": "AppIcon-Pistachio", "plum": "AppIcon-Plum", "bone": "AppIcon-Bone"]

    /// Which icon is on the Home Screen, for the choice in Settings.
    private func sendIcon(error: String? = nil) {
        let n = UIApplication.shared.alternateIconName
        let on = Self.fixedIcons.first { $0.value == n }?.key ?? "auto"
        run("window.scalesIcon && window.scalesIcon('\(on)')")
        if let error, let data = try? JSONSerialization.data(withJSONObject: [error]), let json = String(data: data, encoding: .utf8) {
            run("window.scalesIconError && window.scalesIconError(\(json)[0])")
        }
    }

    /// Daily save (1.77.0): Scales sends everything as one JSON file and it is written without asking, as
    /// "Scales backup.json" plus a dated copy (the last 14 kept). It goes to iCloud Drive, Scales, when the app
    /// has an iCloud container (iCloud.com.grahamdeno.scales from 1.77.1, when the person is signed in to iCloud),
    /// otherwise to Files, On My iPhone, Scales (also in the phone's iCloud Backup).
    /// Where backups go: iCloud Drive, Scales when iCloud is on, otherwise Files, On My iPhone, Scales. Call off the main thread.
    private static func backupFolder() -> (URL, String)? {
        let fm = FileManager.default
        var place = "files"
        var dir = fm.urls(for: .documentDirectory, in: .userDomainMask).first
        if let cloud = fm.url(forUbiquityContainerIdentifier: nil) { dir = cloud.appendingPathComponent("Documents"); place = "icloud" }
        guard let folder = dir else { return nil }
        try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
        return (folder, place)
    }

    /// How many thoughts a backup file holds (nil if it can't be read).
    private static func thoughtCount(_ data: Data) -> Int? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return (obj["thoughts"] as? [String: Any])?.count
    }

    /// Back up now (2.27.0): a file of the person's own, named with the date and time, never replaced or pruned.
    private func backupNow(json: String, stamp: String) {
        guard !json.isEmpty else { return }
        let clean = String(stamp.filter { $0.isNumber || $0 == "-" || $0 == " " || $0 == "." }.prefix(19))
        DispatchQueue.global(qos: .utility).async {
            var ok = false, place = "files"
            let name = "Scales backup \(clean.isEmpty ? "copy" : clean).json"
            if let found = Self.backupFolder() {
                let folder = found.0
                place = found.1
                ok = (try? Data(json.utf8).write(to: folder.appendingPathComponent(name), options: .atomic)) != nil
            }
            DispatchQueue.main.async {
                guard let args = try? JSONSerialization.data(withJSONObject: ["ok": ok, "where": place, "name": name]),
                      let s = String(data: args, encoding: .utf8) else { return }
                self.run("window.scalesBackedUp && window.scalesBackedUp(\(s))")
            }
        }
    }

    private func save(json: String, day: String) {
        guard !json.isEmpty else { return }
        DispatchQueue.global(qos: .utility).async {
            guard let found = Self.backupFolder() else { return }
            let (folder, place) = found
            let fm = FileManager.default
            let data = Data(json.utf8)
            // A copy with no thoughts never replaces one that has some (if the page ever starts empty).
            if Self.thoughtCount(data) == 0, let old = try? Data(contentsOf: folder.appendingPathComponent("Scales backup.json")),
               (Self.thoughtCount(old) ?? 0) > 0 {
                DispatchQueue.main.async { self.run("window.scalesSaved && window.scalesSaved({ ok: false, where: '\(place)' })") }
                return
            }
            let ok = (try? data.write(to: folder.appendingPathComponent("Scales backup.json"), options: .atomic)) != nil
            let stamp = String(day.filter { $0.isNumber || $0 == "-" }.prefix(10))
            if ok && !stamp.isEmpty {
                try? data.write(to: folder.appendingPathComponent("Scales \(stamp).json"), options: .atomic)
                if let names = try? fm.contentsOfDirectory(atPath: folder.path) {
                    let dated = names.filter { $0.hasPrefix("Scales 2") && $0.hasSuffix(".json") }.sorted()
                    for name in dated.dropLast(14) { try? fm.removeItem(at: folder.appendingPathComponent(name)) }
                }
            }
            DispatchQueue.main.async { self.run("window.scalesSaved && window.scalesSaved({ ok: \(ok), where: '\(place)' })") }
        }
    }

    // MARK: When the page can't start
    // The page is inside the app, so this should never show. If it does, a plain screen says so and offers Try again.

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        hideOffline()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { loadError(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { loadError(error) }

    private func loadError(_ error: Error) {
        // A load that was cancelled on purpose (a link handed to Safari) or turned into a download is not a failure.
        let e = error as NSError
        if e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return }
        failed()
    }

    private func failed() {
        ready = false
        showOffline()
    }

    private func retry() {
        hideOffline()
        if !store.exists { migrate() } else { start() }
    }

    @objc private func tryAgain() { retry() }

    private func showOffline() {
        if offline != nil { return }
        let ink = UIColor { $0.userInterfaceStyle == .dark
            ? UIColor(red: 0xF1 / 255, green: 0xE9 / 255, blue: 0xD8 / 255, alpha: 1)
            : UIColor(red: 0x2A / 255, green: 0x1E / 255, blue: 0x2E / 255, alpha: 1) }
        let panel = UIView(frame: view.bounds)
        panel.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        panel.backgroundColor = web.backgroundColor
        panel.layoutMargins = UIEdgeInsets(top: 0, left: 28, bottom: 0, right: 28)

        let title = UILabel()
        title.text = "Scales couldn't start."
        title.font = UIFontMetrics(forTextStyle: .title2).scaledFont(for: UIFont.systemFont(ofSize: 26, weight: .bold))
        title.adjustsFontForContentSizeCategory = true
        title.textColor = ink
        title.numberOfLines = 0

        let note = UILabel()
        note.text = "Try again. Your thoughts are safe on this phone."
        note.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont.systemFont(ofSize: 17))
        note.adjustsFontForContentSizeCategory = true
        note.textColor = ink
        note.numberOfLines = 0

        let button = UIButton(type: .system)
        button.setTitle("Try again", for: .normal)
        button.titleLabel?.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont.systemFont(ofSize: 17, weight: .semibold))
        button.titleLabel?.adjustsFontForContentSizeCategory = true
        button.tintColor = ink
        button.contentHorizontalAlignment = .leading
        button.addTarget(self, action: #selector(tryAgain), for: .touchUpInside)
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true

        let stack = UIStackView(arrangedSubviews: [title, note, button])
        stack.axis = .vertical
        stack.alignment = .fill
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: panel.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: panel.layoutMarginsGuide.trailingAnchor),
            stack.centerYAnchor.constraint(equalTo: panel.centerYAnchor)
        ])
        panel.accessibilityViewIsModal = true
        view.addSubview(panel)
        offline = panel
        UIAccessibility.post(notification: .screenChanged, argument: title)
    }

    private func hideOffline() {
        offline?.removeFromSuperview()
        offline = nil
    }

    // MARK: Links and downloads

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if action.shouldPerformDownload { return .download }
        let scheme = url.scheme ?? ""
        if ["blob", "data", "about"].contains(scheme) { return .allow }
        if url.scheme == WebScheme.scheme { return .allow }
        // Frames are allowed only from inside the app.
        if action.targetFrame?.isMainFrame == false { return .cancel }
        // Everything else (Wikiquote, the privacy policy, mail) opens in its own app or Safari.
        await UIApplication.shared.open(url)
        return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        // A missing file would otherwise show as a blank page.
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse, http.statusCode >= 400 {
            failed()
            return .cancel
        }
        return response.canShowMIMEType ? .allow : .download
    }

    /// target="_blank" links open outside the app.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { UIApplication.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    private var downloadURL: URL?
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(suggestedFilename)
        try? FileManager.default.removeItem(at: url)
        downloadURL = url
        return url
    }

    /// A finished download (a backup, a CSV) goes to the share sheet: Save to Files, Mail.
    func downloadDidFinish(_ download: WKDownload) {
        guard let url = downloadURL else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        present(sheet, animated: true)
    }

    /// If the page dies in the background, start it again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        store.flush()
        start()
    }
}

/// WKWebView subclass that drops WebKit's ^ v ✓ form bar, so Write and Edit feel like a native text view.
private final class ScalesWebView: WKWebView {
    override var inputAccessoryView: UIView? { nil }
}

/// Keeps the message handler from holding the controller forever.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { target?.userContentController(c, didReceive: m) }
}

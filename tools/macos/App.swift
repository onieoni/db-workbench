import AppKit
import WebKit

final class WorkbenchApp: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    private let nativeUpdates = NativeUpdates()
    private var backend: Process?
    private let lifetime = Pipe()
    private var origin: URL?
    private var terminating = false
    private var failed = false
    private var downloads: [ObjectIdentifier: (WKDownload, URL, URL)] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        makeMenu()
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(nativeUpdates, name: "dbWorkbenchUpdate")
        webView = WKWebView(frame: .zero, configuration: configuration)
        nativeUpdates.webView = webView
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 940),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "DB Workbench — 시작 중…"
        window.minSize = NSSize(width: 1000, height: 680)
        window.contentView = webView
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("DBWorkbenchWindow")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        startBackend()
    }

    private func makeMenu() {
        let menu = NSMenu()
        let appItem = NSMenuItem(); menu.addItem(appItem)
        let appMenu = NSMenu(); appItem.submenu = appMenu
        appMenu.addItem(withTitle: "DB Workbench 정보", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "DB Workbench 가리기", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "DB Workbench 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let editItem = NSMenuItem(); menu.addItem(editItem)
        let edit = NSMenu(title: "편집"); editItem.submenu = edit
        for (title, selector, key) in [("실행 취소", "undo:", "z"), ("잘라내기", "cut:", "x"),
                                       ("복사", "copy:", "c"), ("붙여넣기", "paste:", "v"), ("전체 선택", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key)
        }
        let viewItem = NSMenuItem(); menu.addItem(viewItem)
        let view = NSMenu(title: "보기"); viewItem.submenu = view
        let reload = view.addItem(withTitle: "화면 새로고침", action: #selector(reloadPage), keyEquivalent: "r")
        reload.target = self
        view.addItem(withTitle: "전체 화면", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
        NSApp.mainMenu = menu
    }

    @objc private func reloadPage() { webView.reload() }

    private func startBackend() {
        guard let resources = Bundle.main.resourceURL else { fail("앱 리소스를 찾지 못했습니다."); return }
        let process = Process()
        process.executableURL = resources.appendingPathComponent("backend/db-workbench-server")
        process.arguments = []
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let paths = ["/opt/homebrew/bin", "/usr/local/bin", home + "/.local/bin", home + "/.npm-global/bin",
                     env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"]
        env["PATH"] = paths.joined(separator: ":")
        let dataPath = env["DB_WORKBENCH_HOME"] ?? home + "/.db-workbench"
        env["DB_WORKBENCH_HOME"] = URL(fileURLWithPath:dataPath, relativeTo:FileManager.default.homeDirectoryForCurrentUser).standardizedFileURL.path
        if env["DBW_UPDATE_TRANSACTION"] != nil { env["DBW_UPDATE_GROUP"] = String(getpgrp()) }
        process.environment = env
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        process.standardInput = lifetime
        let output = Pipe(); process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self else { return }
                if self.terminating { NSApp.reply(toApplicationShouldTerminate: true) }
                else if !self.failed { self.fail("로컬 서버가 종료되었습니다. 앱을 다시 실행하세요.") }
            }
        }
        backend = process
        do { try process.run(); nativeUpdates.backend = process; nativeUpdates.receipt(ready:false) }
        catch { fail("로컬 서버를 시작하지 못했습니다. 앱을 다시 설치해 주세요."); return }
        // The host must not retain the child side: host death closes stdin in the backend.
        lifetime.fileHandleForReading.closeFile()
        output.fileHandleForWriting.closeFile()
        DispatchQueue.global().async { [weak self] in
            var data = Data()
            while data.count < 8192 {
                let byte = output.fileHandleForReading.readData(ofLength: 1)
                if byte.isEmpty || byte == Data([10]) { break }
                data.append(byte)
            }
            output.fileHandleForReading.closeFile()
            let response = (try? JSONSerialization.jsonObject(with: data)) as? [String: String]
            DispatchQueue.main.async { self?.handleReady(response) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self, self.origin == nil, !self.failed, !self.terminating else { return }
            self.fail("로컬 서버 시작 시간이 초과되었습니다. 실행 중인 DB Workbench를 종료한 뒤 다시 실행하세요.")
        }
    }

    private func handleReady(_ response: [String: String]?) {
        guard !failed, !terminating else { return }
        guard response?["status"] == "ready", let address = response?["url"], let url = URL(string: address),
              url.scheme == "http", url.host == "127.0.0.1", let port = url.port, (1...65535).contains(port),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else {
            fail(response?["code"] == "already_running"
                 ? "같은 데이터 폴더를 사용하는 DB Workbench가 실행 중입니다. 기존 앱 또는 터미널 서버를 먼저 종료하세요."
                 : "로컬 서버를 준비하지 못했습니다. 데이터 폴더의 접근 권한과 앱 설치 상태를 확인하세요.")
            return
        }
        origin = url
        nativeUpdates.origin = url
        nativeUpdates.receipt(ready:true)
        window.title = "DB Workbench"
        webView.load(URLRequest(url: url))
    }

    private func fail(_ message: String) {
        guard !failed else { return }; failed = true
        if ProcessInfo.processInfo.environment["DBW_UPDATE_TRANSACTION"] != nil { NSApp.terminate(nil); return }
        let alert = NSAlert(); alert.messageText = "DB Workbench를 열 수 없습니다"
        alert.informativeText = message; alert.addButton(withTitle: "종료")
        alert.runModal()
        NSApp.terminate(nil)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil); return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil); return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if terminating { return .terminateLater }
        if !failed && !nativeUpdates.restarting {
            let alert = NSAlert(); alert.messageText = "DB Workbench를 종료할까요?"
            alert.informativeText = "진행 중인 요청이 끝나면 종료합니다. 메모리에만 보관한 비밀번호와 저장하지 않은 입력은 사라집니다."
            alert.addButton(withTitle: "종료"); alert.addButton(withTitle: "취소")
            guard alert.runModal() == .alertFirstButtonReturn else { return .terminateCancel }
        }
        terminating = true
        window.title = "DB Workbench — 작업 정리 후 종료 중…"
        lifetime.fileHandleForWriting.closeFile()
        return backend?.isRunning == true ? .terminateLater : .terminateNow
    }

    func applicationWillTerminate(_ notification: Notification) {
        lifetime.fileHandleForWriting.closeFile()
    }

    private func isLocal(_ url: URL) -> Bool {
        guard let origin else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
            && url.user == nil && url.password == nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        let localBlob = origin.map { url.absoluteString.hasPrefix("blob:" + $0.absoluteString + "/") } ?? false
        if isLocal(url) || localBlob {
            decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
        } else {
            if navigationAction.navigationType == .linkActivated && ["http", "https"].contains(url.scheme ?? "") {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let destination = panel.url else { completionHandler(nil); return }
            do {
                let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false,
                                                       attributes: [.posixPermissions: 0o700])
                let staged = folder.appendingPathComponent("download")
                self.downloads[ObjectIdentifier(download)] = (download, staged, destination)
                completionHandler(staged)
            } catch { completionHandler(nil); self.downloadError() }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let (_, staged, destination) = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        defer { try? FileManager.default.removeItem(at: staged.deletingLastPathComponent()) }
        do {
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: staged.path)
            if FileManager.default.fileExists(atPath: destination.path) {
                _ = try FileManager.default.replaceItemAt(destination, withItemAt: staged)
            } else { try FileManager.default.moveItem(at: staged, to: destination) }
        } catch { downloadError() }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let (_, staged, _) = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: staged.deletingLastPathComponent())
            downloadError()
        }
    }

    private func downloadError() {
        let alert = NSAlert(); alert.messageText = "파일을 저장하지 못했습니다"
        alert.informativeText = "저장 위치의 권한과 여유 공간을 확인한 뒤 다시 저장하세요."
        alert.beginSheetModal(for: window)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert(); alert.messageText = message
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert(); alert.messageText = message
        alert.addButton(withTitle: "확인"); alert.addButton(withTitle: "취소")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel(); panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }
}

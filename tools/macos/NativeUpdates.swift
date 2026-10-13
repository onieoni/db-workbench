import AppKit
import WebKit

// Only the host can supply target paths and process identities. Web messages carry a version.
final class NativeUpdates: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    var origin: URL?
    var backend: Process?
    var restarting = false
    private var preparing = false
    private var receiptTimer: Timer?

    static func accepts(_ url: URL?, origin: URL?, mainFrame: Bool, version: String) -> Bool {
        guard mainFrame, let url, let origin,
              url.scheme == "http", url.host == "127.0.0.1", url.port == origin.port,
              url.user == nil, url.password == nil, version.count <= 40 else { return false }
        return version.range(of: #"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$"#, options:.regularExpression) != nil
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String:String], body["action"] == "requestUpdate",
              let version = body["version"],
              Self.accepts(message.frameInfo.request.url, origin:origin, mainFrame:message.frameInfo.isMainFrame, version:version),
              !preparing, !restarting else { return }
        begin(version)
    }

    private func event(_ phase: String, _ message: String = "") {
        guard let data = try? JSONSerialization.data(withJSONObject:["phase":phase,"message":message]),
              let json = String(data:data, encoding:.utf8) else { return }
        webView?.evaluateJavaScript("window.DBWorkbenchUpdateEvent?.(" + json + ")", completionHandler:nil)
    }

    private func begin(_ version: String) {
        let fm = FileManager.default
        let installed = Bundle.main.bundleURL.resolvingSymlinksInPath()
        do { try validateUpdateDestination(Bundle.main.bundleURL) }
        catch { event("failed", "앱을 쓰기 가능한 Applications 폴더에 설치한 뒤 업데이트하세요."); return }
        guard let resources = Bundle.main.resourceURL, let backend, backend.isRunning else { return }
        preparing = true; event("downloading")
        let root = fm.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("dbw-update-" + UUID().uuidString)
        let process = Process()
        process.executableURL = resources.appendingPathComponent("backend/db-workbench-server")
        process.arguments = ["--prepare-update",version,"--update-dir",root.path]
        process.environment = backend.environment
        process.standardInput = FileHandle.nullDevice; process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do {
            try fm.createDirectory(at:root, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
            try process.run()
        } catch { try? fm.removeItem(at:root); preparing = false; event("failed","업데이트를 시작하지 못했습니다."); return }
        DispatchQueue.global().async {
            process.waitUntilExit()
            DispatchQueue.main.async {
                guard process.terminationStatus == 0 else {
                    try? fm.removeItem(at:root); self.preparing = false
                    self.event("failed","업데이트 검증에 실패했습니다. gh 로그인, 디스크 공간과 Mac 호환성을 확인하세요."); return
                }
                self.webView?.evaluateJavaScript("window.DBWorkbenchBeforeUpdate?.() === true") { answer, error in
                    guard error == nil, answer as? Bool == true else {
                        try? fm.removeItem(at:root); self.preparing = false; self.event("cancelled"); return
                    }
                    self.arm(root, installed:installed, version:version, resources:resources, backend:backend)
                }
            }
        }
    }

    private func arm(_ root: URL, installed: URL, version: String, resources: URL, backend: Process) {
        let fm = FileManager.default
        do {
            try validateUpdateDestination(installed)
            let helper = root.appendingPathComponent("UpdateHelper")
            try fm.copyItem(at:resources.appendingPathComponent("UpdateHelper"), to:helper)
            let home = backend.environment?["DB_WORKBENCH_HOME"] ?? fm.homeDirectoryForCurrentUser.appendingPathComponent(".db-workbench").path
            var manifest = UpdateManifest(transactionID:UUID().uuidString, oldPID:ProcessInfo.processInfo.processIdentifier,
                oldBackendPID:backend.processIdentifier, installedApp:installed.path,
                stagedApp:root.appendingPathComponent("extracted/DB Workbench.app").path, expectedVersion:version,
                dataDirectory:URL(fileURLWithPath:home).standardizedFileURL.path, transactionDirectory:root.path)
            manifest.installedVersion = Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? ""
            let file = root.appendingPathComponent("manifest.json")
            try JSONEncoder().encode(manifest).write(to:file, options:.atomic)
            try fm.setAttributes([.posixPermissions:0o600], ofItemAtPath:file.path)
            let worker = Process(); worker.executableURL = helper; worker.arguments = [file.path]
            worker.environment = backend.environment; worker.standardInput = FileHandle.nullDevice
            worker.standardOutput = FileHandle.nullDevice; worker.standardError = FileHandle.nullDevice
            try worker.run(); event("preparing")
            DispatchQueue.global().async {
                let armed = updateWait(120) {
                    readUpdateJSON(root.appendingPathComponent("armed.json"))?["transactionID"] as? String == manifest.transactionID || !worker.isRunning
                }
                DispatchQueue.main.async {
                    guard armed, worker.isRunning,
                          readUpdateJSON(root.appendingPathComponent("armed.json"))?["transactionID"] as? String == manifest.transactionID else {
                        self.cancelWorker(root, worker:worker, phase:"failed", message:"교체 준비에 실패했습니다. 기존 앱은 유지됩니다."); return
                    }
                    // Recheck after the potentially slow same-volume copy too.
                    self.webView?.evaluateJavaScript("window.DBWorkbenchBeforeUpdate?.() === true") { answer, error in
                        guard error == nil, answer as? Bool == true else {
                            // The helper is waiting for this host; cancellation must stop it before any shutdown.
                            self.cancelWorker(root, worker:worker, phase:"cancelled", message:""); return
                        }
                        self.restarting = true; self.event("restarting"); NSApp.terminate(nil)
                    }
                }
            }
        } catch { preparing = false; event("failed","교체 준비에 실패했습니다. 기존 앱은 유지됩니다.") }
    }

    private func cancelWorker(_ root: URL, worker: Process, phase: String, message: String) {
        // Never authorize a retry while an abandoned helper may still act.
        do { try updateJSON(["cancelled":true],root.appendingPathComponent("cancel.json")) }
        catch { event("cancelling","취소 요청을 기록하지 못했습니다. 도우미가 종료될 때까지 기다립니다."); return }
        event("cancelling")
        DispatchQueue.global().async {
            worker.waitUntilExit()
            DispatchQueue.main.async {
                self.preparing = false; self.event(phase,message)
                try? FileManager.default.removeItem(at:root)
            }
        }
    }

    // Called immediately after backend launch and again after its validated ready message.
    func receipt(ready: Bool) {
        guard let path = ProcessInfo.processInfo.environment["DBW_UPDATE_TRANSACTION"],
              let backend else { return }
        let root = URL(fileURLWithPath:path)
        guard let data = try? Data(contentsOf:root.appendingPathComponent("manifest.json")), data.count < 16384,
              let manifest = try? JSONDecoder().decode(UpdateManifest.self, from:data),
              manifest.transactionDirectory == root.path,
              manifest.installedApp == Bundle.main.bundleURL.resolvingSymlinksInPath().path,
              manifest.expectedVersion == Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String else { return }
        try? updateJSON(["transactionID":manifest.transactionID, "pid":ProcessInfo.processInfo.processIdentifier,
                         "backendPID":backend.processIdentifier], root.appendingPathComponent(ready ? "ready.json" : "started.json"))
        if receiptTimer == nil {
            receiptTimer = Timer.scheduledTimer(withTimeInterval:0.5, repeats:true) { [weak self] timer in
                guard FileManager.default.fileExists(atPath:root.path) else { timer.invalidate(); return }
                if readUpdateJSON(root.appendingPathComponent("stop.json"))?["transactionID"] as? String == manifest.transactionID {
                    self?.restarting = true; NSApp.terminate(nil); timer.invalidate()
                }
            }
        }
    }
}

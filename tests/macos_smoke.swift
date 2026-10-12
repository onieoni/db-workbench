// Compile beside App.swift into a COPY of the built app for a real WKWebView smoke test.
import AppKit
import WebKit

private func finish(_ status: Int32, _ message: String) {
    print(message); fflush(stdout)
    exit(status)
}

@main
struct NativeSmoke {
    static func main() {
        let destination = URL(fileURLWithPath: ProcessInfo.processInfo.environment["DBW_SMOKE_OUTPUT"]!)
        let filename = "db-workbench-smoke-" + UUID().uuidString + ".sql"
        let app = NSApplication.shared
        let delegate = WorkbenchApp()
        app.setActivationPolicy(.regular); app.delegate = delegate
        var stage = 0
        var checking = false
        let started = Date()
        let activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "Native packaging smoke test")
        defer { ProcessInfo.processInfo.endActivity(activity) }
        DispatchQueue.global().asyncAfter(deadline: .now() + 45) {
            finish(1, "FAIL: native smoke watchdog expired")
        }
        let expected = "-- Native export smoke\nSELECT '한글' AS value;\n"
        print("Native smoke starting"); fflush(stdout)
        let timer = Timer(timeInterval: 0.2, repeats: true) { _ in
            if Date().timeIntervalSince(started) > 35 { finish(1, "FAIL: native smoke timed out at stage \(stage)") }
            guard let web = delegate.webView else { return }
            if stage == 0 && !checking && web.url?.scheme == "http" && !web.isLoading {
                checking = true
                print("Native page loaded"); fflush(stdout)
                web.callAsyncJavaScript("""
                    const state = await (await fetch('/api/state', {headers:{'X-DB-Workbench':'1'}})).json();
                    if (state.connections.length !== 0 || !document.querySelector('#welcome')) throw new Error('initial UI');
                    const forbidden = await fetch('/api/state');
                    if (forbidden.status !== 403) throw new Error('missing API guard');
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(new Blob([script], {type:'application/sql'}));
                    a.download = filename; document.body.append(a); a.click();
                    return document.title;
                    """, arguments: ["script": expected, "filename": filename], in: nil, in: .page) { result in
                        switch result {
                        case .success: stage = 1; checking = false; print("Download requested"); fflush(stdout)
                        case .failure(let error): finish(1, "FAIL: WKWebView \(error.localizedDescription)")
                        }
                    }
            } else if stage == 1, delegate.window.attachedSheet is NSSavePanel {
                stage = 3
                print("SAVE_READY: click Save in the native dialog"); fflush(stdout)
            } else if stage == 3 && !checking && FileManager.default.fileExists(atPath: destination.appendingPathComponent(filename).path) {
                checking = true
                do {
                    let file = destination.appendingPathComponent(filename)
                    let body = try String(contentsOf: file, encoding: .utf8)
                    guard body == expected else { finish(1, "FAIL: exported content changed"); return }
                    let attrs = try FileManager.default.attributesOfItem(atPath: file.path)
                    guard (attrs[.posixPermissions] as? NSNumber)?.intValue == 0o600 else { finish(1, "FAIL: export permissions"); return }
                } catch { finish(1, "FAIL: export read: \(error.localizedDescription)") }
                web.takeSnapshot(with: nil) { image, error in
                    guard let image, let tiff = image.tiffRepresentation,
                          let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else {
                        finish(1, "FAIL: native screenshot"); return
                    }
                    do { try png.write(to: destination.appendingPathComponent(filename + ".png")) }
                    catch { finish(1, "FAIL: snapshot save") }
                    finish(0, "PASS: WKWebView initial UI, guarded API, Korean SQL Blob download, save panel, 0600 file, screenshot")
                }
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        RunLoop.main.add(timer, forMode: .modalPanel)
        app.run()
        finish(1, "FAIL: application exited before smoke completion")
    }
}

import Foundation
import Darwin

struct UpdateManifest: Codable {
    var formatVersion = 1
    let transactionID: String
    let oldPID: Int32
    let oldBackendPID: Int32
    let installedApp: String
    let stagedApp: String
    var installedVersion = "0.1.0"
    let expectedVersion: String
    let dataDirectory: String
    let transactionDirectory: String
}

enum UpdateError: Error { case failed(String) }

func updateJSON(_ value: [String: Any], _ url: URL) throws {
    try JSONSerialization.data(withJSONObject: value).write(to: url, options: .atomic)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
}

func processAlive(_ pid: Int32) -> Bool { pid > 1 && (kill(pid, 0) == 0 || errno == EPERM) }

func updateWait(_ seconds: Double, _ test: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    repeat { if test() { return true }; Thread.sleep(forTimeInterval: 0.2) } while Date() < deadline
    return test()
}

func readUpdateJSON(_ url: URL) -> [String: Any]? {
    guard let data = try? Data(contentsOf: url), data.count < 16384 else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}

struct UpdateOperations {
    var validate: (URL, String) throws -> Void
    var oldExited: (UpdateManifest) -> Bool
    var launch: (URL, String, URL?) throws -> Int32
    var ready: (Int32, UpdateManifest) -> Bool
    var stop: (Int32, UpdateManifest) -> Bool

    static func live() -> UpdateOperations {
        // Retain Process instances and reap exited children; kill(pid,0) alone sees zombies.
        var children: [Int32: Process] = [:]
        return UpdateOperations(validate: validateNativeApp, oldExited: { m in
            let root = URL(fileURLWithPath:m.transactionDirectory)
            _ = updateWait(120) {
                (!processAlive(m.oldPID) && !processAlive(m.oldBackendPID)) || FileManager.default.fileExists(atPath:root.appendingPathComponent("cancel.json").path)
            }
            return !FileManager.default.fileExists(atPath:root.appendingPathComponent("cancel.json").path) && !processAlive(m.oldPID) && !processAlive(m.oldBackendPID)
        }, launch: { app, data, transaction in
            let process = Process(); process.executableURL = app.appendingPathComponent("Contents/MacOS/DBWorkbench")
            var env = ProcessInfo.processInfo.environment
            env["DB_WORKBENCH_HOME"] = data
            env.removeValue(forKey: "DBW_UPDATE_TRANSACTION")
            if let transaction { env["DBW_UPDATE_TRANSACTION"] = transaction.path }
            process.environment = env
            process.standardInput = FileHandle.nullDevice; process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run(); children[process.processIdentifier] = process
            return process.processIdentifier
        }, ready: { pid, m in
            let root = URL(fileURLWithPath: m.transactionDirectory)
            return updateWait(60) {
                guard children[pid]?.isRunning == true,
                      let value = readUpdateJSON(root.appendingPathComponent("ready.json")),
                      value["transactionID"] as? String == m.transactionID,
                      value["pid"] as? Int32 == pid,
                      let backend = value["backendPID"] as? Int32,
                      processAlive(backend) else { return false }
                return true
            }
        }, stop: { pid, m in
            let root = URL(fileURLWithPath: m.transactionDirectory)
            try? updateJSON(["transactionID":m.transactionID], root.appendingPathComponent("stop.json"))
            return updateWait(120) {
                guard children[pid]?.isRunning != true else { return false }
                // Host writes started before launching its backend. Absence is safe only
                // if it exited before backend launch; host owns the child's lifetime pipe.
                if let value = readUpdateJSON(root.appendingPathComponent("started.json")),
                   let backend = value["backendPID"] as? Int32 { return !processAlive(backend) }
                return false
            }
        })
    }
}

func validateNativeApp(_ app: URL, _ version: String) throws {
    let fm = FileManager.default
    guard app.resolvingSymlinksInPath().standardizedFileURL.path == app.standardizedFileURL.path,
          let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")),
          info["CFBundleIdentifier"] as? String == "com.onieoni.dbworkbench",
          info["CFBundleExecutable"] as? String == "DBWorkbench",
          info["CFBundleShortVersionString"] as? String == version,
          fm.isExecutableFile(atPath: app.appendingPathComponent("Contents/MacOS/DBWorkbench").path) else {
        throw UpdateError.failed("앱 식별자 또는 버전 검증에 실패했습니다.")
    }
    let verify = Process(); verify.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
    verify.arguments = ["--verify", "--deep", "--strict", app.path]
    verify.standardOutput = FileHandle.nullDevice; verify.standardError = FileHandle.nullDevice
    try verify.run(); verify.waitUntilExit()
    guard verify.terminationStatus == 0 else { throw UpdateError.failed("앱 서명 검증에 실패했습니다.") }
}

func validateUpdateDestination(_ app: URL) throws {
    let fm = FileManager.default
    let parent = app.deletingLastPathComponent()
    let path = app.standardizedFileURL.path
    guard app.path == path, app.resolvingSymlinksInPath().path == path,
          !path.hasPrefix("/Volumes/"), !path.contains("/AppTranslocation/"),
          app.pathExtension == "app", fm.isWritableFile(atPath: parent.path),
          fm.isWritableFile(atPath: app.path),
          (try fm.attributesOfItem(atPath: app.path)[.ownerAccountID] as? NSNumber)?.uint32Value == getuid()
    else { throw UpdateError.failed("앱을 쓰기 가능한 Applications 폴더에 설치한 뒤 업데이트하세요.") }
}

struct UpdateTransaction {
    let operations: UpdateOperations
    func run(_ m: UpdateManifest) throws {
        let fm = FileManager.default
        let installed = URL(fileURLWithPath: m.installedApp)
        let staged = URL(fileURLWithPath: m.stagedApp)
        let root = URL(fileURLWithPath: m.transactionDirectory)
        let parent = installed.deletingLastPathComponent()
        let replacement = parent.appendingPathComponent(".dbw-new-" + m.transactionID + ".app")
        let backup = parent.appendingPathComponent(".dbw-backup-" + m.transactionID + ".app")
        var backedUp = false
        var candidatePID: Int32?
        do {
            guard m.formatVersion == 1, UUID(uuidString: m.transactionID) != nil,
                  m.oldPID > 1, m.oldBackendPID > 1,
                  !fm.fileExists(atPath: backup.path), !fm.fileExists(atPath: replacement.path) else {
                throw UpdateError.failed("업데이트 상태를 확인할 수 없습니다.")
            }
            try operations.validate(installed, m.installedVersion)
            let identity = try fm.attributesOfItem(atPath: installed.path)[.systemFileNumber] as? NSNumber
            try operations.validate(staged, m.expectedVersion)
            try fm.copyItem(at: staged, to: replacement)
            try operations.validate(replacement, m.expectedVersion)
            try updateJSON(["transactionID":m.transactionID], root.appendingPathComponent("armed.json"))
            guard operations.oldExited(m) else { throw UpdateError.failed("기존 앱이 종료되지 않아 교체하지 않았습니다.") }
            guard (try fm.attributesOfItem(atPath: installed.path)[.systemFileNumber] as? NSNumber) == identity else { throw UpdateError.failed("업데이트 대상이 변경되었습니다.") }
            try operations.validate(installed, m.installedVersion)
            try fm.moveItem(at: installed, to: backup); backedUp = true
            try fm.moveItem(at: replacement, to: installed)
            candidatePID = try operations.launch(installed, m.dataDirectory, root)
            guard operations.ready(candidatePID!, m) else { throw UpdateError.failed("새 앱 시작을 확인하지 못했습니다.") }
            try updateJSON(["status":"complete"], root.appendingPathComponent("result.json"))
            try? fm.removeItem(at: backup)
        } catch {
            var restored = false
            if backedUp {
                let stopped = candidatePID.map { operations.stop($0, m) } ?? true
                if stopped {
                    do {
                        if fm.fileExists(atPath: installed.path) { try fm.removeItem(at: installed) }
                        try fm.moveItem(at: backup, to: installed)
                        _ = try operations.launch(installed, m.dataDirectory, nil)
                        restored = true
                    } catch { /* Preserve installed old app or its backup for manual recovery. */ }
                }
            }
            try? updateJSON(["status":"failed", "restored":restored,
                             "backup":backup.path, "installed":installed.path], root.appendingPathComponent("result.json"))
            try? fm.removeItem(at: replacement)
            throw error
        }
    }
}

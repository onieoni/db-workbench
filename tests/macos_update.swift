import Foundation

@main struct UpdateTests {
    static func main() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: root) }
        for scenario in ["success", "oldAlive", "launchFailure", "candidateAlive", "restoreFailure", "cancelled", "cancelDuringCopy", "cancelAfterWait"] {
            let folder = root.appendingPathComponent(scenario)
            try fm.createDirectory(at: folder, withIntermediateDirectories: false)
            let installed = folder.appendingPathComponent("DB Workbench.app")
            let staged = folder.appendingPathComponent("staged.app")
            for path in [installed, staged] { try fm.createDirectory(at: path, withIntermediateDirectories: false) }
            try Data("old".utf8).write(to: installed.appendingPathComponent("version"))
            try Data("new".utf8).write(to: staged.appendingPathComponent("version"))
            let manifest = UpdateManifest(transactionID: UUID().uuidString, oldPID: 123, oldBackendPID: 124,
                installedApp: installed.path, stagedApp: staged.path, expectedVersion: "0.2.0",
                dataDirectory: folder.appendingPathComponent("사용자 설정 path").path, transactionDirectory: folder.path)
            if scenario == "cancelled" { try updateJSON(["cancelled":true],folder.appendingPathComponent("cancel.json")) }
            var launches = 0
            let ops = UpdateOperations(validate: { path,_ in
                if scenario == "cancelDuringCopy" && path.lastPathComponent.hasPrefix(".dbw-new-") {
                    try updateJSON(["cancelled":true],folder.appendingPathComponent("cancel.json"))
                }
            }, oldExited: { _ in
                if scenario == "cancelAfterWait" { try? updateJSON(["cancelled":true],folder.appendingPathComponent("cancel.json")) }
                return scenario != "oldAlive"
            },
                launch: { app, data, transaction in
                    precondition(data == manifest.dataDirectory)
                    launches += 1
                    if scenario == "restoreFailure" { throw UpdateError.failed("launch") }
                    return 345
                }, ready: { _,_ in scenario == "success" }, stop: { _,_ in scenario != "candidateAlive" })
            do {
                try UpdateTransaction(operations: ops).run(manifest)
                precondition(scenario == "success")
            } catch { precondition(scenario != "success") }
            let actual = try String(contentsOf: installed.appendingPathComponent("version"), encoding: .utf8)
            if scenario == "success" || scenario == "candidateAlive" { precondition(actual == "new") }
            else { precondition(actual == "old") }
            if scenario == "oldAlive" || scenario.hasPrefix("cancel") { precondition(launches == 0) }
            if scenario == "candidateAlive" || scenario == "restoreFailure" {
                precondition(fm.fileExists(atPath: folder.appendingPathComponent("result.json").path))
            }
        }
        print("Native update transaction tests passed: replace, live-process refusal, rollback, blocked recovery, custom data path")
    }
}

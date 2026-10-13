// Temporary copies of the built app only. Never points at an installed user app.
import Foundation
import Darwin

@main struct NativeIntegration {
    static func main() throws {
        guard CommandLine.arguments.count == 2 else { fatalError("temporary fixture root required") }
        let root = URL(fileURLWithPath:CommandLine.arguments[1]).resolvingSymlinksInPath()
        let fm = FileManager.default
        let installed = root.appendingPathComponent("installed/DB Workbench.app")
        let staged = root.appendingPathComponent("staged/DB Workbench.app")
        let transaction = root.appendingPathComponent("transaction")
        try fm.createDirectory(at:transaction,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        let data = root.appendingPathComponent("사용자 설정 path")
        try fm.createDirectory(at:data,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        let sentinel = data.appendingPathComponent("settings-sentinel.txt")
        try Data("keep settings".utf8).write(to:sentinel)
        let prior = Process();prior.executableURL=URL(fileURLWithPath:"/bin/sleep");prior.arguments=["0.1"]
        try prior.run();prior.waitUntilExit()
        let info = NSDictionary(contentsOf:installed.appendingPathComponent("Contents/Info.plist"))!
        let version = info["CFBundleShortVersionString"] as! String
        var m = UpdateManifest(transactionID:UUID().uuidString,oldPID:prior.processIdentifier,oldBackendPID:prior.processIdentifier,
            installedApp:installed.path,stagedApp:staged.path,expectedVersion:version,
            dataDirectory:data.path,transactionDirectory:transaction.path)
        m.installedVersion=version
        try JSONEncoder().encode(m).write(to:transaction.appendingPathComponent("manifest.json"))
        try validateUpdateDestination(installed)
        try UpdateTransaction(operations:.live()).run(m)
        guard let receipt=readUpdateJSON(transaction.appendingPathComponent("ready.json")),
              let host=receipt["pid"] as? Int32, let backend=receipt["backendPID"] as? Int32 else { fatalError("missing readiness") }
        precondition(processAlive(host)&&processAlive(backend))
        let preserved = try String(contentsOf:sentinel,encoding:.utf8)
        precondition(preserved == "keep settings")
        precondition(fm.fileExists(atPath:data.appendingPathComponent("connections.json").path) || fm.fileExists(atPath:data.appendingPathComponent(".instance.lock").path))
        try updateJSON(["transactionID":m.transactionID],transaction.appendingPathComponent("stop.json"))
        guard updateWait(20,{!processAlive(backend)}) else { fatalError("backend did not stop") }
        print("PASS: actual signed app replacement, real host/backend restart, custom data path preserved, graceful shutdown")
    }
}

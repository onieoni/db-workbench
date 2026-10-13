import Foundation
import Darwin
@main struct EarlyExitTests {
    static func main() throws {
        let fm=FileManager.default
        let root=fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at:root,withIntermediateDirectories:false)
        defer { try? fm.removeItem(at:root) }
        let app=root.appendingPathComponent("fixture.app")
        try fm.createDirectory(at:app.appendingPathComponent("Contents/MacOS"),withIntermediateDirectories:true)
        let executable=app.appendingPathComponent("Contents/MacOS/DBWorkbench")
        try Data("#!/bin/sh\nexit 0\n".utf8).write(to:executable)
        try fm.setAttributes([.posixPermissions:0o755],ofItemAtPath:executable.path)
        let m=UpdateManifest(transactionID:UUID().uuidString,oldPID:123,oldBackendPID:124,
            installedApp:app.path,stagedApp:app.path,expectedVersion:"0.2.0",dataDirectory:root.path,transactionDirectory:root.path)
        let ops=UpdateOperations.live(oldWait:0.1,readyWait:0.1,stopWait:0.3)
        let pid=try ops.launch(app,root.path,root)
        precondition(!ops.ready(pid,m))
        precondition(!fm.fileExists(atPath:root.appendingPathComponent("started.json").path))
        precondition(ops.stop(pid,m),"Exited-before-receipt host must permit rollback")
        // An exited host with an unreported descendant must not permit rollback.
        try Data("#!/bin/sh\n/bin/sleep 1 &\nexit 0\n".utf8).write(to:executable)
        let lingering=try ops.launch(app,root.path,root)
        precondition(!ops.ready(lingering,m))
        precondition(!ops.stop(lingering,m),"Unreported live descendant must block rollback")
        Thread.sleep(forTimeInterval:1.2)
        precondition(ops.stop(lingering,m))
        print("PASS: early exit permits rollback; unreported descendant blocks until whole group exits")
    }
}

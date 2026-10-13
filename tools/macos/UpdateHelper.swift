import AppKit

@main struct UpdateHelper {
    static func main() {
        do {
            guard CommandLine.arguments.count == 2 else { throw UpdateError.failed("잘못된 업데이트 요청입니다.") }
            let file = URL(fileURLWithPath: CommandLine.arguments[1])
            let root = file.deletingLastPathComponent()
            let attrs = try FileManager.default.attributesOfItem(atPath: root.path)
            guard root.resolvingSymlinksInPath().path == root.path,
                  (attrs[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),
                  (attrs[.posixPermissions] as? NSNumber)?.intValue == 0o700,
                  file.lastPathComponent == "manifest.json" else { throw UpdateError.failed("업데이트 폴더를 확인할 수 없습니다.") }
            let data = try Data(contentsOf: file)
            guard data.count < 16384 else { throw UpdateError.failed("잘못된 업데이트 요청입니다.") }
            let m = try JSONDecoder().decode(UpdateManifest.self, from: data)
            guard m.transactionDirectory == root.path,
                  URL(fileURLWithPath:m.stagedApp).standardizedFileURL.path == root.appendingPathComponent("extracted/DB Workbench.app").path,
                  m.dataDirectory.hasPrefix("/"),
                  m.expectedVersion.range(of: #"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$"#, options:.regularExpression) != nil
            else { throw UpdateError.failed("잘못된 업데이트 대상입니다.") }
            try validateUpdateDestination(URL(fileURLWithPath:m.installedApp))
            try UpdateTransaction(operations:.live()).run(m)
            // Successful replacement no longer needs downloaded archives or helper files.
            try? FileManager.default.removeItem(at: root)
        } catch {
            if CommandLine.arguments.count == 2 {
                let root = URL(fileURLWithPath:CommandLine.arguments[1]).deletingLastPathComponent()
                if FileManager.default.fileExists(atPath:root.appendingPathComponent("cancel.json").path) {
                    try? FileManager.default.removeItem(at:root); exit(0)
                }
            }
            if CommandLine.arguments.count == 2,
               let data = try? Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1])),
               let m = try? JSONDecoder().decode(UpdateManifest.self,from:data), processAlive(m.oldPID) {
                exit(1) // The still-running host presents the failure and preserves its UI.
            }
            let alert = NSAlert(); alert.messageText = "업데이트를 완료하지 못했습니다"
            alert.informativeText = "기존 앱이 종료되지 않았거나 새 앱을 시작하지 못했습니다. 기존 앱 또는 설치 폴더의 .dbw-backup 앱을 확인하세요. 실행 중인 앱은 강제 종료하지 않았습니다."
            alert.addButton(withTitle:"확인"); alert.runModal()
            exit(1)
        }
    }
}

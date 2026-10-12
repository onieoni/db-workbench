import AppKit

let app = NSApplication.shared
let delegate = WorkbenchApp()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()

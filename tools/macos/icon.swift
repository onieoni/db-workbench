import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
                                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                  isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        let transform = AffineTransform(scale: CGFloat(pixels) / 1024)
        (transform as NSAffineTransform).concat()
        NSColor(calibratedRed: 0.06, green: 0.10, blue: 0.18, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: 50, y: 50, width: 924, height: 924), xRadius: 210, yRadius: 210).fill()
        let teal = NSColor(calibratedRed: 0.32, green: 0.87, blue: 0.77, alpha: 1)
        for y in [CGFloat(240), 395, 550] {
            teal.withAlphaComponent(y == 550 ? 1 : 0.72).setFill()
            NSBezierPath(roundedRect: NSRect(x: 252, y: y, width: 520, height: 190), xRadius: 65, yRadius: 65).fill()
            NSColor(calibratedRed: 0.09, green: 0.22, blue: 0.28, alpha: 1).setStroke()
            let line = NSBezierPath(ovalIn: NSRect(x: 252, y: y + 102, width: 520, height: 105))
            line.lineWidth = 20; line.stroke()
        }
        teal.setFill(); NSBezierPath(ovalIn: NSRect(x: 252, y: 665, width: 520, height: 105)).fill()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        try rep.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent("icon_\(size)x\(size)\(suffix).png"))
    }
}

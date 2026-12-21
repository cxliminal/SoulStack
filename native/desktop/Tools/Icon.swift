import AppKit

// Draw the three paths of public/mark.svg at every iconset resolution,
// using the blue wordmark palette of the workspace.
func color(_ hex: Int) -> CGColor {
    CGColor(
        srgbRed: CGFloat((hex >> 16) & 255) / 255,
        green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
}
func gradient(_ g: CGContext, _ shape: CGPath, _ from: Int, _ to: Int) {
    let colors = [color(from), color(to)] as CFArray
    let grad = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors, locations: [0, 1])!
    let rect = shape.boundingBox
    g.saveGState()
    g.addPath(shape)
    g.clip()
    g.drawLinearGradient(
        grad, start: CGPoint(x: rect.midX, y: rect.minY),
        end: CGPoint(x: rect.midX, y: rect.maxY), options: [])
    g.restoreGState()
}
func stackShape(_ y: CGFloat, top: Bool) -> CGPath {
    let line = CGMutablePath()
    line.move(to: CGPoint(x: top ? 3.5 : 3, y: y))
    line.addQuadCurve(to: CGPoint(x: 3.6, y: y + 3), control: CGPoint(x: 1, y: y + 1.5))
    line.addLine(to: CGPoint(x: 17, y: y + 10))
    line.addQuadCurve(to: CGPoint(x: 23, y: y + 10), control: CGPoint(x: 20, y: y + 11.6))
    line.addLine(to: CGPoint(x: 36.4, y: y + 3))
    line.addQuadCurve(to: CGPoint(x: top ? 36.5 : 37, y: y), control: CGPoint(x: 39, y: y + 1.5))
    if top {
        line.addLine(to: CGPoint(x: 23, y: 3))
        line.addQuadCurve(to: CGPoint(x: 17, y: 3), control: CGPoint(x: 20, y: 1.4))
    } else {
        line.addLine(to: CGPoint(x: 32, y: y - 3))
        line.addLine(to: CGPoint(x: 8, y: y - 3))
    }
    line.closeSubpath()
    return line
}
func render(_ size: Int) -> Data {
    let ctx = CGContext(
        data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(size) / 1024
    ctx.translateBy(x: 0, y: CGFloat(size))
    ctx.scaleBy(x: scale, y: -scale)
    let tile = CGPath(
        roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 185, cornerHeight: 185,
        transform: nil)
    ctx.saveGState()
    ctx.setShadow(
        offset: CGSize(width: 0, height: -10 * scale), blur: 22 * scale,
        color: CGColor(srgbRed: 0.01, green: 0.05, blue: 0.14, alpha: 0.28))
    ctx.setFillColor(color(0xf3fbff))
    ctx.addPath(tile)
    ctx.fillPath()
    ctx.restoreGState()
    gradient(ctx, tile, 0xfcffff, 0xd3ecff)
    ctx.addPath(tile)
    ctx.setLineWidth(5)
    ctx.setStrokeColor(color(0xffffff))
    ctx.strokePath()
    ctx.translateBy(x: 142, y: 148)
    ctx.scaleBy(x: 18.5, y: 18.5)
    for (y, from, to) in [(26, 0x0788ed, 0x004998), (18, 0x23b6ff, 0x0069d8), (10, 0x71daff, 0x1486f5)] {
        let path = stackShape(CGFloat(y), top: y == 10)
        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: -12 * scale), blur: 22 * scale,
            color: CGColor(srgbRed: 0, green: 0.16, blue: 0.45, alpha: 0.24))
        ctx.addPath(path)
        ctx.setFillColor(color(to))
        ctx.fillPath()
        ctx.restoreGState()
        gradient(ctx, path, from, to)
    }
    ctx.beginPath()
    ctx.move(to: CGPoint(x: 12, y: 9))
    ctx.addQuadCurve(to: CGPoint(x: 27, y: 9), control: CGPoint(x: 19, y: 13))
    ctx.addQuadCurve(to: CGPoint(x: 12, y: 9), control: CGPoint(x: 20, y: 18))
    ctx.setFillColor(color(0xffffff))
    ctx.fillPath()
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return rep.representation(using: .png, properties: [:])!
}
let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    for factor in 1...2 {
        let file = "icon_\(size)x\(size)" + (factor == 2 ? "@2x" : "") + ".png"
        try render(size * factor).write(to: folder.appendingPathComponent(file))
    }
}

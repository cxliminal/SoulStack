import Foundation
import PDFKit
import Vision
import ImageIO
import UniformTypeIdentifiers

// stdin carries the bytes, never a filename, URL or a shell command.
func extractPDF(_ data: Data) {
    guard let doc = PDFDocument(data: data) else { exit(1) }
    guard !doc.isLocked, doc.allowsCopying else { exit(2) }
    var text = ""
    var pages = 0
    let limit = 32_000
    while pages < min(150, doc.pageCount) && text.utf16.count <= limit {
        autoreleasepool {
            if let page = doc.page(at: pages)?.string, !page.isEmpty {
                if !text.isEmpty { text.append("\n") }
                let length = limit + 1 - text.utf16.count
                text.append(String(decoding: page.utf16.prefix(length), as: UTF16.self))
            }
        }
        pages += 1
    }
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { exit(3) }
    let result = try! JSONSerialization.data(withJSONObject: [
        "text": text, "pageLimit": pages < doc.pageCount && text.utf16.count <= limit
    ])
    FileHandle.standardOutput.write(result)
}

func decodeImage(_ data: Data) -> CGImage {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let kind = CGImageSourceGetType(source),
          ["public.jpeg", "public.png", "org.webmproject.webp", "com.compuserve.gif", "public.heic",
           "public.heif", "public.avif", "public.tiff", "com.microsoft.bmp"].contains(kind as String),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0 else { exit(1) }
    guard width <= 32_768, height <= 32_768, width * height <= 50_000_000 else { exit(4) }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 1600
    ]
    // Render in a fresh bitmap instead of passing through EXIF, GPS or embedded previews.
    guard let frame = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: frame.width, height: frame.height,
              bitsPerComponent: 8, bytesPerRow: 0, space: colorSpace,
              bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { exit(1) }
    let bounds = CGRect(x: 0, y: 0, width: frame.width, height: frame.height)
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(bounds)
    context.draw(frame, in: bounds)
    guard let image = context.makeImage() else { exit(1) }
    return image
}

func jpeg(_ image: CGImage) -> Data {
    let output = NSMutableData()
    guard let target = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil)
          else { exit(1) }
    let settings = [kCGImageDestinationLossyCompressionQuality: 0.87]
    CGImageDestinationAddImage(target, image, settings as CFDictionary)
    guard CGImageDestinationFinalize(target) else { exit(1) }
    return output as Data
}

// Render a single bounded page without executing PDF actions or loading
// external resources. Only a separate user action invokes Vision.
func preview(_ data: Data, page: Int?, ocr: Bool) {
    let image: CGImage
    var text = ""
    var count = 1
    if let number = page {
        guard let doc = PDFDocument(data: data) else { exit(1) }
        guard !doc.isLocked, doc.allowsCopying else { exit(2) }
        count = doc.pageCount
        guard number > 0, number <= count, let sheet = doc.page(at: number - 1) else { exit(5) }
        let rect = sheet.bounds(for: .cropBox)
        let scale = 1600 / max(rect.width, rect.height)
        guard scale.isFinite, scale > 0, rect.width > 0, rect.height > 0 else { exit(1) }
        let width = Int((rect.width * scale).rounded())
        let height = Int((rect.height * scale).rounded())
        guard width > 0, height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
            let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { exit(1) }
        ctx.setFillColor(gray: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.scaleBy(x: scale, y: scale)
        sheet.draw(with: .cropBox, to: ctx)
        guard let rendered = ctx.makeImage() else { exit(1) }
        image = rendered
        if !ocr { text = sheet.string ?? "" }
    } else {
        image = decodeImage(data)
    }
    if ocr {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        // Avoid model cache writes and GPU driver access in the read-only sandbox.
        request.usesCPUOnly = true
        request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
        request.usesLanguageCorrection = true
        do {
            try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        } catch { exit(6) }
        text = request.results?.compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n") ?? ""
    }
    let limit = 32000
    var body: [String: Any] = [
        "pages": count, "text": String(decoding: text.utf16.prefix(limit), as: UTF16.self),
        "truncated": text.utf16.count > limit
    ]
    if !ocr { body["jpeg"] = jpeg(image).base64EncodedString() }
    guard let output = try? JSONSerialization.data(withJSONObject: body) else { exit(1) }
    FileHandle.standardOutput.write(output)
}

let data = FileHandle.standardInput.readDataToEndOfFile()
guard data.count <= 64 * 1024 * 1024, CommandLine.arguments.count == 2 else { exit(1) }
switch CommandLine.arguments[1] {
case "pdf": extractPDF(data)
case "image": FileHandle.standardOutput.write(jpeg(decodeImage(data)))
case "ocr": preview(data, page: nil, ocr: true)
case "preview": preview(data, page: nil, ocr: false)
default:
    let parts = CommandLine.arguments[1].split(separator: ":")
    guard parts.count == 2, let page = Int(parts[1]), ["ocr", "preview"].contains(parts[0]) else { exit(1) }
    preview(data, page: page, ocr: parts[0] == "ocr")
}

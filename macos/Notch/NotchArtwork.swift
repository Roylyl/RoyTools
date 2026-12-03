import AppKit
import ImageIO

struct NotchArtwork {
    let image: NSImage
    let accent: NSColor?

    init?(_ data: Data) {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 256,
                kCGImageSourceShouldCacheImmediately: true,
              ] as CFDictionary) else { return nil }
        image = NSImage(cgImage: thumbnail, size: .init(width: thumbnail.width, height: thumbnail.height))
        accent = Self.readableAccent(from: thumbnail)
    }

    private static func readableAccent(from image: CGImage) -> NSColor? {
        let edge = 12
        let count = edge * edge
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let sample = CGContext(data: nil, width: edge, height: edge, bitsPerComponent: 8,
                                     bytesPerRow: edge * 4, space: colorSpace,
                                     bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue),
              let bytes = sample.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        sample.interpolationQuality = .high
        sample.draw(image, in: CGRect(x: 0, y: 0, width: edge, height: edge))
        var red = 0, green = 0, blue = 0, alpha = 0
        for index in stride(from: 0, to: count * 4, by: 4) {
            red += Int(bytes[index])
            green += Int(bytes[index + 1])
            blue += Int(bytes[index + 2])
            alpha += Int(bytes[index + 3])
        }
        guard alpha > 0 else { return nil }
        let r = Double(red) / Double(alpha)
        let g = Double(green) / Double(alpha)
        let b = Double(blue) / Double(alpha)
        let brightness = 0.2126 * r + 0.7152 * g + 0.0722 * b
        // Lighten dark covers while retaining their hue against the black panel.
        let lift = brightness < 0.62 ? (0.62 - brightness) / (1 - brightness) : 0
        return NSColor(srgbRed: r + (1 - r) * lift, green: g + (1 - g) * lift,
                       blue: b + (1 - b) * lift, alpha: 1)
    }
}

// Test fixture generator (not shipped): a drawing of a sailboat on the sea at sunset, as a JPEG of 640 by 480.
//   mkphoto <out.jpg>
import CoreGraphics
import Foundation
import ImageIO

let w = 640, h = 480
guard CommandLine.arguments.count == 2,
      let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { fatalError("usage: mkphoto <out.jpg>") }
// Drawn from the top left, y downwards.
ctx.translateBy(x: 0, y: CGFloat(h))
ctx.scaleBy(x: 1, y: -1)
func rgb(_ r: Int, _ g: Int, _ b: Int) { ctx.setFillColor(red: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: 1) }
func shape(_ points: [(Int, Int)]) {
  ctx.addLines(between: points.map { CGPoint(x: $0.0, y: $0.1) })
  ctx.fillPath()
}
// An orange sky that pales towards the horizon, the sun on it, and the sea darkening towards the bottom.
for y in 0..<300 {
  rgb(250, 140 + y / 3, 60 + y / 3)
  ctx.fill(CGRect(x: 0, y: y, width: w, height: 1))
}
rgb(255, 220, 80)
ctx.fillEllipse(in: CGRect(x: 260, y: 200, width: 120, height: 120))
for y in 300..<h {
  rgb(20, 60 + (y - 300) / 4, 120 + (y - 300) / 3)
  ctx.fill(CGRect(x: 0, y: y, width: w, height: 1))
}
// The hull and two white sails.
rgb(60, 30, 20)
shape([(200, 360), (360, 360), (340, 390), (220, 390)])
rgb(245, 245, 240)
shape([(280, 355), (280, 200), (350, 355)])
rgb(230, 230, 225)
shape([(275, 355), (275, 230), (215, 355)])

guard let img = ctx.makeImage(), let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, "public.jpeg" as CFString, 1, nil) else { fatalError("cannot write JPEG") }
CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
guard CGImageDestinationFinalize(dest) else { fatalError("cannot write JPEG") }

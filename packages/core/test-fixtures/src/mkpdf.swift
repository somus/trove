// Test fixture generator (not shipped).
//   mkpdf text <in.txt> <out.pdf> [fontName] [fontSize]   -> paginated text PDF via CoreText
//   mkpdf raster <in.pdf> <out.pdf> [dpi]                  -> image-only PDF (simulated scan)
import CoreGraphics
import CoreText
import Foundation
import ImageIO

let args = CommandLine.arguments
func fail(_ m: String) -> Never { FileHandle.standardError.write((m + "\n").data(using: .utf8)!); exit(1) }
guard args.count >= 4 else { fail("usage: mkpdf text|raster in out [opts]") }
let page = CGRect(x: 0, y: 0, width: 595, height: 842)  // A4 points

if args[1] == "text" {
  let text = try String(contentsOfFile: args[2], encoding: .utf8)
  let font = CTFontCreateWithName((args.count > 4 ? args[4] : "Helvetica") as CFString, CGFloat(Double(args.count > 5 ? args[5] : "11") ?? 11), nil)
  let attr = NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
  let fs = CTFramesetterCreateWithAttributedString(attr)
  var box = page
  guard let ctx = CGContext(URL(fileURLWithPath: args[3]) as CFURL, mediaBox: &box, nil) else { fail("ctx") }
  var pos = 0
  var n = 0
  while pos < attr.length {
    ctx.beginPDFPage(nil)
    let path = CGPath(rect: page.insetBy(dx: 56, dy: 56), transform: nil)
    let frame = CTFramesetterCreateFrame(fs, CFRange(location: pos, length: 0), path, nil)
    CTFrameDraw(frame, ctx)
    let r = CTFrameGetVisibleStringRange(frame)
    ctx.endPDFPage()
    if r.length == 0 { break }
    pos += r.length; n += 1
  }
  ctx.closePDF()
  print("pages=\(n)")
} else if args[1] == "raster" {
  let dpi = Double(args.count > 4 ? args[4] : "200") ?? 200
  guard let doc = CGPDFDocument(URL(fileURLWithPath: args[2]) as CFURL) else { fail("open") }
  var box = page
  guard let out = CGContext(URL(fileURLWithPath: args[3]) as CFURL, mediaBox: &box, nil) else { fail("ctx") }
  let scale = dpi / 72
  for i in 1...doc.numberOfPages {
    let p = doc.page(at: i)!
    let mb = p.getBoxRect(.mediaBox)
    let w = Int(mb.width * scale), h = Int(mb.height * scale)
    let bm = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
    bm.setFillColor(gray: 1, alpha: 1); bm.fill(CGRect(x: 0, y: 0, width: w, height: h))
    bm.scaleBy(x: scale, y: scale)
    // slight rotation to mimic a scanner
    bm.rotate(by: 0.004)
    bm.drawPDFPage(p)
    let img = bm.makeImage()!
    var mbox = mb
    out.beginPage(mediaBox: &mbox)
    out.draw(img, in: mb)
    out.endPage()
  }
  out.closePDF()
  print("pages=\(doc.numberOfPages)")
} else { fail("unknown mode") }

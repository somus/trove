// ocr-helper: OCR a PDF's pages with Apple Vision.
//   ocr-helper <file.pdf> [--pages 1-3,7] [--lang en-US,hi-IN] [--dpi 300] [--fast] [--step]
//   ocr-helper --languages
//   ocr-helper --image <file> [--size 1024] [--no-text] [--lang en-US,hi-IN]
//   ocr-helper --warm
// stdout: {"pages":[{"page":1,"text":"...","confidence":0.97,"ms":812}]}   (pages are 1-based)
// --step: read one line from stdin before each page and print each page as its own JSON line
// ({"page":1,...}); EOF on stdin ends the run. The caller paces the work, so it can pause between pages.
// --image: a picture in any format the system reads, turned upright and made a JPEG of at most --size pixels a
// side, with the lines of text in it: {"jpeg":"<base64>","lines":[{"text":"...","confidence":1}],"width":4032,"height":3024}
// and "taken":"2024:06:14 10:22:01" when the picture says when it was taken
// --warm: reads text it draws itself, which has the system make its models for reading text ready: {"lines":3}.
// Exits 3 when the system could not read it, which is what the caller removes the kept models for.
// --audio <file> [--from <seconds>]: the sound of a recording or a film, from that second on, written to stdout as it
// is decoded: one channel of 16-bit little-endian samples, 16,000 a second, with no header. Before it, stderr says
// how long the file is where that is known ("duration 1849.9", in seconds); so does --frames.
// --frames <file> [--from <seconds>] [--every 5] [--size 640]: a frame of a film every so many seconds, from that
// second on, upright and at most --size pixels a side, written to stdout one after another as BMP files (a BMP
// says its own length in its header). Each is a key frame from just before its time where there is one, which is quick to get.
// --page-image <file.pdf> [--page 1] [--size 256]: that page as it looks, a JPEG of at most --size pixels a side,
// written to stdout.
// --preview <file> [--at <seconds>] [--page <n>]: shows the file in Quick Look, at that moment of a recording or a film or
// on that page of a PDF, and ends when the preview is closed.
import AVFoundation
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import Quartz
import Vision

func fail(_ m: String, code: Int32 = 2) -> Never {
  FileHandle.standardError.write((m + "\n").data(using: .utf8)!)
  exit(code)
}

var args = Array(CommandLine.arguments.dropFirst())
func option(_ name: String) -> String? {
  guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
  let v = args[i + 1]
  args.removeSubrange(i...(i + 1))
  return v
}
func flag(_ name: String) -> Bool {
  guard let i = args.firstIndex(of: name) else { return false }
  args.remove(at: i)
  return true
}

/// Quick Look's panel with one file in it. The panel belongs to whoever answers for it in the responder chain; with
/// no window of its own this process hands it the file directly.
final class Preview: NSObject, QLPreviewPanelDataSource {
  let url: URL
  init(_ url: URL) { self.url = url }
  func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int { 1 }
  func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> QLPreviewItem! { url as NSURL }
}

if let previewPath = option("--preview") {
  let at = Double(option("--at") ?? "")
  let page = Int(option("--page") ?? "")
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let preview = Preview(URL(fileURLWithPath: previewPath))
  guard let panel = QLPreviewPanel.shared() else { fail("no Quick Look panel") }
  panel.dataSource = preview
  panel.makeKeyAndOrderFront(nil)
  app.activate(ignoringOtherApps: true)
  // What its own previews report as their place: the page shown, or the position in a film. The panel takes it only
  // once the preview is up, and says nothing about whether it did: it is given twice, the second time for a file
  // that loads slowly. The time is absolute, so giving it again changes nothing.
  let state: [String: Any]? = at.map { ["CurrentTime": $0] } ?? page.map { ["CurrentPage": $0 - 1] }
  if let state {
    for delay in [0.6, 1.2] {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { if panel.isVisible { panel.displayState = state } }
    }
  }
  // The panel is put away, not closed, and says nothing when it is: it is looked at instead.
  Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { _ in if !panel.isVisible { exit(0) } }
  app.run()
  exit(0)
}

if let pdfPath = option("--page-image") {
  let n = Int(option("--page") ?? "1") ?? 1
  let side = Double(option("--size") ?? "256") ?? 256
  guard let doc = PDFDocument(url: URL(fileURLWithPath: pdfPath)), !doc.isLocked, let page = doc.page(at: max(1, n) - 1) else { fail("the page could not be read") }
  // The page as a reader shows it: what is inside its crop box, turned the way the page says.
  let box = page.bounds(for: .cropBox)
  let turned = page.rotation % 180 != 0
  let across = turned ? box.height : box.width, down = turned ? box.width : box.height
  guard across > 0, down > 0 else { fail("the page could not be read") }
  let scale = side / max(across, down)
  let w = max(1, Int(across * scale)), h = max(1, Int(down * scale))
  guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { fail("the page could not be drawn") }
  ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.interpolationQuality = .high
  ctx.scaleBy(x: scale, y: scale)
  page.draw(with: .cropBox, to: ctx)
  let jpeg = NSMutableData()
  guard let img = ctx.makeImage(), let dest = CGImageDestinationCreateWithData(jpeg, "public.jpeg" as CFString, 1, nil) else { fail("the page could not be drawn") }
  CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
  guard CGImageDestinationFinalize(dest) else { fail("the page could not be drawn") }
  FileHandle.standardOutput.write(jpeg as Data)
  exit(0)
}

let fast = flag("--fast")
let step = flag("--step")
if flag("--languages") {
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = fast ? .fast : .accurate
  let langs = (try? req.supportedRecognitionLanguages()) ?? []
  print(String(data: try! JSONSerialization.data(withJSONObject: ["languages": langs]), encoding: .utf8)!)
  exit(0)
}
func sayDuration(_ asset: AVAsset) {
  let seconds = CMTimeGetSeconds(asset.duration)
  if seconds.isFinite && seconds > 0 { FileHandle.standardError.write("duration \(seconds)\n".data(using: .utf8)!) }
}
if let audioPath = option("--audio") {
  let from = Double(option("--from") ?? "0") ?? 0
  let asset = AVURLAsset(url: URL(fileURLWithPath: audioPath))
  guard let track = asset.tracks(withMediaType: .audio).first, let reader = try? AVAssetReader(asset: asset) else { fail("the file has no sound in it") }
  sayDuration(asset)
  let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
    AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
    AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
  ])
  reader.add(output)
  reader.timeRange = CMTimeRange(start: CMTime(seconds: from, preferredTimescale: 16000), duration: .positiveInfinity)
  guard reader.startReading() else { fail(reader.error.map { "the sound could not be read: \($0.localizedDescription)" } ?? "the sound could not be read") }
  while let sample = output.copyNextSampleBuffer() {
    guard let block = CMSampleBufferGetDataBuffer(sample) else { continue }
    var data = Data(count: CMBlockBufferGetDataLength(block))
    let n = data.count
    data.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: n, destination: $0.baseAddress!) }
    FileHandle.standardOutput.write(data)
  }
  if reader.status == .failed { fail(reader.error.map { "the sound could not be read: \($0.localizedDescription)" } ?? "the sound could not be read") }
  exit(0)
}
if let filmPath = option("--frames") {
  let from = Double(option("--from") ?? "0") ?? 0
  let every = Double(option("--every") ?? "5") ?? 5
  let side = Int(option("--size") ?? "640") ?? 640
  let asset = AVURLAsset(url: URL(fileURLWithPath: filmPath))
  guard asset.tracks(withMediaType: .video).first != nil else { fail("the file has no pictures in it") }
  sayDuration(asset)
  let frames = AVAssetImageGenerator(asset: asset)
  frames.appliesPreferredTrackTransform = true
  frames.maximumSize = CGSize(width: side, height: side)
  // A key frame within the seconds before the time asked for, or else that very frame: never one from further away.
  frames.requestedTimeToleranceBefore = CMTime(seconds: every, preferredTimescale: 600)
  frames.requestedTimeToleranceAfter = .zero
  let length = CMTimeGetSeconds(asset.duration)
  var t = from
  var wrote = false
  while t < length || (!wrote && t == from) {
    autoreleasepool {
      guard let img = try? frames.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: nil) else { return }
      // Drawn without transparency, so the BMP has plain pixels of three colours.
      let ctx = CGContext(data: nil, width: img.width, height: img.height, bitsPerComponent: 8, bytesPerRow: 0,
                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
      ctx?.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
      let bmp = NSMutableData()
      guard let dest = CGImageDestinationCreateWithData(bmp, "com.microsoft.bmp" as CFString, 1, nil) else { return }
      CGImageDestinationAddImage(dest, ctx?.makeImage() ?? img, nil)
      guard CGImageDestinationFinalize(dest) else { return }
      FileHandle.standardOutput.write(bmp as Data)
      wrote = true
    }
    t += every
  }
  if !wrote { fail("the pictures could not be read") }
  exit(0)
}
let pagesArg = option("--pages")
let langs = option("--lang")?.split(separator: ",").map(String.init)
let dpi = Double(option("--dpi") ?? "300") ?? 300
let imagePath = option("--image")
let imageSize = Int(option("--size") ?? "1024") ?? 1024
let noText = flag("--no-text")
let warm = flag("--warm")
if imagePath == nil && !warm && args.isEmpty { fail("usage: ocr-helper <file.pdf> [--pages a-b] [--lang en-US,hi-IN] [--dpi 300] [--fast]") }
// A picture is read as a document of no pages.
guard let doc = imagePath != nil || warm ? PDFDocument() : PDFDocument(url: URL(fileURLWithPath: args[0])) else { fail("cannot open PDF: \(args[0])") }

// --pages takes comma-separated pages and ranges, clamped to the document.
var pageNumbers: [Int] = doc.pageCount > 0 ? Array(1...doc.pageCount) : []
if let p = pagesArg {
  pageNumbers = []
  for part in p.split(separator: ",") {
    let ends = part.split(separator: "-").compactMap { Int($0) }
    guard let a = ends.first else { fail("bad --pages") }
    let b = ends.count > 1 ? ends[1] : a
    if max(1, a) <= min(doc.pageCount, b) { pageNumbers += Array(max(1, a)...min(doc.pageCount, b)) }
  }
}

func emitLine(_ obj: [String: Any]) {
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes]))
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func render(_ page: PDFPage) -> CGImage? {
  let box = page.bounds(for: .mediaBox)
  let scale = dpi / 72
  let w = Int(box.width * scale), h = Int(box.height * scale)
  guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
  ctx.setFillColor(gray: 1, alpha: 1)
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.scaleBy(x: scale, y: scale)
  ctx.translateBy(x: -box.minX, y: -box.minY)
  page.draw(with: .mediaBox, to: ctx)
  return ctx.makeImage()
}

/// The order to read lines in, as indexes into `boxes` (Vision's normalised boxes, origin bottom left).
/// Top to bottom alone weaves side-by-side columns together line by line, so the page is first cut at its gutters:
/// vertical strips almost no line crosses, with a column of prose on each side. A line that does cross one (a
/// heading, a paragraph across the page) closes the columns above it. Table columns are not prose: their cells
/// are short, and a table is read row by row.
func readingOrder(_ boxes: [CGRect]) -> [Int] {
  let n = boxes.count
  let topDown = (0..<n).sorted { a, b in
    abs(boxes[a].midY - boxes[b].midY) > 0.005 ? boxes[a].midY > boxes[b].midY : boxes[a].minX < boxes[b].minX
  }
  guard n >= 8 else { return topDown }
  let bins = 200
  var cover = [Int](repeating: 0, count: bins)
  for b in boxes {
    let lo = max(0, Int(b.minX * Double(bins))), hi = min(bins - 1, Int(b.maxX * Double(bins)))
    if lo <= hi { for i in lo...hi { cover[i] += 1 } }
  }
  /// Prose: at least four lines, and the typical one a fifth of the page wide.
  func prose(_ lines: [CGRect]) -> Bool {
    guard lines.count >= 4 else { return false }
    return lines.map { $0.width }.sorted()[lines.count / 2] >= 0.2
  }
  let few = max(1, n / 10)
  var gutters: [Double] = []
  var start: Int? = nil
  for i in 0...bins {
    if i < bins && cover[i] <= few {
      if start == nil { start = i }
    } else if let s = start {
      start = nil
      let mid = Double(s + i) / 2 / Double(bins)
      guard Double(i - s) / Double(bins) >= 0.015, mid > 0.15, mid < 0.85 else { continue }
      let last = gutters.last ?? 0
      let left = boxes.filter { $0.maxX <= mid && $0.minX >= last }
      let right = boxes.filter { $0.minX >= mid }
      if prose(left) && prose(right) { gutters.append(mid) }
    }
  }
  guard !gutters.isEmpty else { return topDown }
  var order: [Int] = []
  var columns = [[Int]](repeating: [], count: gutters.count + 1)
  func flush() {
    for c in columns.indices {
      order += columns[c]
      columns[c] = []
    }
  }
  for i in topDown {
    let b = boxes[i]
    if gutters.contains(where: { b.minX < $0 - 0.01 && b.maxX > $0 + 0.01 }) {
      flush()
      order.append(i)
    } else {
      columns[gutters.filter { $0 <= b.midX }.count].append(i)
    }
  }
  flush()
  return order
}

/// The text in an image, in reading order, with the mean confidence of its lines, and each line with its own.
func recognise(_ img: CGImage) throws -> (text: String, confidence: Double, lines: [[String: Any]]) {
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = fast ? .fast : .accurate
  req.usesLanguageCorrection = true
  if let langs { req.recognitionLanguages = langs } else { req.automaticallyDetectsLanguage = true }
  try VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
  let found = req.results ?? []
  let obs = readingOrder(found.map { $0.boundingBox }).map { found[$0] }
  var lines: [String] = []
  var confidences: [Float] = []
  for o in obs {
    guard let c = o.topCandidates(1).first else { continue }
    lines.append(c.string)
    confidences.append(c.confidence)
  }
  return (lines.joined(separator: "\n"), lines.isEmpty ? 0 : Double(confidences.reduce(0, +)) / Double(lines.count),
          zip(lines, confidences).map { ["text": $0, "confidence": Double($1)] })
}

func ocrPage(_ n: Int) -> [String: Any] {
  let t0 = Date()
  guard let page = doc.page(at: n - 1), let img = render(page) else { return ["page": n, "text": "", "error": "render failed"] }
  do {
    let r = try recognise(img)
    return ["page": n, "text": r.text, "confidence": r.confidence, "ms": Int(Date().timeIntervalSince(t0) * 1000)]
  } catch {
    return ["page": n, "text": "", "error": "\(error)"]
  }
}

/// A copy of the picture's first frame, upright, at most `side` pixels on its longer side.
func upright(_ src: CGImageSource, _ side: Int) -> CGImage? {
  CGImageSourceCreateThumbnailAtIndex(src, 0, [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: side,
  ] as CFDictionary)
}

/// The picture drawn on white. JPEG has no transparency, so a see-through PNG would come out black, and text
/// recognition reads nothing from dark letters on a transparent background.
func onWhite(_ img: CGImage) -> CGImage {
  let ctx = CGContext(data: nil, width: img.width, height: img.height, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  ctx?.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
  ctx?.fill(CGRect(x: 0, y: 0, width: img.width, height: img.height))
  ctx?.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
  return ctx?.makeImage() ?? img
}

// The system makes a model ready when the first text that needs it comes, a minute or so for each, and a helper
// stopped meanwhile loses that work. This reads text drawn here in each kind of writing that has models of its own,
// so that it is all done before the first file is read.
if warm {
  // English makes three of the five models ready, which also read Cyrillic, Chinese, Japanese, Korean and Thai;
  // Devanagari and Arabic each have one of their own. Each is read as a picture of its own: drawn together, the
  // Devanagari was read as something else and its model left unmade.
  let lines = ["The quick brown fox jumps over 13 lazy dogs.", "तेज़ भूरी लोमड़ी आलसी कुत्ते के ऊपर से कूदती है।", "الثعلب البني السريع يقفز فوق الكلب الكسول."]
  var read = 0
  for line in lines {
    guard let ctx = CGContext(data: nil, width: 1600, height: 200, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { fail("no picture to draw on") }
    ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: 1600, height: 200))
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
    NSAttributedString(string: line, attributes: [.font: NSFont.systemFont(ofSize: 56), .foregroundColor: NSColor.black]).draw(at: NSPoint(x: 40, y: 60))
    NSGraphicsContext.current = nil
    guard let img = ctx.makeImage() else { fail("no picture to draw on") }
    do { read += try recognise(img).lines.count } catch { fail("no text could be read: \(error)", code: 3) }
  }
  emitLine(["lines": read])
  exit(0)
}

if let imagePath {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: imagePath) as CFURL, nil), CGImageSourceGetCount(src) > 0,
        let small = upright(src, imageSize) else { fail("the picture could not be decoded") }
  let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
  let jpeg = NSMutableData()
  guard let dest = CGImageDestinationCreateWithData(jpeg, "public.jpeg" as CFString, 1, nil) else { fail("cannot write JPEG") }
  CGImageDestinationAddImage(dest, onWhite(small), [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
  guard CGImageDestinationFinalize(dest) else { fail("cannot write JPEG") }
  var out: [String: Any] = [
    "jpeg": (jpeg as Data).base64EncodedString(), "lines": [],
    "width": props?[kCGImagePropertyPixelWidth] as? Int ?? small.width, "height": props?[kCGImagePropertyPixelHeight] as? Int ?? small.height,
  ]
  if let exif = props?[kCGImagePropertyExifDictionary] as? [CFString: Any], let taken = exif[kCGImagePropertyExifDateTimeOriginal] as? String { out["taken"] = taken }
  // Text is read from a larger copy than the model is given: small print is lost at 1024 pixels.
  if !noText, let large = upright(src, 3000), let r = try? recognise(onWhite(large)) {
    out["lines"] = r.lines
  }
  emitLine(out)
  exit(0)
}

var out: [[String: Any]] = []
for n in pageNumbers {
  if step {
    guard readLine() != nil else { exit(0) }
    emitLine(autoreleasepool { ocrPage(n) })
  } else {
    out.append(autoreleasepool { ocrPage(n) })
  }
}
if !step { emitLine(["pages": out]) }

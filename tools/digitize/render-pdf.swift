import Foundation
import PDFKit
import AppKit

// usage: render.swift <pdf> <pageIndex0> <outPng> <targetWidthPx> [x0 y0 x1 y1 normalized, top-left origin]
let a = CommandLine.arguments
guard a.count >= 5, let doc = PDFDocument(url: URL(fileURLWithPath: a[1])),
      let page = doc.page(at: Int(a[2])!) else { print("bad args"); exit(1) }
let out = a[3]
let targetW = CGFloat(Double(a[4])!)
let box = page.bounds(for: .mediaBox)
var nx0: CGFloat = 0, ny0: CGFloat = 0, nx1: CGFloat = 1, ny1: CGFloat = 1
if a.count >= 9 {
  nx0 = CGFloat(Double(a[5])!); ny0 = CGFloat(Double(a[6])!)
  nx1 = CGFloat(Double(a[7])!); ny1 = CGFloat(Double(a[8])!)
}
// crop rect in PDF coords (bottom-left origin)
let cw = (nx1 - nx0) * box.width
let ch = (ny1 - ny0) * box.height
let cx = box.minX + nx0 * box.width
let cy = box.minY + (1 - ny1) * box.height
let scale = targetW / cw
let W = Int(cw * scale), H = Int(ch * scale)
let cs = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0,
                          space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { exit(2) }
ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
ctx.scaleBy(x: scale, y: scale)
ctx.translateBy(x: -cx, y: -cy)
page.draw(with: .mediaBox, to: ctx)
guard let img = ctx.makeImage() else { exit(3) }
let rep = NSBitmapImageRep(cgImage: img)
let data = rep.representation(using: .png, properties: [:])!
try! data.write(to: URL(fileURLWithPath: out))
print("wrote \(out) \(W)x\(H) page=\(box.width)x\(box.height) pages=\(doc.pageCount)")

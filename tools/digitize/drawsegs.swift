import Foundation
import AppKit

// usage: drawsegs.swift <segs.json> <out.png> <widthPx> <x0> <y0> <x1> <y1> [mode] [gridFt] [ptPerFt] [originX] [originY]
// coords are PDF user space (origin bottom-left). mode: "split" colours #000 black / #333 red; "black" only #000; "gray" only #333
let a = CommandLine.arguments
let data = try! Data(contentsOf: URL(fileURLWithPath: a[1]))
let json = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
let segs = json["segs"] as! [[Any]]
let out = a[2]
let W = CGFloat(Double(a[3])!)
let x0 = CGFloat(Double(a[4])!), y0 = CGFloat(Double(a[5])!), x1 = CGFloat(Double(a[6])!), y1 = CGFloat(Double(a[7])!)
let mode = a.count > 8 ? a[8] : "split"
let gridFt = a.count > 9 ? Double(a[9])! : 0
let ptPerFt = a.count > 10 ? Double(a[10])! : 1
let ox = a.count > 11 ? Double(a[11])! : 0
let oy = a.count > 12 ? Double(a[12])! : 0
let s = W / (x1 - x0)
let H = Int((y1 - y0) * s)
let cs = CGColorSpaceCreateDeviceRGB()
let ctx = CGContext(data: nil, width: Int(W), height: H, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
if mode != "underlay" {
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: Int(W), height: H))
}
func P(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: (CGFloat(x) - x0) * s, y: (CGFloat(y) - y0) * s) }
// grid
if gridFt > 0 {
  let step = gridFt * ptPerFt
  ctx.setLineWidth(1)
  var gx = ox
  while gx > Double(x0) { gx -= step }
  while gx < Double(x1) {
    let ft = Int(((gx - ox) / ptPerFt).rounded())
    ctx.setStrokeColor(CGColor(red: 0.2, green: 0.6, blue: 1, alpha: ft % 50 == 0 ? 0.9 : 0.35))
    ctx.move(to: P(gx, Double(y0))); ctx.addLine(to: P(gx, Double(y1))); ctx.strokePath()
    let str = NSAttributedString(string: "\(ft)", attributes: [.font: NSFont.systemFont(ofSize: 18), .foregroundColor: NSColor.systemBlue])
    let line = CTLineCreateWithAttributedString(str)
    ctx.textPosition = CGPoint(x: P(gx, 0).x + 2, y: 4)
    CTLineDraw(line, ctx)
    gx += step
  }
  var gy = oy
  while gy > Double(y0) { gy -= step }
  while gy < Double(y1) {
    let ft = Int(((gy - oy) / ptPerFt).rounded())
    ctx.setStrokeColor(CGColor(red: 0.2, green: 0.6, blue: 1, alpha: ft % 50 == 0 ? 0.9 : 0.35))
    ctx.move(to: P(Double(x0), gy)); ctx.addLine(to: P(Double(x1), gy)); ctx.strokePath()
    let str = NSAttributedString(string: "\(ft)", attributes: [.font: NSFont.systemFont(ofSize: 18), .foregroundColor: NSColor.systemBlue])
    let line = CTLineCreateWithAttributedString(str)
    ctx.textPosition = CGPoint(x: 4, y: P(0, gy).y + 2)
    CTLineDraw(line, ctx)
    gy += step
  }
}
ctx.setLineWidth(mode == "underlay" ? 2.2 : 1.6)
for sg in segs {
  let col = sg[5] as! String
  if mode == "black" && col != "#000000" { continue }
  if mode == "gray" && col != "#333333" { continue }
  if mode == "underlay" && col != "#333333" { continue }
  let ax = (sg[0] as! NSNumber).doubleValue, ay = (sg[1] as! NSNumber).doubleValue
  let bx = (sg[2] as! NSNumber).doubleValue, by = (sg[3] as! NSNumber).doubleValue
  if max(ax, bx) < Double(x0) || min(ax, bx) > Double(x1) || max(ay, by) < Double(y0) || min(ay, by) > Double(y1) { continue }
  if mode == "underlay" { ctx.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)) }
  else if col == "#333333" { ctx.setStrokeColor(CGColor(red: 0.85, green: 0.1, blue: 0.1, alpha: 1)) }
  else if col == "#000000" { ctx.setStrokeColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1)) }
  else { ctx.setStrokeColor(CGColor(red: 0.6, green: 0.6, blue: 0.6, alpha: 1)) }
  ctx.move(to: P(ax, ay)); ctx.addLine(to: P(bx, by)); ctx.strokePath()
}
let img = ctx.makeImage()!
let rep = NSBitmapImageRep(cgImage: img)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out) \(Int(W))x\(H)")

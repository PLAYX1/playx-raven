import Foundation
import CoreGraphics
let pid = Int(CommandLine.arguments[1])!
let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as! [[String: Any]]
var best: (Int, Double)? = nil
for w in list where (w[kCGWindowOwnerPID as String] as? Int) == pid && ((w[kCGWindowLayer as String] as? Int) ?? 1) == 0 {
  let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
  let area = (b["Width"] ?? 0) * (b["Height"] ?? 0)
  if let n = w[kCGWindowNumber as String] as? Int, area > (best?.1 ?? 0) { best = (n, area) }
}
if let b = best { print(b.0) }

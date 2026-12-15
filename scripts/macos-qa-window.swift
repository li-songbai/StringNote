import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count == 2,
      let pid = Int32(CommandLine.arguments[1]) else { exit(2) }
if let app = NSRunningApplication(processIdentifier: pid) {
    _ = app.activate(options: [])
}
for _ in 0..<25 {
    let entries = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                              kCGNullWindowID) as? [[String: Any]]) ?? []
    var best: (id: UInt32, area: Double)?
    for entry in entries {
        guard (entry[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
              (entry[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              let bounds = entry[kCGWindowBounds as String] as? [String: Any],
              let width = (bounds["Width"] as? NSNumber)?.doubleValue,
              let height = (bounds["Height"] as? NSNumber)?.doubleValue,
              width >= 480, height >= 320,
              let id = (entry[kCGWindowNumber as String] as? NSNumber)?.uint32Value
        else { continue }
        let area = width * height
        if best == nil || area > best!.area { best = (id, area) }
    }
    if let best = best {
        print(best.id)
        exit(0)
    }
    Thread.sleep(forTimeInterval: 1)
}
FileHandle.standardError.write(Data("No visible StringNote window found for the launched process.\n".utf8))
exit(1)

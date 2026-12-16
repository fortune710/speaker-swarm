import Foundation

/// Bonjour browse and advertise for `_swarmspeaker._tcp` (same service as the desktop relay).
/// Needs `NSBonjourServices` and `NSLocalNetworkUsageDescription` (set in app.json).
final class NativeLan: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
  private static let type = "_swarmspeaker._tcp."
  private let browser = NetServiceBrowser()
  private var resolving: [String: NetService] = [:]
  private var advertised: NetService?
  var onFound: (([String: Any]) -> Void)?
  var onLost: ((String) -> Void)?

  func browseStart() {
    browser.delegate = self
    browser.searchForServices(ofType: NativeLan.type, inDomain: "local.")
  }

  func browseStop() {
    browser.stop()
    resolving.values.forEach { $0.stop() }
    resolving.removeAll()
  }

  func advertiseStart(code: String, port: Int, txt: [String: String]) {
    advertiseStop()
    let s = NetService(domain: "local.", type: NativeLan.type, name: code, port: Int32(port))
    s.setTXTRecord(NetService.data(fromTXTRecord: txt.mapValues { Data($0.utf8) }))
    s.delegate = self
    s.publish()
    advertised = s
  }

  func advertiseStop() {
    advertised?.stop()
    advertised = nil
  }

  func netServiceBrowser(_ b: NetServiceBrowser, didFind s: NetService, moreComing: Bool) {
    s.delegate = self
    resolving[s.name] = s
    s.resolve(withTimeout: 5)
  }

  func netServiceBrowser(_ b: NetServiceBrowser, didRemove s: NetService, moreComing: Bool) {
    resolving.removeValue(forKey: s.name)
    onLost?("\(s.name).\(NativeLan.type)local.")
  }

  func netServiceDidResolveAddress(_ s: NetService) {
    guard s.port > 0 else { return }
    var host = s.hostName ?? ""
    for data in s.addresses ?? [] {
      data.withUnsafeBytes { raw in
        let sa = raw.bindMemory(to: sockaddr.self).baseAddress!
        var buf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(sa, socklen_t(data.count), &buf, socklen_t(buf.count), nil, 0, NI_NUMERICHOST) == 0 {
          let ip = String(cString: buf)
          if !ip.contains(":") || host.isEmpty { host = ip }
        }
      }
    }
    var txt: [String: String] = [:]
    if let d = s.txtRecordData() {
      for (k, v) in NetService.dictionary(fromTXTRecord: d) { txt[k] = String(data: v, encoding: .utf8) ?? "" }
    }
    onFound?(["fullname": "\(s.name).\(NativeLan.type)local.", "host": host, "port": s.port, "txt": txt])
  }
}

import CoreBluetooth
import Foundation

/// The phone side of the Bluetooth LE data link (ADR 0005). Finds the Bluetooth-mode room whose
/// advert is `…8000-0001` + the code hash, connects, reads the PSM characteristic and opens an L2CAP
/// channel (or, when the PSM is 0 or L2CAP fails, uses the GATT write/notify characteristics).
/// Bytes in and out are the framed stream; framing itself lives in TypeScript (`ble/frame.ts`).
/// Only partly verified: type-checked, not yet run end to end on a device.
final class NativeBleLink: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate, StreamDelegate {
  static let advertPrefix = "5357524D-5350-4B52-8000-0001"
  static let service = CBUUID(string: "5357524D-5350-4B52-8000-00000000FFFF")
  static let psmChar = CBUUID(string: "5357524D-5350-4B52-8000-00000000FFF0")
  static let rxChar = CBUUID(string: "5357524D-5350-4B52-8000-00000000FFF1")  // central writes
  static let txChar = CBUUID(string: "5357524D-5350-4B52-8000-00000000FFF2")  // host notifies

  var onOpen: (() -> Void)?
  var onData: ((Data) -> Void)?
  var onClose: ((String?) -> Void)?

  private lazy var central = CBCentralManager(delegate: self, queue: nil)
  private var wantedUuid: CBUUID?
  private var peripheral: CBPeripheral?
  private var rx: CBCharacteristic?
  private var tx: CBCharacteristic?
  private var channel: CBL2CAPChannel?
  private var pending = Data()  // bytes waiting for space on the L2CAP output stream
  private var gattQueue: [Data] = []  // GATT chunks waiting for iOS to accept a write without response
  private var opened = false
  private var closed = true
  private var timeout: DispatchWorkItem?

  /// FNV-1a over `swarm.ble.v1:` + the upper-cased code (same as `hashRoomCode` in TypeScript).
  static func hash(_ code: String) -> UInt32 {
    var h: UInt32 = 0x811c9dc5
    for b in ("swarm.ble.v1:" + code.uppercased()).utf8 {
      h ^= UInt32(b)
      h = h &* 0x01000193
    }
    return h
  }

  func open(code: String) {
    close(reason: nil, notify: false)
    closed = false
    opened = false
    let hex = String(format: "%08x", NativeBleLink.hash(code))
    wantedUuid = CBUUID(string: NativeBleLink.advertPrefix + hex)
    let work = DispatchWorkItem { [weak self] in self?.fail("room not found nearby") }
    timeout = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: work)
    if central.state == .poweredOn { beginScan() }
  }

  func write(_ data: Data) {
    guard opened, !closed else { return }
    if let ch = channel {
      pending.append(data)
      pump(ch.outputStream)
    } else if let p = peripheral, rx != nil {
      let mtu = max(20, p.maximumWriteValueLength(for: .withoutResponse))
      var i = 0
      while i < data.count {
        let end = min(i + mtu, data.count)
        gattQueue.append(data.subdata(in: i..<end))
        i = end
      }
      drainGatt()
    }
  }

  /// iOS silently drops a write without response when its queue is full, which would corrupt the
  /// frame stream. Only write while `canSendWriteWithoutResponse`, and resume on the ready callback.
  private func drainGatt() {
    guard let p = peripheral, let rx = rx else { return }
    while !gattQueue.isEmpty && p.canSendWriteWithoutResponse {
      p.writeValue(gattQueue.removeFirst(), for: rx, type: .withoutResponse)
    }
  }

  func peripheralIsReady(toSendWriteWithoutResponse p: CBPeripheral) {
    drainGatt()
  }

  func close() { close(reason: nil, notify: true) }

  private func close(reason: String?, notify: Bool) {
    timeout?.cancel()
    timeout = nil
    let wasOpen = !closed
    closed = true
    opened = false
    central.stopScan()
    channel?.inputStream.close()
    channel?.outputStream.close()
    channel = nil
    pending = Data()
    gattQueue = []
    if let p = peripheral { central.cancelPeripheralConnection(p) }
    peripheral = nil
    rx = nil
    tx = nil
    if wasOpen && notify { onClose?(reason) }
  }

  private func fail(_ reason: String) { close(reason: reason, notify: true) }

  private func beginScan() {
    central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
  }

  // MARK: CBCentralManagerDelegate

  func centralManagerDidUpdateState(_ c: CBCentralManager) {
    if c.state == .poweredOn && !closed && peripheral == nil { beginScan() }
    if c.state == .poweredOff && !closed { fail("bluetooth off") }
  }

  func centralManager(
    _ c: CBCentralManager, didDiscover p: CBPeripheral,
    advertisementData: [String: Any], rssi RSSI: NSNumber
  ) {
    guard let want = wantedUuid, peripheral == nil else { return }
    let uuids = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID]) ?? []
    guard uuids.contains(want) else { return }
    c.stopScan()
    peripheral = p
    p.delegate = self
    c.connect(p, options: nil)
  }

  func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
    p.discoverServices([NativeBleLink.service])
  }

  func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
    fail(error?.localizedDescription ?? "connect failed")
  }

  func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
    if !closed { fail(error?.localizedDescription ?? "disconnected") }
  }

  // MARK: CBPeripheralDelegate

  func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
    guard let s = p.services?.first(where: { $0.uuid == NativeBleLink.service }) else { return fail("no Swarm service") }
    p.discoverCharacteristics([NativeBleLink.psmChar, NativeBleLink.rxChar, NativeBleLink.txChar], for: s)
  }

  func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
    for c in s.characteristics ?? [] {
      if c.uuid == NativeBleLink.rxChar { rx = c }
      if c.uuid == NativeBleLink.txChar { tx = c }
    }
    guard let psm = s.characteristics?.first(where: { $0.uuid == NativeBleLink.psmChar }) else {
      return openGatt(p)
    }
    p.readValue(for: psm)
  }

  func peripheral(_ p: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
    if c.uuid == NativeBleLink.psmChar {
      let v = [UInt8](c.value ?? Data())
      let psm = v.count >= 2 ? (UInt16(v[0]) << 8 | UInt16(v[1])) : 0
      if psm == 0 { openGatt(p) } else { p.openL2CAPChannel(CBL2CAPPSM(psm)) }
      return
    }
    if c.uuid == NativeBleLink.txChar, let d = c.value, opened { onData?(d) }
  }

  func peripheral(_ p: CBPeripheral, didOpen ch: CBL2CAPChannel?, error: Error?) {
    guard let ch = ch, error == nil else { return openGatt(p) }  // fall back to GATT
    channel = ch
    for s in [ch.inputStream, ch.outputStream] as [Stream] {
      s.delegate = self
      s.schedule(in: .main, forMode: .default)
      s.open()
    }
    markOpen()
  }

  func peripheral(_ p: CBPeripheral, didUpdateNotificationStateFor c: CBCharacteristic, error: Error?) {
    if c.uuid == NativeBleLink.txChar && error == nil && c.isNotifying { markOpen() }
    if error != nil { fail(error!.localizedDescription) }
  }

  private func openGatt(_ p: CBPeripheral) {
    guard let tx = tx, rx != nil else { return fail("host has no GATT data path") }
    p.setNotifyValue(true, for: tx)
  }

  private func markOpen() {
    guard !opened, !closed else { return }
    timeout?.cancel()
    timeout = nil
    opened = true
    onOpen?()
  }

  // MARK: L2CAP streams

  func stream(_ s: Stream, handle e: Stream.Event) {
    guard let ch = channel else { return }
    switch e {
    case .hasBytesAvailable:
      guard s === ch.inputStream else { return }
      var buf = [UInt8](repeating: 0, count: 2048)
      let n = ch.inputStream.read(&buf, maxLength: buf.count)
      if n > 0 { onData?(Data(buf[0..<n])) }
    case .hasSpaceAvailable:
      pump(ch.outputStream)
    case .endEncountered, .errorOccurred:
      fail("link closed")
    default:
      break
    }
  }

  private func pump(_ out: OutputStream) {
    while !pending.isEmpty && out.hasSpaceAvailable {
      let n = pending.withUnsafeBytes { out.write($0.bindMemory(to: UInt8.self).baseAddress!, maxLength: pending.count) }
      if n <= 0 { break }
      pending.removeFirst(n)
    }
  }
}

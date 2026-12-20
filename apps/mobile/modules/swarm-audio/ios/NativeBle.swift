import CoreBluetooth

/// Nearby-room discovery. A host advertises one 128-bit service UUID (fixed Swarm prefix plus a
/// hash of the room code); a joiner scans for UUIDs with that prefix. No name, id or user data.
final class NativeBle: NSObject, CBCentralManagerDelegate, CBPeripheralManagerDelegate {
  // Matches both modes: …8000-0000 (cloud/LAN room) and …8000-0001 (Bluetooth-link room).
  private static let prefix = "5357524D-5350-4B52-8000-000"
  private lazy var central = CBCentralManager(delegate: self, queue: nil)
  private lazy var peripheral = CBPeripheralManager(delegate: self, queue: nil)
  private var scanning = false
  private var advertiseUuid: CBUUID?
  var onSighting: (([String: Any]) -> Void)?

  func state() -> String {
    switch CBCentralManager.authorization {
    case .denied, .restricted: return "unauthorized"
    default: break
    }
    switch central.state {
    case .poweredOn: return "poweredOn"
    case .poweredOff: return "poweredOff"
    case .unauthorized: return "unauthorized"
    case .unsupported: return "unsupported"
    default: return "unknown"
    }
  }

  func scanStart() {
    scanning = true
    if central.state == .poweredOn { beginScan() }
  }

  func scanStop() {
    scanning = false
    central.stopScan()
  }

  func advertiseStart(_ uuid: String) {
    advertiseUuid = CBUUID(string: uuid)
    if peripheral.state == .poweredOn { beginAdvertise() }
  }

  func advertiseStop() {
    advertiseUuid = nil
    peripheral.stopAdvertising()
  }

  private func beginScan() {
    // Scan for everything and filter by our prefix: iOS cannot match a UUID prefix natively.
    central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
  }

  private func beginAdvertise() {
    guard let uuid = advertiseUuid else { return }
    peripheral.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [uuid]])
  }

  func centralManagerDidUpdateState(_ c: CBCentralManager) {
    if c.state == .poweredOn && scanning { beginScan() }
  }

  func peripheralManagerDidUpdateState(_ p: CBPeripheralManager) {
    if p.state == .poweredOn { beginAdvertise() }
  }

  func centralManager(
    _ c: CBCentralManager, didDiscover p: CBPeripheral,
    advertisementData: [String: Any], rssi RSSI: NSNumber
  ) {
    let uuids = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID]) ?? []
    for u in uuids where u.uuidString.uppercased().hasPrefix(NativeBle.prefix) {
      onSighting?(["uuid": u.uuidString.lowercased(), "rssi": RSSI.intValue])
    }
  }
}

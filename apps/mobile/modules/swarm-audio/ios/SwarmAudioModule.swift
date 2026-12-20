import AVFoundation
import ExpoModulesCore

/// Native audio bridge. This is the scaffold P3-03 (background audio), P3-05 (low-latency
/// playback), P3-06 (raw mic) and P3-07 (Bluetooth routes) build on.
public class SwarmAudioModule: Module {
  private var player: NativePlayer?
  private var mic: NativeMic?
  private lazy var lan: NativeLan = {
    let l = NativeLan()
    l.onFound = { [weak self] r in self?.sendEvent("lanFound", r) }
    l.onLost = { [weak self] n in self?.sendEvent("lanLost", ["fullname": n]) }
    return l
  }()
  private lazy var broadcast: NativeBroadcastCapture = {
    let c = NativeBroadcastCapture()
    c.onFrame = { [weak self] d, t in self?.sendEvent("captureData", ["data": d.base64EncodedString(), "hostTimeMs": t]) }
    c.onState = { [weak self] s in self?.sendEvent("captureState", ["state": s]) }
    c.onError = { [weak self] m in self?.sendEvent("captureError", ["message": m]) }
    return c
  }()
  private lazy var ble: NativeBle = {
    let b = NativeBle()
    b.onSighting = { [weak self] s in self?.sendEvent("bleSighting", s) }
    return b
  }()
  private lazy var bleLink: NativeBleLink = {
    let l = NativeBleLink()
    l.onOpen = { [weak self] in self?.sendEvent("bleLinkOpen", [:]) }
    l.onData = { [weak self] d in self?.sendEvent("bleLinkData", ["data": d.base64EncodedString()]) }
    l.onClose = { [weak self] r in self?.sendEvent("bleLinkClose", r.map { ["reason": $0] } ?? [:]) }
    return l
  }()
  private var routeObserver: NSObjectProtocol?

  private func routeDict() -> [String: Any] {
    let outputs: [[String: String]] = AVAudioSession.sharedInstance().currentRoute.outputs.map {
      ["name": $0.portName, "type": $0.portType.rawValue]
    }
    return ["platform": "ios", "outputs": outputs]
  }

  private func ensurePlayer() -> NativePlayer {
    if let p = player { return p }
    let p = NativePlayer()
    p.onStatus = { [weak self] status in self?.sendEvent("playerStatus", status) }
    player = p
    return p
  }

  public func definition() -> ModuleDefinition {
    Name("SwarmAudio")

    Events("routeChanged", "micChunk", "captureFrame", "nowPlayingChanged", "engineError", "playerStatus", "bleSighting", "bleLinkOpen", "bleLinkData", "bleLinkClose", "lanFound", "lanLost", "captureData", "captureState", "captureWarning", "captureError")

    OnDestroy {
      self.player?.dispose()
      self.mic?.stop()
    }

    // Route changes (P3-07): Bluetooth speaker connecting or disconnecting, headphones, etc.
    OnStartObserving {
      self.routeObserver = NotificationCenter.default.addObserver(
        forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
      ) { [weak self] _ in
        guard let self else { return }
        self.sendEvent("routeChanged", self.routeDict())
      }
    }
    OnStopObserving {
      if let o = self.routeObserver { NotificationCenter.default.removeObserver(o) }
      self.routeObserver = nil
    }

    // Host mode: iOS system audio comes from the ReplayKit broadcast extension through the App Group
    // (DEF-267). Now-playing is Apple Music through the system player; Spotify is read in JS.
    Function("captureSupported") { () -> Bool in NativeBroadcastCapture.available }
    Function("captureNowMs") { () -> Double in NativeMic.nowMs() }
    AsyncFunction("captureStart") { (promise: Promise) in
      self.broadcast.start { error in
        if let error { promise.reject("E_CAPTURE_START", error.localizedDescription) } else { promise.resolve() }
      }
    }
    AsyncFunction("captureStop") { self.broadcast.stop() }
    Function("nowPlayingAccessGranted") { () -> Bool in NativeNowPlaying.granted }
    Function("nowPlayingOpenAccessSettings") { NativeNowPlaying.requestOrOpenSettings() }
    AsyncFunction("nowPlayingCurrent") { () -> [String: Any]? in NativeNowPlaying.current() }
    AsyncFunction("nowPlayingControl") { (control: String) -> Bool in NativeNowPlaying.control(control) }

    // LAN rooms over Bonjour (P3-10).
    Function("lanBrowseStart") { self.lan.browseStart() }
    Function("lanBrowseStop") { self.lan.browseStop() }
    Function("lanAdvertiseStart") { (code: String, port: Int, txt: [String: String]) in
      self.lan.advertiseStart(code: code, port: port, txt: txt)
    }
    Function("lanAdvertiseStop") { self.lan.advertiseStop() }
    // Certificate pinning for a self-signed wss relay is not available on iOS yet: fail closed.
    AsyncFunction("lanPin") { (host: String, port: Int, fingerprint: String) in
      throw NSError(domain: "SwarmAudio", code: 2, userInfo: [NSLocalizedDescriptionKey: "Pinned certificates are not supported on iOS yet"])
    }

    // Nearby-room discovery over BLE (P3-08).
    Function("bleState") { () -> String in self.ble.state() }
    Function("bleScanStart") { self.ble.scanStart() }
    Function("bleScanStop") { self.ble.scanStop() }
    Function("bleAdvertiseStart") { (uuid: String) in self.ble.advertiseStart(uuid) }
    Function("bleAdvertiseStop") { self.ble.advertiseStop() }
    Function("bleLinkOpen") { (code: String) in self.bleLink.open(code: code) }
    Function("bleLinkWrite") { (b64: String) in
      if let d = Data(base64Encoded: b64) { self.bleLink.write(d) }
    }
    Function("bleLinkClose") { self.bleLink.close() }

    // Raw mic for calibration (P3-06). Permission is requested from JS before this is called.
    AsyncFunction("micStart") { () -> [String: Any] in
      self.mic?.stop()
      let m = NativeMic()
      m.onChunk = { [weak self] chunk in self?.sendEvent("micChunk", chunk) }
      self.mic = m
      return try m.start()
    }
    Function("micStop") {
      self.mic?.stop()
      self.mic = nil
    }
    Function("micNowMs") { () -> Double in NativeMic.nowMs() }

    // Low-latency player (P3-05). Created lazily so apps that never play do not start an engine.
    AsyncFunction("playerLoad") { (url: String, downloadFirst: Bool, keepSession: Bool) in
      let p = self.ensurePlayer()
      try p.load(url: url, keepSession: keepSession)
    }
    Function("playerPlay") { self.player?.play() }
    Function("playerPause") { self.player?.pause() }
    AsyncFunction("playerSeek") { (ms: Double) in self.player?.seek(ms: ms) }
    Function("playerSetRate") { (rate: Double) in self.player?.setRate(Float(rate)) }
    Function("playerPosition") { () -> Double in self.player?.positionMs() ?? 0 }
    Function("playerDuration") { () -> Double in self.player?.durationMs() ?? 0 }
    Function("playerLatency") { () -> Double? in self.player?.latencyMs() }
    Function("playerUnderruns") { () -> Int in self.player?.underruns ?? 0 }
    Function("playerPushPcm") { (data: Data, hostTimeMs: Double) in self.player?.pushPcm(data) }
    Function("playerDispose") {
      self.player?.dispose()
      self.player = nil
    }

    /// Output latency the system reports for the current route, in milliseconds.
    Function("getOutputLatencyMs") { () -> Double? in
      AVAudioSession.sharedInstance().outputLatency * 1000
    }

    /// Current audio outputs, e.g. built-in speaker or a Bluetooth A2DP device.
    Function("getRouteInfo") { () -> [String: Any] in self.routeDict() }
  }
}

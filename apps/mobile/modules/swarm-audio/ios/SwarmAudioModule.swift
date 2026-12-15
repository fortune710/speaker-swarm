import AVFoundation
import ExpoModulesCore

/// Native audio bridge. This is the scaffold P3-03 (background audio), P3-05 (low-latency
/// playback), P3-06 (raw mic) and P3-07 (Bluetooth routes) build on.
public class SwarmAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SwarmAudio")

    /// Output latency the system reports for the current route, in milliseconds.
    Function("getOutputLatencyMs") { () -> Double? in
      AVAudioSession.sharedInstance().outputLatency * 1000
    }

    /// Current audio outputs, e.g. built-in speaker or a Bluetooth A2DP device.
    Function("getRouteInfo") { () -> [String: Any] in
      let session = AVAudioSession.sharedInstance()
      let outputs: [[String: String]] = session.currentRoute.outputs.map {
        ["name": $0.portName, "type": $0.portType.rawValue]
      }
      return ["platform": "ios", "outputs": outputs]
    }
  }
}

import AVFoundation

/// Raw microphone for chirp calibration only. Uses the `.measurement` session mode, which turns
/// off echo cancellation, noise suppression and automatic gain. Samples are streamed to JS in
/// memory and never written to disk.
final class NativeMic {
  private let engine = AVAudioEngine()
  private var running = false
  var onChunk: (([String: Any]) -> Void)?

  func start() throws -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetoothA2DP])
    try session.setPreferredSampleRate(48_000)
    try session.setActive(true)

    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    input.installTap(onBus: 0, bufferSize: 4800, format: format) { [weak self] buffer, time in
      guard let self, let ch = buffer.floatChannelData?[0] else { return }
      let n = Int(buffer.frameLength)
      let samples = Array(UnsafeBufferPointer(start: ch, count: n))
      let hostMs = AVAudioTime.seconds(forHostTime: time.hostTime) * 1000
      self.onChunk?(["samples": samples, "hostTimeMs": hostMs])
    }
    try engine.start()
    running = true
    return [
      "sampleRate": format.sampleRate,
      "constraintsHonored": session.mode == .measurement,
    ]
  }

  func stop() {
    guard running else { return }
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    running = false
  }

  static func nowMs() -> Double {
    AVAudioTime.seconds(forHostTime: mach_absolute_time()) * 1000
  }
}

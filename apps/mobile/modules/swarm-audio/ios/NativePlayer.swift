import AVFoundation

/// Low-latency file and live-PCM player on AVAudioEngine. Logic that can be decided in TS
/// (scheduling, drift control) is not here: this only renders audio and reports status.
final class NativePlayer {
  private let engine = AVAudioEngine()
  private let node = AVAudioPlayerNode()
  private let varispeed = AVAudioUnitVarispeed()
  private let live = AVAudioPlayerNode()
  private var file: AVAudioFile?
  private var startFrame: AVAudioFramePosition = 0
  private var timer: Timer?
  private(set) var underruns = 0
  private var liveQueued = 0
  private var playing = false
  private var finished = false
  var onStatus: (([String: Any]) -> Void)?

  init() {
    engine.attach(node)
    engine.attach(varispeed)
    engine.attach(live)
    engine.connect(node, to: varispeed, format: nil)
    engine.connect(varispeed, to: engine.mainMixerNode, format: nil)
    let liveFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48_000, channels: 2, interleaved: true)!
    engine.connect(live, to: engine.mainMixerNode, format: liveFormat)
  }

  func load(url: String, keepSession: Bool) throws {
    stopTimer()
    node.stop()
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playback, mode: .default, options: [])
    try session.setActive(true)
    guard let u = URL(string: url) else { throw NSError(domain: "SwarmAudio", code: 1, userInfo: [NSLocalizedDescriptionKey: "bad url"]) }
    let f = try AVAudioFile(forReading: u)
    file = f
    startFrame = 0
    finished = false
    if !engine.isRunning { try engine.start() }
    schedule(from: 0)
    startTimer()
    emit()
  }

  func play() {
    guard file != nil else { return }
    if !engine.isRunning { try? engine.start() }
    node.play()
    playing = true
    emit()
  }

  func pause() {
    node.pause()
    playing = false
    emit()
  }

  func seek(ms: Double) {
    guard let f = file else { return }
    let frame = AVAudioFramePosition(ms / 1000 * f.processingFormat.sampleRate)
    node.stop()
    startFrame = min(max(0, frame), f.length)
    finished = false
    schedule(from: startFrame)
    if playing { node.play() }
    emit()
  }

  func setRate(_ rate: Float) { varispeed.rate = rate }

  func positionMs() -> Double {
    guard let f = file else { return 0 }
    let sr = f.processingFormat.sampleRate
    if let t = node.lastRenderTime, let p = node.playerTime(forNodeTime: t) {
      return (Double(startFrame) + Double(p.sampleTime)) / sr * 1000
    }
    return Double(startFrame) / sr * 1000
  }

  func durationMs() -> Double {
    guard let f = file else { return 0 }
    return Double(f.length) / f.processingFormat.sampleRate * 1000
  }

  func latencyMs() -> Double {
    let s = AVAudioSession.sharedInstance()
    return (s.outputLatency + s.ioBufferDuration) * 1000
  }

  /// Interleaved PCM16 48 kHz stereo. A frame arriving with an empty queue counts as an underrun.
  func pushPcm(_ data: Data) {
    let fmt = live.outputFormat(forBus: 0)
    let frames = AVAudioFrameCount(data.count / 4)
    guard frames > 0, let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: frames) else { return }
    buf.frameLength = frames
    data.withUnsafeBytes { raw in
      if let dst = buf.int16ChannelData?[0], let src = raw.bindMemory(to: Int16.self).baseAddress {
        dst.update(from: src, count: Int(frames) * 2)
      }
    }
    if liveQueued == 0 && live.isPlaying { underruns += 1 }
    liveQueued += 1
    if !engine.isRunning { try? engine.start() }
    live.scheduleBuffer(buf) { [weak self] in self?.liveQueued -= 1 }
    if !live.isPlaying { live.play() }
  }

  func dispose() {
    stopTimer()
    node.stop()
    live.stop()
    engine.stop()
    file = nil
  }

  private func schedule(from frame: AVAudioFramePosition) {
    guard let f = file else { return }
    let remaining = AVAudioFrameCount(max(0, f.length - frame))
    node.scheduleSegment(f, startingFrame: frame, frameCount: remaining, at: nil) { [weak self] in
      DispatchQueue.main.async {
        guard let self else { return }
        self.finished = true
        self.emit()
      }
    }
  }

  private func startTimer() {
    DispatchQueue.main.async {
      self.timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.emit() }
    }
  }

  private func stopTimer() { timer?.invalidate(); timer = nil }

  private func emit() {
    onStatus?([
      "playing": playing && !finished,
      "isLoaded": file != nil,
      "isBuffering": false,
      "positionMs": positionMs(),
      "durationMs": durationMs(),
      "didJustFinish": finished,
      "underruns": underruns,
    ])
    finished = false
  }
}

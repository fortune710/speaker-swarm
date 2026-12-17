// Pure helpers for the iOS broadcast extension plugin. Plain CommonJS so Expo can load it
// without a TypeScript step; `config.d.ts` types it for the tests.
const BUNDLE_ID = "app.speaker.swarm";
const GROUP_KEY = "com.apple.security.application-groups";

const EXTENSION_TARGET = "SwarmBroadcast";
const EXTENSION_BUNDLE_ID = `${BUNDLE_ID}.broadcast`;
const APP_GROUP = `group.${BUNDLE_ID}`;
const DEPLOYMENT_TARGET = "16.4";
/** Shared ring file name inside the App Group container; the app and the extension must agree. */
const RING_FILE = "swarm-capture.ring";

function extensionEntitlements() {
  return { [GROUP_KEY]: [APP_GROUP] };
}

function extensionInfoPlist() {
  return {
    CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
    CFBundleDisplayName: "Swarm Speaker audio",
    CFBundleExecutable: "$(EXECUTABLE_NAME)",
    CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: "$(PRODUCT_NAME)",
    CFBundlePackageType: "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
    CFBundleShortVersionString: "$(MARKETING_VERSION)",
    CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
    NSExtension: {
      NSExtensionPointIdentifier: "com.apple.broadcast-services-upload",
      NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).SampleHandler",
      RPBroadcastProcessMode: "RPBroadcastProcessModeSampleBuffer",
    },
  };
}

/** Adds the App Group to the app and registers the extension with EAS. Idempotent. */
function applyBroadcastConfig(config) {
  const ios = { ...(config.ios || {}) };
  const entitlements = { ...(ios.entitlements || {}) };
  const groups = Array.isArray(entitlements[GROUP_KEY]) ? entitlements[GROUP_KEY] : [];
  entitlements[GROUP_KEY] = groups.includes(APP_GROUP) ? groups : [...groups, APP_GROUP];
  ios.entitlements = entitlements;

  const extra = { ...(config.extra || {}) };
  const eas = { ...(extra.eas || {}) };
  const build = { ...(eas.build || {}) };
  const experimental = { ...(build.experimental || {}) };
  const eiOS = { ...(experimental.ios || {}) };
  const others = (eiOS.appExtensions || []).filter((e) => e.targetName !== EXTENSION_TARGET);
  eiOS.appExtensions = [
    ...others,
    { targetName: EXTENSION_TARGET, bundleIdentifier: EXTENSION_BUNDLE_ID, entitlements: extensionEntitlements() },
  ];
  experimental.ios = eiOS;
  build.experimental = experimental;
  eas.build = build;
  extra.eas = eas;
  return { ...config, ios, extra };
}

/**
 * ReplayKit sample handler. It keeps only app audio (never the screen or mic), converts it to
 * 48 kHz stereo PCM16, and appends it to a ring file in the App Group. The app reads that ring.
 * Ring layout: 32-byte header (u64 totalBytesWritten, f64 lastWriteMs, rest zero), then RING_BYTES.
 */
function sampleHandlerSource() {
  return `import AVFoundation
import ReplayKit

private let appGroup = "${APP_GROUP}"
private let ringFile = "${RING_FILE}"
private let headerBytes = 32
private let ringBytes = 1 << 20 // about 5.4 s of 48 kHz stereo PCM16

class SampleHandler: RPBroadcastSampleHandler {
  private var fd: Int32 = -1
  private var total: UInt64 = 0
  private var converter: AVAudioConverter?
  private var sourceFormat: AVAudioFormat?
  private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48_000, channels: 2, interleaved: true)!

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
      finishBroadcastWithError(NSError(domain: "SwarmBroadcast", code: 1, userInfo: [NSLocalizedDescriptionKey: "App Group is not available"]))
      return
    }
    let path = dir.appendingPathComponent(ringFile).path
    fd = open(path, O_RDWR | O_CREAT | O_TRUNC, 0o600)
    if fd < 0 || ftruncate(fd, off_t(headerBytes + ringBytes)) != 0 {
      finishBroadcastWithError(NSError(domain: "SwarmBroadcast", code: 2, userInfo: [NSLocalizedDescriptionKey: "Could not open the capture buffer"]))
      return
    }
    publishHeader() // the app waits for this to know the user really started the broadcast
  }

  override func broadcastFinished() {
    if fd >= 0 { close(fd); fd = -1 }
  }

  override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
    switch sampleBufferType {
    case .audioApp:
      write(sampleBuffer)
    default:
      break
    }
  }

  private func write(_ sb: CMSampleBuffer) {
    guard fd >= 0, let desc = CMSampleBufferGetFormatDescription(sb),
          let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(desc)?.pointee else { return }
    var asbdCopy = asbd
    guard let src = AVAudioFormat(streamDescription: &asbdCopy) else { return }
    if converter == nil || sourceFormat != src {
      converter = AVAudioConverter(from: src, to: target)
      sourceFormat = src
    }
    let frames = AVAudioFrameCount(CMSampleBufferGetNumSamples(sb))
    guard frames > 0, let converter = converter,
          let inBuf = AVAudioPCMBuffer(pcmFormat: src, frameCapacity: frames) else { return }
    inBuf.frameLength = frames
    guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sb, at: 0, frameCount: Int32(frames), into: inBuf.mutableAudioBufferList) == noErr else { return }
    let outCap = AVAudioFrameCount(Double(frames) * 48_000 / src.sampleRate) + 64
    guard let outBuf = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: outCap) else { return }
    var consumed = false
    var err: NSError?
    converter.convert(to: outBuf, error: &err) { _, status in
      if consumed { status.pointee = .noDataNow; return nil }
      consumed = true
      status.pointee = .haveData
      return inBuf
    }
    if err != nil { return }
    let bytes = Int(outBuf.frameLength) * 4
    guard bytes > 0, let data = outBuf.int16ChannelData?[0] else { return }
    append(UnsafeRawPointer(data), bytes)
  }

  private func append(_ p: UnsafeRawPointer, _ n: Int) {
    var written = 0
    while written < n {
      let pos = Int(total % UInt64(ringBytes))
      let chunk = min(n - written, ringBytes - pos)
      let n = pwrite(fd, p + written, chunk, off_t(headerBytes + pos))
      if n < 0 {
        if errno == EINTR { continue }
        break // publish only what was committed
      }
      if n == 0 { break }
      written += n
      total += UInt64(n)
    }
    publishHeader()
  }

  /// Tells the app how much is readable (and that the broadcast is alive). A short header write
  /// is harmless: the next call republishes the same total.
  private func publishHeader() {
    var header = [UInt8](repeating: 0, count: headerBytes)
    var t = total
    var ms = Double(DispatchTime.now().uptimeNanoseconds) / 1e6
    memcpy(&header, &t, 8)
    memcpy(&header[8], &ms, 8)
    _ = pwrite(fd, header, headerBytes, 0)
  }
}
`;
}

/** The extension must report the app's version and build number (App Store Connect checks both). */
function extensionVersions(config) {
  return {
    marketing: config.version ?? "1.0.0",
    build: String(config.ios?.buildNumber ?? "1"),
  };
}

module.exports = {
  extensionVersions,
  GROUP_KEY,
  EXTENSION_TARGET,
  EXTENSION_BUNDLE_ID,
  APP_GROUP,
  DEPLOYMENT_TARGET,
  RING_FILE,
  extensionEntitlements,
  extensionInfoPlist,
  applyBroadcastConfig,
  sampleHandlerSource,
};

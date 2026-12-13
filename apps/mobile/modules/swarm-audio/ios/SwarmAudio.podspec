Pod::Spec.new do |s|
  s.name           = 'SwarmAudio'
  s.version        = '1.0.0'
  s.summary        = 'Native audio bridge for Swarm Speaker'
  s.description    = 'Audio route, latency and (later) low-latency playback for Swarm Speaker.'
  s.author         = 'Swarm Speaker'
  s.homepage       = 'https://github.com/fortune710/speaker-swarm'
  s.platforms      = {
    :ios => '16.4'
  }
  s.source         = { git: 'https://github.com/fortune710/speaker-swarm.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end

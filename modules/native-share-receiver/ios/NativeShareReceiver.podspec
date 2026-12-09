Pod::Spec.new do |s|
  s.name           = 'NativeShareReceiver'
  s.version        = '1.0.0'
  s.summary        = 'NativeShareReceiver module'
  s.description    = 'NativeShareReceiver module'
  s.license        = 'MIT'
  s.author         = ''
  s.homepage       = 'https://github.com/LNReader/lnreader'
  s.platforms      = { :ios => '15.5' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
end

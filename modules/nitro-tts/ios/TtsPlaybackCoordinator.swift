import AVFAudio
import Foundation
import NitroModules

final class TtsPlaybackCoordinator: NSObject, AVSpeechSynthesizerDelegate {
  static let shared = TtsPlaybackCoordinator()

  private let synthesizer = AVSpeechSynthesizer()
  private let stateListeners = TtsListenerRegistry<TtsPlaybackState>()
  private let progressListeners = TtsListenerRegistry<TtsProgress>()
  private let errorListeners = TtsListenerRegistry<String>()
  private let sleepTimerListeners = TtsListenerRegistry<TtsSleepTimerState>()
  private let nowPlaying = TtsNowPlayingController()

  private var paragraphs: [TtsParagraph] = []
  private var currentIndex = 0
  private var metadata: TtsMetadata?
  private var settings = TtsSettings(engineName: nil, voiceIdentifier: nil, rate: 1, pitch: 1)
  private var state: TtsPlaybackState = .idle
  private var activeUtterance: AVSpeechUtterance?
  private var expectContinuation = false
  private var settingsDirtyWhilePaused = false
  private var resumeAfterInterruption = false
  private var interruptionObserver: NSObjectProtocol?
  private var routeChangeObserver: NSObjectProtocol?
  private var sleepTimerMode: TtsSleepTimerMode?
  private var remainingSeconds = 0
  private var remainingChapters = 0
  private var chapterTimerExpired = false
  private var sleepTimer: Timer?

  private lazy var remoteCommands = TtsRemoteCommandController(
    onPlay: { [weak self] in self?.play() },
    onPause: { [weak self] in self?.pause() },
    onStop: { [weak self] in self?.stop() },
    onPrevious: { [weak self] in self?.skipPrevious() },
    onNext: { [weak self] in self?.skipNext() }
  )

  override private init() {
    super.init()
    synthesizer.delegate = self
    _ = remoteCommands
    registerAudioSessionObservers()
  }

  deinit {
    if let interruptionObserver {
      NotificationCenter.default.removeObserver(interruptionObserver)
    }
    if let routeChangeObserver {
      NotificationCenter.default.removeObserver(routeChangeObserver)
    }
  }

  private func registerAudioSessionObservers() {
    let center = NotificationCenter.default
    interruptionObserver = center.addObserver(
      forName: AVAudioSession.interruptionNotification,
      object: AVAudioSession.sharedInstance(),
      queue: .main
    ) { [weak self] notification in
      self?.handleAudioInterruption(notification)
    }
    routeChangeObserver = center.addObserver(
      forName: AVAudioSession.routeChangeNotification,
      object: AVAudioSession.sharedInstance(),
      queue: .main
    ) { [weak self] notification in
      self?.handleAudioRouteChange(notification)
    }
  }

  private func handleAudioInterruption(_ notification: Notification) {
    guard let info = notification.userInfo,
          let rawType = info[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: rawType) else {
      return
    }
    switch type {
    case .began:
      let wasPlaying = state == .playing
      pausePlayback(manual: false)
      if wasPlaying {
        resumeAfterInterruption = true
      }
    case .ended:
      let rawOptions = (info[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0
      let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions)
      let shouldResume = resumeAfterInterruption && options.contains(.shouldResume)
      resumeAfterInterruption = false
      if shouldResume && !paragraphs.isEmpty {
        play()
      }
    @unknown default:
      break
    }
  }

  private func handleAudioRouteChange(_ notification: Notification) {
    guard let info = notification.userInfo,
          let rawReason = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
          let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason) else {
      return
    }
    if reason == .oldDeviceUnavailable && state == .playing {
      pausePlayback(manual: true)
    }
  }

  func load(
    paragraphs nextParagraphs: [TtsParagraph],
    initialIndex: Int,
    metadata nextMetadata: TtsMetadata,
    settings nextSettings: TtsSettings,
    options: TtsLoadOptions
  ) throws {
    precondition(Thread.isMainThread)
    let readableParagraphs = nextParagraphs.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    guard !readableParagraphs.isEmpty else {
      throw RuntimeError.error(withMessage: "The TTS queue contains no readable paragraphs.")
    }

    interruptSpeech()
    paragraphs = readableParagraphs
    currentIndex = min(max(initialIndex, 0), readableParagraphs.count - 1)
    metadata = nextMetadata
    settings = nextSettings
    expectContinuation = options.expectContinuation
    settingsDirtyWhilePaused = false
    resumeAfterInterruption = false
    state = .paused
    emitProgress()
    emitState()
  }

  func play() {
    precondition(Thread.isMainThread)
    guard !paragraphs.isEmpty else {
      fail("Load a paragraph queue before starting TTS.")
      return
    }
    resumeAfterInterruption = false
    if synthesizer.isPaused && !settingsDirtyWhilePaused {
      do {
        try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try AVAudioSession.sharedInstance().setActive(true)
      } catch {
        fail("Unable to activate the audio session: \(error.localizedDescription)")
        return
      }
      synthesizer.continueSpeaking()
      state = .playing
      startDurationTimerIfNeeded()
      emitState()
      return
    }
    settingsDirtyWhilePaused = false
    speakCurrent()
  }

  func pause() {
    pausePlayback(manual: true)
  }

  private func pausePlayback(manual: Bool) {
    precondition(Thread.isMainThread)
    if manual {
      resumeAfterInterruption = false
    }
    guard state == .playing else { return }
    synthesizer.pauseSpeaking(at: .immediate)
    sleepTimer?.invalidate()
    sleepTimer = nil
    state = .paused
    emitState()
  }

  func stop() {
    precondition(Thread.isMainThread)
    interruptSpeech()
    paragraphs = []
    currentIndex = 0
    metadata = nil
    expectContinuation = false
    settingsDirtyWhilePaused = false
    resumeAfterInterruption = false
    cancelSleepTimer()
    state = .idle
    nowPlaying.clear()
    emitState()
    try? AVAudioSession.sharedInstance().setActive(
      false,
      options: .notifyOthersOnDeactivation
    )
  }

  func skipPrevious() {
    precondition(Thread.isMainThread)
    guard !paragraphs.isEmpty else { return }
    currentIndex = max(currentIndex - 1, 0)
    speakCurrent()
  }

  func skipNext() {
    precondition(Thread.isMainThread)
    guard !paragraphs.isEmpty else { return }
    guard currentIndex < paragraphs.count - 1 else {
      completeQueue()
      return
    }
    currentIndex += 1
    speakCurrent()
  }

  func replayCurrent() {
    precondition(Thread.isMainThread)
    guard !paragraphs.isEmpty else { return }
    speakCurrent()
  }

  func seekTo(index: Int) {
    precondition(Thread.isMainThread)
    guard !paragraphs.isEmpty else { return }
    currentIndex = min(max(index, 0), paragraphs.count - 1)
    speakCurrent()
  }

  func updateSettings(_ nextSettings: TtsSettings) {
    precondition(Thread.isMainThread)
    let shouldResume = state == .playing
    settings = nextSettings
    if shouldResume {
      settingsDirtyWhilePaused = false
      speakCurrent()
    } else if synthesizer.isPaused || state == .paused {
      settingsDirtyWhilePaused = true
    }
  }

  func setSleepTimer(_ config: TtsSleepTimerConfig) throws {
    sleepTimer?.invalidate()
    sleepTimer = nil
    chapterTimerExpired = false
    sleepTimerMode = config.mode
    switch config.mode {
    case .duration:
      guard let seconds = config.durationSeconds.map(Int.init), (60...86_340).contains(seconds) else {
        throw RuntimeError.error(withMessage: "Duration must be between 1 minute and 23 hours 59 minutes.")
      }
      remainingSeconds = seconds
      remainingChapters = 0
      startDurationTimerIfNeeded()
    case .chapters:
      guard let chapters = config.chapterCount.map(Int.init), (1...999).contains(chapters) else {
        throw RuntimeError.error(withMessage: "Chapter count must be between 1 and 999.")
      }
      remainingChapters = chapters
      remainingSeconds = 0
    }
    emitSleepTimer()
  }

  func cancelSleepTimer() {
    sleepTimer?.invalidate()
    sleepTimer = nil
    sleepTimerMode = nil
    remainingSeconds = 0
    remainingChapters = 0
    chapterTimerExpired = false
    emitSleepTimer()
  }

  func addStateListener(
    _ listener: @escaping (TtsPlaybackState) -> Void
  ) -> () -> Void {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      listener(self.state)
    }
    return stateListeners.add(listener)
  }

  func addProgressListener(
    _ listener: @escaping (TtsProgress) -> Void
  ) -> () -> Void {
    DispatchQueue.main.async { [weak self] in
      guard let progress = self?.currentProgress() else { return }
      listener(progress)
    }
    return progressListeners.add(listener)
  }

  func addErrorListener(_ listener: @escaping (String) -> Void) -> () -> Void {
    return errorListeners.add(listener)
  }

  func addSleepTimerListener(
    _ listener: @escaping (TtsSleepTimerState) -> Void
  ) -> () -> Void {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      listener(self.sleepTimerState())
    }
    return sleepTimerListeners.add(listener)
  }

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer,
    didFinish utterance: AVSpeechUtterance
  ) {
    let handleFinish = {
      guard utterance === self.activeUtterance else { return }
      self.activeUtterance = nil
      if self.currentIndex >= self.paragraphs.count - 1 {
        self.completeQueue()
      } else {
        self.currentIndex += 1
        self.speakCurrent()
      }
    }
    if Thread.isMainThread {
      handleFinish()
    } else {
      DispatchQueue.main.async(execute: handleFinish)
    }
  }

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer,
    didCancel utterance: AVSpeechUtterance
  ) {
    let handleCancel = {
      if utterance === self.activeUtterance {
        self.activeUtterance = nil
      }
    }
    if Thread.isMainThread {
      handleCancel()
    } else {
      DispatchQueue.main.async(execute: handleCancel)
    }
  }

  private func speakCurrent() {
    precondition(Thread.isMainThread)
    settingsDirtyWhilePaused = false
    interruptSpeech()
    do {
      let audioSession = AVAudioSession.sharedInstance()
      try audioSession.setCategory(.playback, mode: .spokenAudio)
      try audioSession.setActive(true)
    } catch {
      fail("Unable to activate the audio session: \(error.localizedDescription)")
      return
    }

    let paragraph = paragraphs[currentIndex]
    let utterance = AVSpeechUtterance(string: paragraph.text)
    utterance.rate = (
      Float(settings.rate) * AVSpeechUtteranceDefaultSpeechRate
    ).clamped(
      to: AVSpeechUtteranceMinimumSpeechRate...AVSpeechUtteranceMaximumSpeechRate
    )
    utterance.pitchMultiplier = Float(settings.pitch).clamped(to: 0.5...2.0)
    if let identifier = settings.voiceIdentifier {
      utterance.voice = AVSpeechSynthesisVoice(identifier: identifier)
    }
    activeUtterance = utterance
    synthesizer.speak(utterance)
    state = .playing
    startDurationTimerIfNeeded()
    emitProgress()
    emitState()
  }

  private func interruptSpeech() {
    activeUtterance = nil
    if synthesizer.isSpeaking || synthesizer.isPaused {
      synthesizer.stopSpeaking(at: .immediate)
    }
  }

  private func completeQueue() {
    guard state != .loading, state != .completed else { return }
    interruptSpeech()
    sleepTimer?.invalidate()
    sleepTimer = nil
    var expiredAtBoundary = false
    if sleepTimerMode == .chapters {
      remainingChapters = max(0, remainingChapters - 1)
      if remainingChapters == 0 {
        sleepTimerMode = nil
        chapterTimerExpired = true
        expiredAtBoundary = true
      }
      emitSleepTimer()
    }
    state = expectContinuation ? .loading : .completed
    emitState()
    if !expectContinuation {
      if !expiredAtBoundary {
        cancelSleepTimer()
      }
      try? AVAudioSession.sharedInstance().setActive(
        false,
        options: .notifyOthersOnDeactivation
      )
    }
  }

  private func fail(_ message: String) {
    sleepTimer?.invalidate()
    sleepTimer = nil
    state = .error
    errorListeners.emit(message)
    emitState()
  }

  private func emitState() {
    stateListeners.emit(state)
    nowPlaying.update(
      metadata: metadata,
      state: state,
      progress: currentProgress()
    )
  }

  private func emitProgress() {
    guard let progress = currentProgress() else { return }
    progressListeners.emit(progress)
    nowPlaying.update(metadata: metadata, state: state, progress: progress)
  }

  private func currentProgress() -> TtsProgress? {
    guard paragraphs.indices.contains(currentIndex) else { return nil }
    return TtsProgress(
      index: Double(currentIndex),
      total: Double(paragraphs.count),
      paragraphId: paragraphs[currentIndex].id
    )
  }

  private func startDurationTimerIfNeeded() {
    guard sleepTimerMode == .duration, state == .playing, sleepTimer == nil else { return }
    sleepTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
      guard let self else {
        timer.invalidate()
        return
      }
      self.remainingSeconds = max(0, self.remainingSeconds - 1)
      if self.remainingSeconds == 0 {
        timer.invalidate()
        self.sleepTimer = nil
        self.sleepTimerMode = nil
        self.pause()
      }
      self.emitSleepTimer()
    }
  }

  private func sleepTimerState() -> TtsSleepTimerState {
    return TtsSleepTimerState(
      active: sleepTimerMode != nil,
      expired: chapterTimerExpired,
      mode: sleepTimerMode,
      remainingSeconds: sleepTimerMode == .duration ? Double(remainingSeconds) : nil,
      remainingChapters: sleepTimerMode == .chapters ? Double(remainingChapters) : nil
    )
  }

  private func emitSleepTimer() {
    sleepTimerListeners.emit(sleepTimerState())
  }
}

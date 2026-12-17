import AVFAudio
import ExpoModulesCore
import Foundation

public class NativeVolumeButtonListenerModule: Module {
  private let lock = NSLock()
  private var observation: NSKeyValueObservation?
  private var isActive = false
  private var lastVolume: Float = 0.5
  private var didConfigureAudioSession = false
  private var previousCategory: AVAudioSession.Category?
  private var previousMode: AVAudioSession.Mode?
  private var previousOptions: AVAudioSession.CategoryOptions = []

  private func startObserving() {
    lock.lock()
    if isActive {
      lock.unlock()
      return
    }
    isActive = true
    lock.unlock()

    DispatchQueue.main.async {
      self.lock.lock()
      let active = self.isActive
      self.lock.unlock()
      guard active else { return }

      let session = AVAudioSession.sharedInstance()
      // Preserve active .playback sessions (e.g., NitroTts background speech)
      // instead of downgrading to .ambient, which would silence lock-screen TTS.
      if session.category != .playback {
        let prevCat = session.category
        let prevMode = session.mode
        let prevOpts = session.categoryOptions
        do {
          try session.setCategory(.ambient, options: [.mixWithOthers])
          try session.setActive(true)
          self.lock.lock()
          self.previousCategory = prevCat
          self.previousMode = prevMode
          self.previousOptions = prevOpts
          self.didConfigureAudioSession = true
          self.lock.unlock()
        } catch {
          // Do not fail chapter opening if audio session activation fails.
        }
      }

      self.lock.lock()
      self.lastVolume = session.outputVolume
      self.observation?.invalidate()
      self.observation = session.observe(\.outputVolume, options: [.new]) { [weak self] _, change in
        guard let self, let newVolume = change.newValue else { return }
        self.lock.lock()
        guard self.isActive else {
          self.lock.unlock()
          return
        }
        let delta = newVolume - self.lastVolume
        self.lastVolume = newVolume
        self.lock.unlock()

        if abs(delta) < 0.001 {
          return
        }
        if delta > 0 {
          self.sendEvent("VolumeUp", [:])
        } else {
          self.sendEvent("VolumeDown", [:])
        }
      }
      self.lock.unlock()
    }
  }

  private func stopObserving() {
    lock.lock()
    isActive = false
    lock.unlock()

    DispatchQueue.main.async {
      self.lock.lock()
      self.observation?.invalidate()
      self.observation = nil
      let shouldRestore = self.didConfigureAudioSession
      let prevCat = self.previousCategory
      let prevMode = self.previousMode
      let prevOpts = self.previousOptions
      self.didConfigureAudioSession = false
      self.previousCategory = nil
      self.previousMode = nil
      self.previousOptions = []
      self.lock.unlock()

      if shouldRestore {
        let session = AVAudioSession.sharedInstance()
        if session.category == .ambient {
          if let prevCat, let prevMode {
            try? session.setCategory(prevCat, mode: prevMode, options: prevOpts)
          }
          try? session.setActive(false, options: .notifyOthersOnDeactivation)
        }
      }
    }
  }

  public func definition() -> ModuleDefinition {
    Name("NativeVolumeButtonListener")

    Events("VolumeUp", "VolumeDown", "PageUp", "PageDown")

    Function("setActive") { (active: Bool) in
      if active {
        self.startObserving()
      } else {
        self.stopObserving()
      }
    }

    OnDestroy {
      self.stopObserving()
    }
  }
}

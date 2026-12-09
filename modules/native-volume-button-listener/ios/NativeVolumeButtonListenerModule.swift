import AVFAudio
import ExpoModulesCore
import Foundation

public class NativeVolumeButtonListenerModule: Module {
  private var observation: NSKeyValueObservation?
  private var isActive = false
  private var lastVolume: Float = 0.5

  private func startObserving() {
    guard !isActive else { return }
    isActive = true

    DispatchQueue.main.async {
      guard self.isActive else { return }
      let session = AVAudioSession.sharedInstance()
      do {
        try session.setCategory(.ambient, options: [.mixWithOthers])
        try session.setActive(true)
      } catch {
        // Do not fail chapter opening if audio session activation fails.
      }
      self.lastVolume = session.outputVolume
      self.observation = session.observe(\.outputVolume, options: [.new]) { [weak self] _, change in
        guard let self, self.isActive, let newVolume = change.newValue else { return }
        let delta = newVolume - self.lastVolume
        self.lastVolume = newVolume
        if abs(delta) < 0.001 {
          return
        }
        if delta > 0 {
          self.sendEvent("VolumeUp", [:])
        } else {
          self.sendEvent("VolumeDown", [:])
        }
      }
    }
  }

  private func stopObserving() {
    isActive = false
    DispatchQueue.main.async {
      self.observation?.invalidate()
      self.observation = nil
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

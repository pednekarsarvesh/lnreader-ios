import ExpoModulesCore
import Foundation

public class NativeShareReceiverModule: Module {
  private var epubObserver: NSObjectProtocol?
  private var textObserver: NSObjectProtocol?

  private func resolveURL(from source: String) -> URL {
    if source.hasPrefix("file://"), let url = URL(string: source), url.isFileURL {
      return url
    }
    return URL(fileURLWithPath: source)
  }

  public func definition() -> ModuleDefinition {
    Name("NativeShareReceiver")

    Events("SharedText", "EpubOpened")

    OnCreate {
      self.epubObserver = NotificationCenter.default.addObserver(
        forName: ShareReceiverStore.epubOpenedNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.sendEvent("EpubOpened", [:])
      }

      self.textObserver = NotificationCenter.default.addObserver(
        forName: ShareReceiverStore.sharedTextNotification,
        object: nil,
        queue: .main
      ) { [weak self] note in
        if let text = note.userInfo?["text"] as? String, !text.isEmpty {
          _ = ShareReceiverStore.shared.takeInitialSharedText()
          self?.sendEvent("SharedText", ["text": text])
        }
      }
    }

    OnDestroy {
      if let epubObserver = self.epubObserver {
        NotificationCenter.default.removeObserver(epubObserver)
        self.epubObserver = nil
      }
      if let textObserver = self.textObserver {
        NotificationCenter.default.removeObserver(textObserver)
        self.textObserver = nil
      }
    }

    Function("getInitialSharedText") { () -> String? in
      ShareReceiverStore.shared.takeInitialSharedText()
    }

    AsyncFunction("takeOpenedEpubs") { () -> [String] in
      ShareReceiverStore.shared.takeOpenedEpubs()
    }

    AsyncFunction("stageOpenedEpub") { (source: String) -> [String: String] in
      let sourceURL = self.resolveURL(from: source)
      let didStart = sourceURL.startAccessingSecurityScopedResource()
      defer {
        if didStart {
          sourceURL.stopAccessingSecurityScopedResource()
        }
      }

      let rawName = sourceURL.lastPathComponent
      let cleanName: String
      if let underscore = rawName.firstIndex(of: "_"),
         rawName[..<underscore].count == 36 {
        cleanName = String(rawName[rawName.index(after: underscore)...])
      } else {
        cleanName = rawName.isEmpty ? "Untitled.epub" : rawName
      }

      let fm = FileManager.default
      let caches = fm.urls(for: .cachesDirectory, in: .userDomainMask).first ?? fm.temporaryDirectory
      let stagedURL = caches.appendingPathComponent("opened-epub-\(UUID().uuidString).epub")
      try fm.copyItem(at: sourceURL, to: stagedURL)
      return [
        "uri": stagedURL.absoluteString,
        "filename": cleanName
      ]
    }
  }
}

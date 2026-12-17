import ExpoModulesCore
import Foundation

public class NativeShareReceiverModule: Module {
  private var epubObserver: NSObjectProtocol?
  private var textObserver: NSObjectProtocol?

  private func resolveURL(from source: String) -> URL {
    if source.hasPrefix("file://") {
      let withoutScheme: String
      if source.hasPrefix("file://localhost/") {
        withoutScheme = String(source.dropFirst("file://localhost".count))
      } else {
        withoutScheme = String(source.dropFirst("file://".count))
      }
      let decoded = withoutScheme.removingPercentEncoding ?? withoutScheme
      if let url = URL(string: source), url.isFileURL {
        if url.fragment == nil && url.query == nil {
          return url
        }
        if FileManager.default.fileExists(atPath: decoded) {
          return URL(fileURLWithPath: decoded)
        }
        if FileManager.default.fileExists(atPath: url.path) {
          return url
        }
      }
      return URL(fileURLWithPath: decoded)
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
      ) { [weak self] _ in
        if let text = ShareReceiverStore.shared.takeInitialSharedText(), !text.isEmpty {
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
      let incomingDir = caches.appendingPathComponent("incoming-epubs", isDirectory: true)
      let canonicalSource = sourceURL.resolvingSymlinksInPath().standardizedFileURL.path
      let canonicalIncoming = incomingDir.resolvingSymlinksInPath().standardizedFileURL.path
      let stagedURL = caches.appendingPathComponent("opened-epub-\(UUID().uuidString).epub")

      if canonicalSource.hasPrefix(canonicalIncoming + "/") {
        try fm.moveItem(at: sourceURL, to: stagedURL)
      } else {
        var coordinatorError: NSError?
        var copyError: Error?
        let coordinator = NSFileCoordinator()
        coordinator.coordinate(readingItemAt: sourceURL, options: [], error: &coordinatorError) { coordinatedURL in
          do {
            try fm.copyItem(at: coordinatedURL, to: stagedURL)
          } catch {
            copyError = error
          }
        }
        if let coordinatorError {
          throw coordinatorError
        }
        if let copyError {
          throw copyError
        }
      }

      return [
        "uri": stagedURL.absoluteString,
        "filename": cleanName
      ]
    }
  }
}

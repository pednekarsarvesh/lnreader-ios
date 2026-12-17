import ExpoModulesCore
import Foundation
import UIKit

final class ShareReceiverStore {
  static let shared = ShareReceiverStore()
  static let epubOpenedNotification = Notification.Name("LNReaderShareReceiverEpubOpened")
  static let sharedTextNotification = Notification.Name("LNReaderShareReceiverSharedText")

  private let lock = NSLock()
  private var pendingSharedText: String?
  private var pendingEpubUris: [String] = []

  func handleIncomingURL(_ url: URL) -> Bool {
    if url.isFileURL {
      guard url.pathExtension.lowercased() == "epub" else {
        return false
      }
      let didStart = url.startAccessingSecurityScopedResource()
      defer {
        if didStart {
          url.stopAccessingSecurityScopedResource()
        }
      }
      let fm = FileManager.default
      let caches = fm.urls(for: .cachesDirectory, in: .userDomainMask).first ?? fm.temporaryDirectory
      let incomingDir = caches.appendingPathComponent("incoming-epubs", isDirectory: true)
      try? fm.createDirectory(at: incomingDir, withIntermediateDirectories: true)
      let originalName = url.lastPathComponent.isEmpty ? "Untitled.epub" : url.lastPathComponent
      let stagedURL = incomingDir.appendingPathComponent("\(UUID().uuidString)_\(originalName)")

      var coordinatorError: NSError?
      var copied = false
      let coordinator = NSFileCoordinator()
      coordinator.coordinate(readingItemAt: url, options: [], error: &coordinatorError) { coordinatedURL in
        if (try? fm.copyItem(at: coordinatedURL, to: stagedURL)) != nil {
          copied = true
        }
      }
      if !copied, (try? fm.copyItem(at: url, to: stagedURL)) != nil {
        copied = true
      }
      guard copied else {
        return false
      }

      lock.lock()
      pendingEpubUris.append(stagedURL.absoluteString)
      lock.unlock()
      NotificationCenter.default.post(name: Self.epubOpenedNotification, object: nil)
      return true
    }

    if url.scheme?.lowercased() == "lnreader" {
      if let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
         let shared = components.queryItems?.first(where: { $0.name == "text" || $0.name == "url" })?.value,
         !shared.isEmpty {
        lock.lock()
        pendingSharedText = shared
        lock.unlock()
        NotificationCenter.default.post(
          name: Self.sharedTextNotification,
          object: nil,
          userInfo: ["text": shared]
        )
        return true
      }
    }
    return false
  }

  func takeInitialSharedText() -> String? {
    lock.lock()
    defer { lock.unlock() }
    let text = pendingSharedText
    pendingSharedText = nil
    return text
  }

  func takeOpenedEpubs() -> [String] {
    lock.lock()
    defer { lock.unlock() }
    let items = pendingEpubUris
    pendingEpubUris.removeAll()
    return items
  }
}

public class ShareReceiverAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    if let url = launchOptions?[.url] as? URL {
      _ = ShareReceiverStore.shared.handleIncomingURL(url)
    }
    return true
  }

  public func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    return ShareReceiverStore.shared.handleIncomingURL(url)
  }
}

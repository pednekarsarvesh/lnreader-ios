import ExpoModulesCore
import Foundation
import UIKit
import UniformTypeIdentifiers

private enum SecurityScopedBookmarkStore {
  static let defaultsKey = "lnreader.securityScopedBookmarks"
  private static let lock = NSLock()

  private static func normalizedKey(_ key: String) -> String {
    key.hasSuffix("/") && key.count > 1 ? String(key.dropLast()) : key
  }

  private static func loadBookmarks() -> [String: Data] {
    lock.lock()
    defer { lock.unlock() }
    return UserDefaults.standard.dictionary(forKey: defaultsKey) as? [String: Data] ?? [:]
  }

  private static func setBookmark(_ data: Data, forKey key: String) {
    lock.lock()
    defer { lock.unlock() }
    var dict = UserDefaults.standard.dictionary(forKey: defaultsKey) as? [String: Data] ?? [:]
    dict[key] = data
    UserDefaults.standard.set(dict, forKey: defaultsKey)
  }

  private static func findMatch(in dict: [String: Data], for target: String) -> (key: String, data: Data)? {
    var matchedKey: String?
    var matchedData: Data?
    for (key, data) in dict {
      let normKey = normalizedKey(key)
      if target == normKey || target.hasPrefix(normKey + "/") {
        if matchedKey == nil || normKey.count > normalizedKey(matchedKey!).count {
          matchedKey = key
          matchedData = data
        }
      }
    }
    if let matchedKey, let matchedData {
      return (matchedKey, matchedData)
    }
    return nil
  }

  static func save(url: URL) {
    let didAccess = url.startAccessingSecurityScopedResource()
    defer {
      if didAccess {
        url.stopAccessingSecurityScopedResource()
      }
    }
    let data = (try? url.bookmarkData(
      options: .minimalBookmark,
      includingResourceValuesForKeys: nil,
      relativeTo: nil
    )) ?? (try? url.bookmarkData(
      options: [],
      includingResourceValuesForKeys: nil,
      relativeTo: nil
    ))
    guard let data else {
      return
    }
    let key = url.standardizedFileURL.path
    setBookmark(data, forKey: key)
  }

  static func withAccess<T>(to url: URL, _ work: (URL) throws -> T) throws -> T {
    let rawTarget = url.standardizedFileURL.path
    let dict = loadBookmarks()
    var matchedTarget = rawTarget
    var match = findMatch(in: dict, for: rawTarget)
    if match == nil && !dict.isEmpty {
      let canonicalTarget = url.resolvingSymlinksInPath().standardizedFileURL.path
      if canonicalTarget != rawTarget {
        matchedTarget = canonicalTarget
        match = findMatch(in: dict, for: canonicalTarget)
      }
    }
    let matchedKey = match?.key
    let matchedData = match?.data

    var bookmarkedURL: URL?
    if let data = matchedData {
      var isStale = false
      if let resolved = try? URL(
        resolvingBookmarkData: data,
        options: [],
        relativeTo: nil,
        bookmarkDataIsStale: &isStale
      ) {
        bookmarkedURL = resolved
        if isStale, let key = matchedKey,
           let refreshed = (try? resolved.bookmarkData(
             options: .minimalBookmark,
             includingResourceValuesForKeys: nil,
             relativeTo: nil
           )) ?? (try? resolved.bookmarkData(
             options: [],
             includingResourceValuesForKeys: nil,
             relativeTo: nil
           )) {
          setBookmark(refreshed, forKey: key)
        }
      }
    }

    let didStartBookmark = bookmarkedURL?.startAccessingSecurityScopedResource() ?? false
    let didStartDirect = url.startAccessingSecurityScopedResource()
    defer {
      if didStartDirect {
        url.stopAccessingSecurityScopedResource()
      }
      if didStartBookmark {
        bookmarkedURL?.stopAccessingSecurityScopedResource()
      }
    }

    let resolvedTarget: URL
    if let bookmarkedURL,
       let matchedKey {
      let normKey = normalizedKey(matchedKey)
      if matchedTarget == normKey {
        resolvedTarget = bookmarkedURL
      } else {
        resolvedTarget = url
      }
    } else {
      resolvedTarget = url
    }

    return try work(resolvedTarget)
  }
}

internal final class DocumentPickerCoordinator: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  private let onPick: ([URL]) -> Void
  private let onCancel: () -> Void
  private var settled = false

  init(onPick: @escaping ([URL]) -> Void, onCancel: @escaping () -> Void) {
    self.onPick = onPick
    self.onCancel = onCancel
  }

  private func finish(_ controller: UIDocumentPickerViewController, action: @escaping () -> Void) {
    if controller.presentingViewController != nil && !controller.isBeingDismissed {
      controller.dismiss(animated: true, completion: action)
    } else {
      action()
    }
  }

  @objc func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard !settled else { return }
    settled = true
    finish(controller) { [onPick] in
      onPick(urls)
    }
  }

  @objc func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    guard !settled else { return }
    settled = true
    finish(controller) { [onCancel] in
      onCancel()
    }
  }

  @objc func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    guard !settled else { return }
    settled = true
    onCancel()
  }
}

public class NativeFileModule: Module {
  private var activePickerCoordinator: DocumentPickerCoordinator?

  private func resolveURL(from pathOrUri: String) -> URL {
    if pathOrUri.hasPrefix("file://") {
      let withoutScheme: String
      if pathOrUri.hasPrefix("file://localhost/") {
        withoutScheme = String(pathOrUri.dropFirst("file://localhost".count))
      } else {
        withoutScheme = String(pathOrUri.dropFirst("file://".count))
      }
      let decoded = withoutScheme.removingPercentEncoding ?? withoutScheme
      if let url = URL(string: pathOrUri), url.isFileURL {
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
    return URL(fileURLWithPath: pathOrUri)
  }

  private func fileErrorCode(for error: Error) -> String {
    let nsError = error as NSError
    if nsError.domain == NSCocoaErrorDomain &&
        (nsError.code == NSFileReadNoPermissionError || nsError.code == NSFileWriteNoPermissionError) {
      return "EACCES"
    }
    if nsError.domain == NSPOSIXErrorDomain &&
        (nsError.code == Int(EACCES) || nsError.code == Int(EPERM)) {
      return "EACCES"
    }
    return "EIO"
  }

  private func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
    let window = scenes
      .flatMap { $0.windows }
      .first { $0.isKeyWindow }
      ?? scenes.first?.windows.first
    var current = window?.rootViewController
    while let presented = current?.presentedViewController {
      current = presented
    }
    return current
  }

  private func contentTypes(for mimeType: String) -> [UTType] {
    let lowered = mimeType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    switch lowered {
    case "application/zip", "application/x-zip-compressed":
      return [.zip]
    case "application/epub+zip", "application/epub":
      return [UTType(filenameExtension: "epub") ?? .data, .zip]
    case "text/plain":
      return [.plainText]
    case "text/css":
      return [UTType(filenameExtension: "css") ?? .plainText]
    case "application/javascript", "text/javascript":
      return [UTType(filenameExtension: "js") ?? .plainText]
    case "application/json":
      return [.json]
    default:
      if lowered.hasPrefix("image/") {
        return [.image]
      }
      if let byMime = UTType(mimeType: lowered) {
        return [byMime]
      }
      return [.item]
    }
  }

  private func presentPicker(
    types: [UTType],
    asCopy: Bool,
    allowMultiple: Bool = false,
    promise: Promise,
    handler: @escaping ([URL]) throws -> Any?
  ) {
    guard self.activePickerCoordinator == nil else {
      promise.reject("EBUSY", "Another document selection is already active")
      return
    }
    guard let presenter = self.appContext?.utilities?.currentViewController() ?? self.topViewController() else {
      promise.reject("ENOACTIVITY", "No active view controller to present document picker")
      return
    }

    let picker = types == [.folder]
      ? UIDocumentPickerViewController(forOpeningContentTypes: types)
      : UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: asCopy)
    picker.allowsMultipleSelection = allowMultiple
    picker.shouldShowFileExtensions = true
    picker.modalPresentationStyle = .pageSheet

    if let popover = picker.popoverPresentationController {
      popover.sourceView = presenter.view
      popover.sourceRect = CGRect(
        x: presenter.view.bounds.midX,
        y: presenter.view.bounds.midY,
        width: 0,
        height: 0
      )
      popover.permittedArrowDirections = []
    }

    let coordinator = DocumentPickerCoordinator(
      onPick: { [weak self] urls in
        self?.activePickerCoordinator = nil
        guard !urls.isEmpty else {
          promise.reject("ECANCELLED", "Document selection was cancelled")
          return
        }
        for url in urls {
          SecurityScopedBookmarkStore.save(url: url)
        }
        do {
          if urls.count == 1, let firstURL = urls.first {
            let result = try SecurityScopedBookmarkStore.withAccess(to: firstURL) { accessedURL in
              try handler([accessedURL])
            }
            promise.resolve(result)
          } else {
            let result = try handler(urls)
            promise.resolve(result)
          }
        } catch {
          promise.reject("EFILE", error.localizedDescription)
        }
      },
      onCancel: { [weak self] in
        self?.activePickerCoordinator = nil
        promise.reject("ECANCELLED", "Document selection was cancelled")
      }
    )

    self.activePickerCoordinator = coordinator
    picker.delegate = coordinator
    picker.presentationController?.delegate = coordinator
    presenter.present(picker, animated: true)
  }

  public func definition() -> ModuleDefinition {
    Name("NativeFile")

    AsyncFunction("createDocument") { (filename: String, mimeType: String, promise: Promise) in
      _ = mimeType
      let safeName = filename
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .replacingOccurrences(of: "/", with: "_")
      let resolvedName = safeName.isEmpty ? "backup.zip" : safeName

      self.presentPicker(types: [.folder], asCopy: false, promise: promise) { urls in
        guard let folderURL = urls.first else {
          throw NSError(domain: "NativeFile", code: 1, userInfo: [NSLocalizedDescriptionKey: "No folder selected"])
        }
        let fileURL = folderURL.appendingPathComponent(resolvedName)
        if !FileManager.default.fileExists(atPath: fileURL.path) {
          FileManager.default.createFile(atPath: fileURL.path, contents: Data(), attributes: nil)
        }
        return fileURL.absoluteString
      }
    }.runOnQueue(.main)

    AsyncFunction("pickDocument") { (mimeType: String, promise: Promise) in
      let types = self.contentTypes(for: mimeType)
      self.presentPicker(types: types, asCopy: false, promise: promise) { urls in
        urls.first?.absoluteString ?? ""
      }
    }.runOnQueue(.main)

    AsyncFunction("pickDocuments") { (mimeType: String, allowMultiple: Bool, promise: Promise) in
      let types = self.contentTypes(for: mimeType)
      self.presentPicker(types: types, asCopy: false, allowMultiple: allowMultiple, promise: promise) { urls in
        urls.map { url in
          let meta: (size: Double, modifiedAt: Double) = (try? SecurityScopedBookmarkStore.withAccess(to: url) { accessedURL in
            let attrs = try? FileManager.default.attributesOfItem(atPath: accessedURL.path)
            let attrSize = (attrs?[.size] as? NSNumber)?.doubleValue
            let attrModDate = attrs?[.modificationDate] as? Date
            let size: Double
            let modDate: Date?
            if let attrSize, let attrModDate {
              size = attrSize
              modDate = attrModDate
            } else {
              let values = try? accessedURL.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
              size = attrSize ?? values?.fileSize.map(Double.init) ?? 0
              modDate = attrModDate ?? values?.contentModificationDate
            }
            let modifiedAt = (modDate?.timeIntervalSince1970 ?? 0) * 1000.0
            return (size, modifiedAt)
          }) ?? (0, 0)
          return [
            "name": url.lastPathComponent,
            "path": url.standardizedFileURL.path,
            "uri": url.absoluteString,
            "relativePath": url.lastPathComponent,
            "size": meta.size,
            "modifiedAt": meta.modifiedAt
          ]
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("pickDirectory") { (promise: Promise) in
      self.presentPicker(types: [.folder], asCopy: false, promise: promise) { urls in
        guard let folderURL = urls.first else {
          throw NSError(domain: "NativeFile", code: 1, userInfo: [NSLocalizedDescriptionKey: "No folder selected"])
        }
        let name = folderURL.lastPathComponent
        return [
          "uri": folderURL.absoluteString,
          "name": name.isEmpty ? "Selected folder" : name
        ]
      }
    }.runOnQueue(.main)

    AsyncFunction("writeFile") { (path: String, content: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let url = self.resolveURL(from: path)
        do {
          try SecurityScopedBookmarkStore.withAccess(to: url) { targetURL in
            let parent = targetURL.deletingLastPathComponent()
            if !FileManager.default.fileExists(atPath: parent.path) {
              try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
            }
            try content.write(to: targetURL, atomically: true, encoding: .utf8)
          }
          promise.resolve(nil)
        } catch {
          promise.reject(self.fileErrorCode(for: error), "Failed to write '\(path)': \(error.localizedDescription)")
        }
      }
    }

    AsyncFunction("readFile") { (path: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let url = self.resolveURL(from: path)
        do {
          let content = try SecurityScopedBookmarkStore.withAccess(to: url) { targetURL -> String in
            guard FileManager.default.fileExists(atPath: targetURL.path) else {
              throw NSError(domain: "NativeFile", code: 2, userInfo: [NSLocalizedDescriptionKey: "File not found: '\(path)'"])
            }
            return try String(contentsOf: targetURL, encoding: .utf8)
          }
          promise.resolve(content)
        } catch {
          promise.reject("ENOENT", error.localizedDescription)
        }
      }
    }

    Function("readFileSync") { (path: String) -> String? in
      let url = self.resolveURL(from: path)
      return try? SecurityScopedBookmarkStore.withAccess(to: url) { targetURL -> String in
        return try String(contentsOf: targetURL, encoding: .utf8)
      }
    }

    Function("readFileBase64Sync") { (path: String) -> String? in
      let url = self.resolveURL(from: path)
      return try? SecurityScopedBookmarkStore.withAccess(to: url) { targetURL -> String in
        return try Data(contentsOf: targetURL).base64EncodedString()
      }
    }

    AsyncFunction("fileSize") { (path: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let url = self.resolveURL(from: path)
        do {
          let size = try SecurityScopedBookmarkStore.withAccess(to: url) { targetURL -> Double in
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: targetURL.path, isDirectory: &isDir), !isDir.boolValue else {
              throw NSError(domain: "NativeFile", code: 2, userInfo: [NSLocalizedDescriptionKey: "File not found: '\(path)'"])
            }
            let attrs = try FileManager.default.attributesOfItem(atPath: targetURL.path)
            return (attrs[.size] as? NSNumber)?.doubleValue ?? 0
          }
          promise.resolve(size)
        } catch {
          promise.reject("ENOENT", error.localizedDescription)
        }
      }
    }

    AsyncFunction("copyFile") { (sourcePath: String, destPath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourcePath)
        let destURL = self.resolveURL(from: destPath)
        do {
          try SecurityScopedBookmarkStore.withAccess(to: sourceURL) { src in
            try SecurityScopedBookmarkStore.withAccess(to: destURL) { dst in
              let fm = FileManager.default
              guard fm.fileExists(atPath: src.path) else {
                throw NSError(domain: "NativeFile", code: 2, userInfo: [NSLocalizedDescriptionKey: "Source file not found: '\(sourcePath)'"])
              }
              let parent = dst.deletingLastPathComponent()
              if !fm.fileExists(atPath: parent.path) {
                try fm.createDirectory(at: parent, withIntermediateDirectories: true)
              }
              let stagingURL = parent.appendingPathComponent(".\(dst.lastPathComponent).\(UUID().uuidString).tmp")
              defer { try? fm.removeItem(at: stagingURL) }
              try fm.copyItem(at: src, to: stagingURL)
              if fm.fileExists(atPath: dst.path) {
                _ = try fm.replaceItemAt(dst, withItemAt: stagingURL)
              } else {
                try fm.moveItem(at: stagingURL, to: dst)
              }
            }
          }
          promise.resolve(nil)
        } catch {
          promise.reject(self.fileErrorCode(for: error), "Failed to copy '\(sourcePath)' to '\(destPath)': \(error.localizedDescription)")
        }
      }
    }

    AsyncFunction("copyFileToDirectory") { (sourcePath: String, directoryUri: String, fileName: String, mimeType: String, replace: Bool, promise: Promise) in
      _ = mimeType
      DispatchQueue.global(qos: .userInitiated).async {
        guard !fileName.isEmpty,
              fileName != ".",
              fileName != "..",
              !fileName.contains("/"),
              !fileName.contains("\\") else {
          promise.reject("EINVAL", "Invalid destination file name")
          return
        }

        let sourceURL = self.resolveURL(from: sourcePath)
        let directoryURL = self.resolveURL(from: directoryUri)

        do {
          let result = try SecurityScopedBookmarkStore.withAccess(to: sourceURL) { src in
            try SecurityScopedBookmarkStore.withAccess(to: directoryURL) { dir -> [String: Any] in
              let fm = FileManager.default
              var isDir: ObjCBool = false
              guard fm.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue else {
                throw NSError(domain: "NativeFile", code: 2, userInfo: [NSLocalizedDescriptionKey: "Destination directory does not exist"])
              }
              let destinationURL = dir.appendingPathComponent(fileName)
              if fm.fileExists(atPath: destinationURL.path) && !replace {
                throw CocoaError(.fileWriteFileExists)
              }
              let stagingURL = dir.appendingPathComponent(".\(fileName).\(UUID().uuidString).tmp")
              defer { try? fm.removeItem(at: stagingURL) }
              try fm.copyItem(at: src, to: stagingURL)
              let attributes = try fm.attributesOfItem(atPath: stagingURL.path)
              let copiedSize = (attributes[.size] as? NSNumber)?.int64Value ?? 0

              if fm.fileExists(atPath: destinationURL.path) {
                _ = try fm.replaceItemAt(destinationURL, withItemAt: stagingURL)
              } else {
                try fm.moveItem(at: stagingURL, to: destinationURL)
              }
              return ["uri": destinationURL.absoluteString, "size": copiedSize]
            }
          }
          promise.resolve(result)
        } catch {
          promise.reject("ECOPY", error.localizedDescription)
        }
      }
    }

    AsyncFunction("moveFile") { (sourcePath: String, destPath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourcePath)
        let destURL = self.resolveURL(from: destPath)
        do {
          try SecurityScopedBookmarkStore.withAccess(to: sourceURL) { src in
            try SecurityScopedBookmarkStore.withAccess(to: destURL) { dst in
              let fm = FileManager.default
              guard fm.fileExists(atPath: src.path) else {
                throw NSError(domain: "NativeFile", code: 2, userInfo: [NSLocalizedDescriptionKey: "Source file not found: '\(sourcePath)'"])
              }
              let parent = dst.deletingLastPathComponent()
              if !fm.fileExists(atPath: parent.path) {
                try fm.createDirectory(at: parent, withIntermediateDirectories: true)
              }
              if fm.fileExists(atPath: dst.path) {
                let stagingURL = parent.appendingPathComponent(".\(dst.lastPathComponent).\(UUID().uuidString).tmp")
                defer { try? fm.removeItem(at: stagingURL) }
                try fm.copyItem(at: src, to: stagingURL)
                _ = try fm.replaceItemAt(dst, withItemAt: stagingURL)
                try fm.removeItem(at: src)
              } else {
                try fm.moveItem(at: src, to: dst)
              }
            }
          }
          promise.resolve(nil)
        } catch {
          promise.reject(self.fileErrorCode(for: error), "Failed to move '\(sourcePath)' to '\(destPath)': \(error.localizedDescription)")
        }
      }
    }

    AsyncFunction("exists") { (filePath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let url = self.resolveURL(from: filePath)
        let exists = (try? SecurityScopedBookmarkStore.withAccess(to: url) { targetURL in
          FileManager.default.fileExists(atPath: targetURL.path)
        }) ?? false
        promise.resolve(exists)
      }
    }

    AsyncFunction("mkdir") { (filePath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let url = self.resolveURL(from: filePath)
        do {
          try SecurityScopedBookmarkStore.withAccess(to: url) { targetURL in
            var isDir: ObjCBool = false
            let fm = FileManager.default
            if fm.fileExists(atPath: targetURL.path, isDirectory: &isDir) {
              if !isDir.boolValue {
                throw NSError(domain: "NativeFile", code: 17, userInfo: [NSLocalizedDescriptionKey: "A file already exists at the directory path"])
              }
              return
            }
            try fm.createDirectory(at: targetURL, withIntermediateDirectories: true, attributes: nil)
          }
          promise.resolve(nil)
        } catch {
          promise.reject(self.fileErrorCode(for: error), error.localizedDescription)
        }
      }
    }

    AsyncFunction("unlink") { (filePath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let url = self.resolveURL(from: filePath)
        do {
          try SecurityScopedBookmarkStore.withAccess(to: url) { targetURL in
            let fm = FileManager.default
            if fm.fileExists(atPath: targetURL.path) {
              try fm.removeItem(at: targetURL)
            }
          }
          promise.resolve(nil)
        } catch {
          promise.reject(self.fileErrorCode(for: error), error.localizedDescription)
        }
      }
    }

    AsyncFunction("readDir") { (dirPath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let url = self.resolveURL(from: dirPath)
        do {
          let entries = try SecurityScopedBookmarkStore.withAccess(to: url) { targetURL -> [[String: Any]] in
            let fm = FileManager.default
            guard fm.fileExists(atPath: targetURL.path) else {
              throw NSError(domain: "NativeFile", code: 2, userInfo: [NSLocalizedDescriptionKey: "Folder does not exist: '\(dirPath)'"])
            }
            let contents = try fm.contentsOfDirectory(atPath: targetURL.path)
            return contents.map { fileName in
              let childPath = (targetURL.path as NSString).appendingPathComponent(fileName)
              var isDirectory: ObjCBool = false
              fm.fileExists(atPath: childPath, isDirectory: &isDirectory)
              return [
                "name": fileName,
                "path": childPath,
                "isDirectory": isDirectory.boolValue
              ]
            }
          }
          promise.resolve(entries)
        } catch {
          promise.reject("ENOENT", error.localizedDescription)
        }
      }
    }

    AsyncFunction("listDirectoryFiles") { (dirPath: String, extensions: [String], recursive: Bool, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let rootURL = self.resolveURL(from: dirPath)
        let allowed = Set(extensions.map { $0.lowercased() })
        do {
          let items = try SecurityScopedBookmarkStore.withAccess(to: rootURL) { accessedRoot -> [[String: Any]] in
            let fm = FileManager.default
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: accessedRoot.path, isDirectory: &isDir), isDir.boolValue else {
              throw NSError(domain: "NativeFile", code: 2, userInfo: [NSLocalizedDescriptionKey: "Folder does not exist: '\(dirPath)'"])
            }

            var results: [[String: Any]] = []
            let standardizedRoot = accessedRoot.standardizedFileURL
            let rootPath = standardizedRoot.path
            let rootPrefix = rootPath.hasSuffix("/") ? rootPath : rootPath + "/"

            if recursive {
              let keys: [URLResourceKey] = [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]
              guard let enumerator = fm.enumerator(
                at: standardizedRoot,
                includingPropertiesForKeys: keys,
                options: [.skipsHiddenFiles]
              ) else {
                return []
              }
              for case let fileURL as URL in enumerator {
                let values = try? fileURL.resourceValues(forKeys: Set(keys))
                if values?.isDirectory == true {
                  continue
                }
                let ext = fileURL.pathExtension.lowercased()
                if !allowed.isEmpty && !allowed.contains(ext) {
                  continue
                }
                let standardizedFile = fileURL.standardizedFileURL
                let fullPath = standardizedFile.path
                let relPath = fullPath.hasPrefix(rootPrefix)
                  ? String(fullPath.dropFirst(rootPrefix.count))
                  : fileURL.lastPathComponent
                let size = Double(values?.fileSize ?? 0)
                let modifiedAt = (values?.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000.0
                results.append([
                  "name": fileURL.lastPathComponent,
                  "path": fullPath,
                  "uri": standardizedFile.absoluteString,
                  "relativePath": relPath,
                  "size": size,
                  "modifiedAt": modifiedAt
                ])
              }
            } else {
              let children = try fm.contentsOfDirectory(
                at: standardizedRoot,
                includingPropertiesForKeys: [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey],
                options: [.skipsHiddenFiles]
              )
              for fileURL in children {
                let values = try? fileURL.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey])
                if values?.isDirectory == true {
                  continue
                }
                let ext = fileURL.pathExtension.lowercased()
                if !allowed.isEmpty && !allowed.contains(ext) {
                  continue
                }
                let standardizedFile = fileURL.standardizedFileURL
                let fullPath = standardizedFile.path
                let size = Double(values?.fileSize ?? 0)
                let modifiedAt = (values?.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000.0
                results.append([
                  "name": fileURL.lastPathComponent,
                  "path": fullPath,
                  "uri": standardizedFile.absoluteString,
                  "relativePath": fileURL.lastPathComponent,
                  "size": size,
                  "modifiedAt": modifiedAt
                ])
              }
            }

            return results.sorted {
              ($0["relativePath"] as? String ?? "") < ($1["relativePath"] as? String ?? "")
            }
          }
          promise.resolve(items)
        } catch {
          promise.reject("EREADDIR", error.localizedDescription)
        }
      }
    }

    AsyncFunction("downloadFile") { (urlString: String, destPath: String, method: String, headers: [String: String], body: String?, promise: Promise) in
      guard let url = URL(string: urlString) else {
        promise.reject("DOWNLOAD_FAILED", "Invalid URL: \(urlString)")
        return
      }

      var request = URLRequest(url: url)
      request.httpMethod = method.isEmpty ? "GET" : method.uppercased()
      for (key, value) in headers {
        request.setValue(value, forHTTPHeaderField: key)
      }
      if let body, request.httpMethod != "GET" && request.httpMethod != "HEAD" {
        request.httpBody = body.data(using: .utf8)
      }

      let destURL = self.resolveURL(from: destPath)
      let task = URLSession.shared.downloadTask(with: request) { tempURL, response, error in
        if let error {
          promise.reject("DOWNLOAD_FAILED", error.localizedDescription)
          return
        }
        guard let httpResponse = response as? HTTPURLResponse else {
          promise.reject("DOWNLOAD_FAILED", "Invalid HTTP response")
          return
        }
        guard (200...299).contains(httpResponse.statusCode), let tempURL else {
          promise.reject("DOWNLOAD_FAILED", "Failed to download: \(httpResponse.statusCode)")
          return
        }
        do {
          try SecurityScopedBookmarkStore.withAccess(to: destURL) { targetURL in
            let fm = FileManager.default
            let parent = targetURL.deletingLastPathComponent()
            if !fm.fileExists(atPath: parent.path) {
              try fm.createDirectory(at: parent, withIntermediateDirectories: true)
            }
            if fm.fileExists(atPath: targetURL.path) {
              try fm.removeItem(at: targetURL)
            }
            try fm.moveItem(at: tempURL, to: targetURL)
          }
          promise.resolve(nil)
        } catch {
          promise.reject("DOWNLOAD_FAILED", error.localizedDescription)
        }
      }
      task.resume()
    }

    Constant("DocumentDirectoryPath") {
      let paths = NSSearchPathForDirectoriesInDomains(.documentDirectory, .userDomainMask, true)
      return paths.first ?? ""
    }

    Constant("ExternalDirectoryPath") {
      let paths = NSSearchPathForDirectoriesInDomains(.documentDirectory, .userDomainMask, true)
      return paths.first ?? ""
    }

    Constant("ExternalCachesDirectoryPath") {
      let paths = NSSearchPathForDirectoriesInDomains(.cachesDirectory, .userDomainMask, true)
      return paths.first ?? ""
    }

    Constant("BundleResourcePath") {
      Bundle.main.bundlePath
    }

    Constant("AppContainerPath") {
      NSHomeDirectory()
    }
  }
}

import ExpoModulesCore
import Foundation
import ZIPFoundation

private enum ZipBookmarkStore {
  static let defaultsKey = "lnreader.securityScopedBookmarks"
  private static let lock = NSLock()

  static func acquireAccess(for url: URL) -> (() -> Void) {
    let targetPath = url.standardizedFileURL.path
    var matchedKey: String?
    var matchedData: Data?

    lock.lock()
    let dict = UserDefaults.standard.dictionary(forKey: defaultsKey) as? [String: Data] ?? [:]
    for (key, data) in dict {
      let normalizedKey = key.hasSuffix("/") ? String(key.dropLast()) : key
      if targetPath == normalizedKey || targetPath.hasPrefix(normalizedKey + "/") {
        if matchedKey == nil || normalizedKey.count > matchedKey!.count {
          matchedKey = key
          matchedData = data
        }
      }
    }
    lock.unlock()

    var bookmarkedURL: URL?
    if let data = matchedData {
      var isStale = false
      bookmarkedURL = try? URL(
        resolvingBookmarkData: data,
        options: [],
        relativeTo: nil,
        bookmarkDataIsStale: &isStale
      )
    }

    let didStartBookmark = bookmarkedURL?.startAccessingSecurityScopedResource() ?? false
    let didStartDirect = url.startAccessingSecurityScopedResource()

    return {
      if didStartDirect {
        url.stopAccessingSecurityScopedResource()
      }
      if didStartBookmark {
        bookmarkedURL?.stopAccessingSecurityScopedResource()
      }
    }
  }
}

private final class IndexedArchive {
  let archive: Archive
  let files: [String: Entry]
  let directories: [String: [String]]
  let releaseAccess: () -> Void

  init(archive: Archive, files: [String: Entry], directories: [String: [String]], releaseAccess: @escaping () -> Void) {
    self.archive = archive
    self.files = files
    self.directories = directories
    self.releaseAccess = releaseAccess
  }

  deinit {
    releaseAccess()
  }
}

public class NativeZipArchiveModule: Module {
  private static let maxEntryBytes = 1024 * 1024
  private static let maxArchiveFileBytes = 16 * 1024 * 1024

  private let archiveLock = NSLock()
  private var openArchives: [Int: IndexedArchive] = [:]
  private var nextArchiveHandle = 0

  private func resolveURL(from pathOrUri: String) -> URL {
    if pathOrUri.hasPrefix("file://") {
      if let url = URL(string: pathOrUri), url.isFileURL {
        return url
      }
      let stripped = String(pathOrUri.dropFirst("file://".count))
      let decoded = stripped.removingPercentEncoding ?? stripped
      return URL(fileURLWithPath: decoded)
    }
    return URL(fileURLWithPath: pathOrUri)
  }

  private func relativeEntryPath(_ entryName: String) throws -> String {
    var parts: [String] = []
    for rawPart in entryName.split(separator: "/", omittingEmptySubsequences: false) {
      let part = String(rawPart)
      if part.isEmpty || part == "." {
        continue
      }
      if part == ".." {
        guard !parts.isEmpty else {
          throw NSError(
            domain: "NativeZipArchive",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: "ZIP entry is outside destination directory: \(entryName)"]
          )
        }
        parts.removeLast()
      } else {
        parts.append(part)
      }
    }
    return parts.joined(separator: "/")
  }

  private func resolveDestinationFile(destinationDir: URL, entryName: String) throws -> URL {
    let rel = try relativeEntryPath(entryName)
    guard !rel.isEmpty else {
      throw NSError(domain: "NativeZipArchive", code: 2, userInfo: [NSLocalizedDescriptionKey: "Empty ZIP entry path"])
    }
    let canonicalRoot = destinationDir.standardizedFileURL.path
    let outputURL = destinationDir.appendingPathComponent(rel).standardizedFileURL
    let rootPrefix = canonicalRoot.hasSuffix("/") ? canonicalRoot : canonicalRoot + "/"
    guard outputURL.path.hasPrefix(rootPrefix) else {
      throw NSError(
        domain: "NativeZipArchive",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "ZIP entry escapes destination: \(entryName)"]
      )
    }
    return outputURL
  }

  private func readEntryData(archive: Archive, entry: Entry, maxBytes: Int) throws -> Data {
    if entry.uncompressedSize > UInt64(maxBytes) {
      throw NSError(domain: "NativeZipArchive", code: 3, userInfo: [NSLocalizedDescriptionKey: "Entry is too large"])
    }
    var data = Data()
    _ = try archive.extract(entry, skipCRC32: false) { chunk in
      if data.count + chunk.count > maxBytes {
        throw NSError(domain: "NativeZipArchive", code: 3, userInfo: [NSLocalizedDescriptionKey: "Entry is too large"])
      }
      data.append(chunk)
    }
    return data
  }

  private func indexArchive(url: URL, releaseAccess: @escaping () -> Void) throws -> IndexedArchive {
    let archive = try Archive(url: url, accessMode: .read)
    var files: [String: Entry] = [:]
    var directories: [String: Set<String>] = [:]

    for entry in archive where entry.type == .file {
      let path = try relativeEntryPath(entry.path)
      if path.isEmpty { continue }
      files[path] = entry

      var child = path
      while let slashIndex = child.lastIndex(of: "/") {
        let parent = String(child[..<slashIndex])
        directories[parent, default: []].insert(child)
        child = parent
      }
      directories["", default: []].insert(child)
    }

    let sortedDirs = directories.mapValues { Array($0).sorted() }
    return IndexedArchive(
      archive: archive,
      files: files,
      directories: sortedDirs,
      releaseAccess: releaseAccess
    )
  }

  private func getArchive(_ handle: Int) throws -> IndexedArchive {
    archiveLock.lock()
    defer { archiveLock.unlock() }
    guard let archive = openArchives[handle] else {
      throw NSError(domain: "NativeZipArchive", code: 4, userInfo: [NSLocalizedDescriptionKey: "Archive is not open"])
    }
    return archive
  }

  private func performUnzip(sourceURL: URL, destURL: URL) throws {
    let fm = FileManager.default
    if !fm.fileExists(atPath: destURL.path) {
      try fm.createDirectory(at: destURL, withIntermediateDirectories: true)
    }
    let archive = try Archive(url: sourceURL, accessMode: .read)
    for entry in archive where entry.type == .file {
      let targetURL = try resolveDestinationFile(destinationDir: destURL, entryName: entry.path)
      let parent = targetURL.deletingLastPathComponent()
      if !fm.fileExists(atPath: parent.path) {
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
      }
      if fm.fileExists(atPath: targetURL.path) {
        try fm.removeItem(at: targetURL)
      }
      _ = try archive.extract(entry, to: targetURL)
    }
  }

  private func performZip(sourceDirURL: URL, zipURL: URL) throws {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: sourceDirURL.path, isDirectory: &isDir), isDir.boolValue else {
      throw NSError(domain: "NativeZipArchive", code: 2, userInfo: [NSLocalizedDescriptionKey: "Source directory does not exist"])
    }
    let parent = zipURL.deletingLastPathComponent()
    if !fm.fileExists(atPath: parent.path) {
      try fm.createDirectory(at: parent, withIntermediateDirectories: true)
    }
    if fm.fileExists(atPath: zipURL.path) {
      try fm.removeItem(at: zipURL)
    }

    let archive = try Archive(url: zipURL, accessMode: .create)
    let basePath = sourceDirURL.standardizedFileURL.path
    let basePrefix = basePath.hasSuffix("/") ? basePath : basePath + "/"

    guard let enumerator = fm.enumerator(at: sourceDirURL, includingPropertiesForKeys: [.isDirectoryKey]) else {
      return
    }
    for case let fileURL as URL in enumerator {
      let values = try? fileURL.resourceValues(forKeys: [.isDirectoryKey])
      if values?.isDirectory == true {
        continue
      }
      let fullPath = fileURL.standardizedFileURL.path
      let relPath = fullPath.hasPrefix(basePrefix)
        ? String(fullPath.dropFirst(basePrefix.count))
        : fileURL.lastPathComponent
      try archive.addEntry(
        with: relPath,
        fileURL: fileURL,
        compressionMethod: .deflate
      )
    }
  }

  public func definition() -> ModuleDefinition {
    Name("NativeZipArchive")

    AsyncFunction("unzip") { (sourceFilePath: String, distDirPath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourceFilePath)
        let destURL = self.resolveURL(from: distDirPath)
        let releaseSource = ZipBookmarkStore.acquireAccess(for: sourceURL)
        let releaseDest = ZipBookmarkStore.acquireAccess(for: destURL)
        defer {
          releaseDest()
          releaseSource()
        }
        do {
          try self.performUnzip(sourceURL: sourceURL, destURL: destURL)
          promise.resolve(nil)
        } catch {
          promise.reject("UNZIP_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("readEntry") { (sourcePath: String, entryName: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourcePath)
        let release = ZipBookmarkStore.acquireAccess(for: sourceURL)
        defer { release() }
        do {
          let archive = try Archive(url: sourceURL, accessMode: .read)
          let normalized = try self.relativeEntryPath(entryName)
          guard let entry = archive[entryName] ?? archive[normalized] else {
            promise.resolve(nil)
            return
          }
          let data = try self.readEntryData(archive: archive, entry: entry, maxBytes: Self.maxEntryBytes)
          promise.resolve(String(data: data, encoding: .utf8) ?? "")
        } catch {
          promise.reject("READ_ENTRY_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("openArchive") { (sourcePath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourcePath)
        let release = ZipBookmarkStore.acquireAccess(for: sourceURL)
        do {
          let indexed = try self.indexArchive(url: sourceURL, releaseAccess: release)
          self.archiveLock.lock()
          self.nextArchiveHandle += 1
          let handle = self.nextArchiveHandle
          self.openArchives[handle] = indexed
          self.archiveLock.unlock()
          promise.resolve(handle)
        } catch {
          release()
          promise.reject("OPEN_ARCHIVE_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("closeArchive") { (handle: Int, promise: Promise) in
      self.archiveLock.lock()
      _ = self.openArchives.removeValue(forKey: handle)
      self.archiveLock.unlock()
      promise.resolve(nil)
    }

    AsyncFunction("archiveEntryExists") { (handle: Int, path: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let indexed = try self.getArchive(handle)
          let rel = try self.relativeEntryPath(path)
          promise.resolve(indexed.files[rel] != nil || indexed.directories[rel] != nil)
        } catch {
          promise.reject("READ_ARCHIVE_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("archiveEntrySize") { (handle: Int, path: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let indexed = try self.getArchive(handle)
          let rel = try self.relativeEntryPath(path)
          guard let entry = indexed.files[rel] else {
            promise.reject("ENOENT", "No archive entry: \(path)")
            return
          }
          promise.resolve(Double(entry.uncompressedSize))
        } catch {
          promise.reject("READ_ARCHIVE_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("readArchiveDir") { (handle: Int, path: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let indexed = try self.getArchive(handle)
          let rel = try self.relativeEntryPath(path)
          guard let children = indexed.directories[rel] else {
            promise.reject("ENOENT", "No archive folder: \(path)")
            return
          }
          let items: [[String: Any]] = children.map { child in
            let name = child.split(separator: "/").last.map(String.init) ?? child
            return [
              "name": name,
              "path": child,
              "isDirectory": indexed.directories[child] != nil
            ]
          }
          promise.resolve(items)
        } catch {
          promise.reject("READ_ARCHIVE_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("readArchiveFile") { (handle: Int, path: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let indexed = try self.getArchive(handle)
          let rel = try self.relativeEntryPath(path)
          guard let entry = indexed.files[rel] else {
            promise.reject("ENOENT", "No archive entry: \(path)")
            return
          }
          let data = try self.readEntryData(archive: indexed.archive, entry: entry, maxBytes: Self.maxArchiveFileBytes)
          promise.resolve(String(data: data, encoding: .utf8) ?? "")
        } catch {
          promise.reject("READ_ARCHIVE_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("extractArchiveFile") { (handle: Int, path: String, destPath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let destURL = self.resolveURL(from: destPath)
        let releaseDest = ZipBookmarkStore.acquireAccess(for: destURL)
        defer { releaseDest() }
        do {
          let indexed = try self.getArchive(handle)
          let rel = try self.relativeEntryPath(path)
          guard let entry = indexed.files[rel] else {
            promise.reject("ENOENT", "No archive entry: \(path)")
            return
          }
          let fm = FileManager.default
          let parent = destURL.deletingLastPathComponent()
          if !fm.fileExists(atPath: parent.path) {
            try fm.createDirectory(at: parent, withIntermediateDirectories: true)
          }
          if fm.fileExists(atPath: destURL.path) {
            try fm.removeItem(at: destURL)
          }
          _ = try indexed.archive.extract(entry, to: destURL)
          promise.resolve(nil)
        } catch {
          promise.reject("EXTRACT_ARCHIVE_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("zip") { (sourceDirPath: String, zipFilePath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourceDirPath)
        let zipURL = self.resolveURL(from: zipFilePath)
        let releaseSource = ZipBookmarkStore.acquireAccess(for: sourceURL)
        let releaseZip = ZipBookmarkStore.acquireAccess(for: zipURL)
        defer {
          releaseZip()
          releaseSource()
        }
        do {
          try self.performZip(sourceDirURL: sourceURL, zipURL: zipURL)
          promise.resolve(nil)
        } catch {
          promise.reject("ZIP_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("remoteUnzip") { (distDirPath: String, urlString: String, headers: [String: String], promise: Promise) in
      guard let url = URL(string: urlString) else {
        promise.reject("REMOTE_UNZIP_FAILED", "Invalid URL: \(urlString)")
        return
      }
      var request = URLRequest(url: url)
      request.httpMethod = "GET"
      for (key, value) in headers {
        request.setValue(value, forHTTPHeaderField: key)
      }
      let destURL = self.resolveURL(from: distDirPath)
      let task = URLSession.shared.downloadTask(with: request) { tempURL, response, error in
        if let error {
          promise.reject("REMOTE_UNZIP_FAILED", error.localizedDescription)
          return
        }
        guard let httpResponse = response as? HTTPURLResponse,
              (200...299).contains(httpResponse.statusCode),
              let tempURL else {
          let code = (response as? HTTPURLResponse)?.statusCode ?? -1
          promise.reject("REMOTE_UNZIP_FAILED", "Network request failed (\(code))")
          return
        }
        let releaseDest = ZipBookmarkStore.acquireAccess(for: destURL)
        defer { releaseDest() }
        do {
          try self.performUnzip(sourceURL: tempURL, destURL: destURL)
          promise.resolve("")
        } catch {
          promise.reject("REMOTE_UNZIP_FAILED", error.localizedDescription)
        }
      }
      task.resume()
    }

    AsyncFunction("remoteZip") { (sourceDirPath: String, urlString: String, headers: [String: String], promise: Promise) in
      guard let url = URL(string: urlString) else {
        promise.reject("REMOTE_ZIP_FAILED", "Invalid URL: \(urlString)")
        return
      }
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourceDirPath)
        let tempZipURL = FileManager.default.temporaryDirectory
          .appendingPathComponent("remote-zip-\(UUID().uuidString).zip")
        let releaseSource = ZipBookmarkStore.acquireAccess(for: sourceURL)
        do {
          try self.performZip(sourceDirURL: sourceURL, zipURL: tempZipURL)
          releaseSource()
        } catch {
          releaseSource()
          try? FileManager.default.removeItem(at: tempZipURL)
          promise.reject("REMOTE_ZIP_FAILED", error.localizedDescription)
          return
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        for (key, value) in headers {
          request.setValue(value, forHTTPHeaderField: key)
        }

        let task = URLSession.shared.uploadTask(with: request, fromFile: tempZipURL) { data, response, error in
          try? FileManager.default.removeItem(at: tempZipURL)
          if let error {
            promise.reject("REMOTE_ZIP_FAILED", error.localizedDescription)
            return
          }
          guard let httpResponse = response as? HTTPURLResponse,
                (200...299).contains(httpResponse.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? -1
            promise.reject("REMOTE_ZIP_FAILED", "Network request failed (\(code))")
            return
          }
          let body = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
          promise.resolve(body)
        }
        task.resume()
      }
    }
  }
}

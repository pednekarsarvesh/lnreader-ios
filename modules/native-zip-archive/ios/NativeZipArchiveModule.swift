import ExpoModulesCore
import Foundation
import ZIPFoundation

private enum ZipBookmarkStore {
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

  static func acquireAccess(for url: URL) -> (() -> Void) {
    let rawTarget = url.standardizedFileURL.path
    let dict = loadBookmarks()
    var match = findMatch(in: dict, for: rawTarget)
    if match == nil && !dict.isEmpty {
      let canonicalTarget = url.resolvingSymlinksInPath().standardizedFileURL.path
      if canonicalTarget != rawTarget {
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

private struct EntryTooLargeError: Error {}

private final class IndexedArchive {
  private let ioLock = NSLock()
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

  // ZIPFoundation's Archive shares a single FILE* cursor across extract calls,
  // so concurrent reads/extractions on the same handle must be serialized.
  func withLockedArchive<T>(_ work: (Archive) throws -> T) rethrows -> T {
    ioLock.lock()
    defer { ioLock.unlock() }
    return try work(archive)
  }

  deinit {
    releaseAccess()
  }
}

public class NativeZipArchiveModule: Module {
  private static let maxEntryBytes = 1024 * 1024
  private static let maxArchiveFileBytes = 64 * 1024 * 1024

  private let archiveLock = NSLock()
  private var openArchives: [Int: IndexedArchive] = [:]
  private var nextArchiveHandle = 0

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
    if let parsed = URL(string: pathOrUri), let scheme = parsed.scheme, !scheme.isEmpty, scheme.count > 1 {
      return parsed
    }
    return URL(fileURLWithPath: pathOrUri)
  }

  private func relativeEntryPath(_ entryName: String) throws -> String {
    let slashNormalized = entryName.replacingOccurrences(of: "\\", with: "/")
    var parts: [String] = []
    for rawPart in slashNormalized.split(separator: "/", omittingEmptySubsequences: false) {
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
    let canonicalRoot = destinationDir.resolvingSymlinksInPath().standardizedFileURL.path
    let outputURL = destinationDir.appendingPathComponent(rel).resolvingSymlinksInPath().standardizedFileURL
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

  private static let encodingDeclarationPatterns: [NSRegularExpression] = [
    #"^\s*<\?xml\b[^?>]*\bencoding\s*=\s*["']([^"']+)["']"#,
    #"<meta\b[^>]*\bcharset\s*=\s*["']?([A-Za-z0-9._-]+)["']?"#,
    #"^\s*@charset\s+["']([^"']+)["']"#,
  ].compactMap { pattern in
    try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
  }

  private func stringEncoding(fromIANACharSet charsetName: String) -> String.Encoding? {
    let trimmed = charsetName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let cfEncoding = CFStringConvertIANACharSetNameToEncoding(trimmed as CFString)
    guard cfEncoding != kCFStringEncodingInvalidId else { return nil }
    let nsEncoding = CFStringConvertEncodingToNSStringEncoding(cfEncoding)
    guard nsEncoding != UInt(kCFStringEncodingInvalidId) else { return nil }
    return String.Encoding(rawValue: nsEncoding)
  }

  private func decodeTextData(_ data: Data) -> String {
    guard !data.isEmpty else { return "" }

    let prefix = Array(data.prefix(4))
    if prefix.count >= 4 {
      if prefix[0] == 0xFF && prefix[1] == 0xFE && prefix[2] == 0x00 && prefix[3] == 0x00 {
        if let decoded = String(data: data.dropFirst(4), encoding: .utf32LittleEndian) {
          return decoded
        }
      }
      if prefix[0] == 0x00 && prefix[1] == 0x00 && prefix[2] == 0xFE && prefix[3] == 0xFF {
        if let decoded = String(data: data.dropFirst(4), encoding: .utf32BigEndian) {
          return decoded
        }
      }
    }
    if prefix.count >= 3 && prefix[0] == 0xEF && prefix[1] == 0xBB && prefix[2] == 0xBF {
      return String(decoding: data.dropFirst(3), as: UTF8.self)
    }
    if prefix.count >= 2 {
      if prefix[0] == 0xFF && prefix[1] == 0xFE {
        if let decoded = String(data: data.dropFirst(2), encoding: .utf16LittleEndian) {
          return decoded
        }
      }
      if prefix[0] == 0xFE && prefix[1] == 0xFF {
        if let decoded = String(data: data.dropFirst(2), encoding: .utf16BigEndian) {
          return decoded
        }
      }
    }

    if let header = String(data: data.prefix(1024), encoding: .isoLatin1) {
      let range = NSRange(header.startIndex..., in: header)
      for regex in Self.encodingDeclarationPatterns {
        guard let match = regex.firstMatch(in: header, options: [], range: range),
              match.numberOfRanges > 1,
              let charsetRange = Range(match.range(at: 1), in: header) else {
          continue
        }
        let charset = String(header[charsetRange])
        if let encoding = stringEncoding(fromIANACharSet: charset),
           let decoded = String(data: data, encoding: encoding) {
          return decoded
        }
      }
    }

    return String(decoding: data, as: UTF8.self)
  }

  private func readEntryData(archive: Archive, entry: Entry, maxBytes: Int) throws -> Data {
    if entry.uncompressedSize > UInt64(maxBytes) {
      throw EntryTooLargeError()
    }
    var data = Data()
    _ = try archive.extract(entry, skipCRC32: false) { chunk in
      if data.count + chunk.count > maxBytes {
        throw EntryTooLargeError()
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

  private func extractStaged(archive: Archive, entry: Entry, to destURL: URL) throws {
    let fm = FileManager.default
    let parent = destURL.deletingLastPathComponent()
    if !fm.fileExists(atPath: parent.path) {
      try fm.createDirectory(at: parent, withIntermediateDirectories: true)
    }
    let stagingURL = parent.appendingPathComponent(".\(destURL.lastPathComponent).\(UUID().uuidString).tmp")
    defer { try? fm.removeItem(at: stagingURL) }
    _ = try archive.extract(entry, to: stagingURL)
    if fm.fileExists(atPath: destURL.path) {
      _ = try fm.replaceItemAt(destURL, withItemAt: stagingURL)
    } else {
      try fm.moveItem(at: stagingURL, to: destURL)
    }
  }

  private func performUnzip(sourceURL: URL, destURL: URL) throws {
    let fm = FileManager.default
    if !fm.fileExists(atPath: destURL.path) {
      try fm.createDirectory(at: destURL, withIntermediateDirectories: true)
    }
    let archive = try Archive(url: sourceURL, accessMode: .read)
    for entry in archive where entry.type == .file {
      let targetURL = try resolveDestinationFile(destinationDir: destURL, entryName: entry.path)
      try extractStaged(archive: archive, entry: entry, to: targetURL)
    }
  }

  private func performZip(sourceDirURL: URL, zipURL: URL) throws {
    let fm = FileManager.default
    let canonicalSourceDir = sourceDirURL.resolvingSymlinksInPath().standardizedFileURL
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: canonicalSourceDir.path, isDirectory: &isDir), isDir.boolValue else {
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
    let basePath = canonicalSourceDir.path
    let basePrefix = basePath.hasSuffix("/") ? basePath : basePath + "/"

    guard let enumerator = fm.enumerator(at: canonicalSourceDir, includingPropertiesForKeys: [.isDirectoryKey]) else {
      return
    }
    for case let fileURL as URL in enumerator {
      let values = try? fileURL.resourceValues(forKeys: [.isDirectoryKey])
      if values?.isDirectory == true {
        continue
      }
      let fullPath = fileURL.resolvingSymlinksInPath().standardizedFileURL.path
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
          promise.resolve(self.decodeTextData(data))
        } catch is EntryTooLargeError {
          promise.reject("ENTRY_TOO_LARGE", "Entry is too large")
        } catch {
          promise.reject("READ_ENTRY_FAILED", error.localizedDescription)
        }
      }
    }

    AsyncFunction("openArchive") { (sourcePath: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        let sourceURL = self.resolveURL(from: sourcePath)
        guard sourceURL.isFileURL else {
          promise.reject("NOT_SEEKABLE", "Archive source is not a seekable local file")
          return
        }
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
      let removed = self.openArchives.removeValue(forKey: handle)
      self.archiveLock.unlock()
      _ = removed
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
          let data = try indexed.withLockedArchive { archive in
            try self.readEntryData(archive: archive, entry: entry, maxBytes: Self.maxArchiveFileBytes)
          }
          promise.resolve(self.decodeTextData(data))
        } catch is EntryTooLargeError {
          promise.reject("READ_ARCHIVE_FAILED", "Entry is too large")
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
          try indexed.withLockedArchive { archive in
            try self.extractStaged(archive: archive, entry: entry, to: destURL)
          }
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

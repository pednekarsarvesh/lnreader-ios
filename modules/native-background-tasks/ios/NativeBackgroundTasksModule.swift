import ExpoModulesCore
import Foundation
import UIKit

private struct StoredBackgroundTask: Codable {
  let id: String
  let type: String
  let payload: String
  var title: String
  var description: String
  let queueName: String
  var state: String
  var progress: Double?
  var progressText: String?
  var checkpoint: String?
  var attempt: Int
  let createdAt: Double
  var updatedAt: Double
}

private struct ScheduledTaskConfig: Codable {
  var intervalHours: Int
  var title: String
  var description: String
  var directoryUri: String?
  var updatedAt: Double
}

public class NativeBackgroundTasksModule: Module {
  private static let tasksFileName = "lnreader_background_tasks.json"
  private static let libraryUpdateScheduleKey = "lnreader.ios.libraryUpdateSchedule"
  private static let automaticBackupScheduleKey = "lnreader.ios.automaticBackupSchedule"
  private static let terminalStates: Set<String> = ["completed", "failed", "cancelled"]
  private static let terminalRetentionMs: Double = 24 * 60 * 60 * 1000

  private let lock = NSLock()
  private var tasks: [StoredBackgroundTask] = []
  private var loaded = false
  private var bgTaskId: UIBackgroundTaskIdentifier = .invalid

  private var storeURL: URL {
    let fm = FileManager.default
    let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? fm.temporaryDirectory
    if !fm.fileExists(atPath: base.path) {
      try? fm.createDirectory(at: base, withIntermediateDirectories: true)
    }
    return base.appendingPathComponent(Self.tasksFileName)
  }

  private func nowMs() -> Double {
    Date().timeIntervalSince1970 * 1000.0
  }

  private func ensureLoadedLocked() {
    guard !loaded else { return }
    loaded = true
    guard let data = try? Data(contentsOf: storeURL),
          let decoded = try? JSONDecoder().decode([StoredBackgroundTask].self, from: data) else {
      tasks = []
      return
    }
    // Any task that was "running" when the app terminated becomes "queued" on next launch.
    tasks = decoded.map { item in
      var next = item
      if next.state == "running" {
        next.state = "queued"
      }
      return next
    }
    persistLocked()
  }

  private func persistLocked() {
    guard let data = try? JSONEncoder().encode(tasks) else { return }
    try? data.write(to: storeURL, options: .atomic)
  }

  private func pruneTerminalLocked() {
    let cutoff = nowMs() - Self.terminalRetentionMs
    tasks.removeAll { Self.terminalStates.contains($0.state) && $0.updatedAt < cutoff }
  }

  private func updateBackgroundAssertionLocked() {
    let hasActive = tasks.contains { $0.state == "running" || $0.state == "queued" }
    DispatchQueue.main.async {
      if hasActive && self.bgTaskId == .invalid {
        self.bgTaskId = UIApplication.shared.beginBackgroundTask(withName: "LNReaderBackgroundTasks") { [weak self] in
          guard let self else { return }
          if self.bgTaskId != .invalid {
            UIApplication.shared.endBackgroundTask(self.bgTaskId)
            self.bgTaskId = .invalid
          }
        }
      } else if !hasActive && self.bgTaskId != .invalid {
        UIApplication.shared.endBackgroundTask(self.bgTaskId)
        self.bgTaskId = .invalid
      }
    }
  }

  private func dispatchNextQueuedTaskLocked() -> StoredBackgroundTask? {
    let runningQueues = Set(tasks.filter { $0.state == "running" }.map(\.queueName))
    guard let idx = tasks.firstIndex(where: { $0.state == "queued" && !runningQueues.contains($0.queueName) }) else {
      updateBackgroundAssertionLocked()
      return nil
    }
    tasks[idx].state = "running"
    tasks[idx].attempt += 1
    tasks[idx].updatedAt = nowMs()
    let started = tasks[idx]
    persistLocked()
    updateBackgroundAssertionLocked()
    return started
  }

  private func emitExecute(_ task: StoredBackgroundTask) {
    var payload: [String: Any] = [
      "taskId": task.id,
      "payload": task.payload
    ]
    if let checkpoint = task.checkpoint {
      payload["checkpoint"] = checkpoint
    }
    DispatchQueue.main.async {
      self.sendEvent("LNReaderExecuteTask", payload)
    }
  }

  private func toSummary(_ task: StoredBackgroundTask) -> [String: Any] {
    var dict: [String: Any] = [
      "id": task.id,
      "type": task.type,
      "title": task.title,
      "description": task.description,
      "state": task.state,
      "attempt": task.attempt,
      "createdAt": task.createdAt,
      "updatedAt": task.updatedAt
    ]
    if let progress = task.progress {
      dict["progress"] = progress
    }
    if let progressText = task.progressText {
      dict["progressText"] = progressText
    }
    return dict
  }

  private func toRecord(_ task: StoredBackgroundTask) -> [String: Any] {
    var dict = toSummary(task)
    dict["payload"] = task.payload
    if let checkpoint = task.checkpoint {
      dict["checkpoint"] = checkpoint
    }
    return dict
  }

  public func definition() -> ModuleDefinition {
    Name("NativeBackgroundTasks")

    Events("LNReaderExecuteTask", "LNReaderTaskInterrupted")

    AsyncFunction("getTasks") { () -> [[String: Any]] in
      self.lock.lock()
      defer { self.lock.unlock() }
      self.ensureLoadedLocked()
      self.pruneTerminalLocked()
      self.persistLocked()
      return self.tasks
        .filter { !Self.terminalStates.contains($0.state) }
        .map(self.toSummary)
    }

    AsyncFunction("getTask") { (taskId: String) -> [String: Any]? in
      self.lock.lock()
      defer { self.lock.unlock() }
      self.ensureLoadedLocked()
      guard let task = self.tasks.first(where: { $0.id == taskId }) else {
        return nil
      }
      return self.toRecord(task)
    }

    AsyncFunction("enqueue") { (type: String, payload: String, title: String, description: String, allowsDuplicates: Bool, queueName: String) -> String in
      self.lock.lock()
      self.ensureLoadedLocked()
      if !allowsDuplicates, let existing = self.tasks.first(where: { $0.type == type && ($0.state == "queued" || $0.state == "running") }) {
        let existingId = existing.id
        self.lock.unlock()
        return existingId
      }

      let now = self.nowMs()
      let task = StoredBackgroundTask(
        id: UUID().uuidString,
        type: type,
        payload: payload,
        title: title,
        description: description,
        queueName: queueName,
        state: "queued",
        progress: nil,
        progressText: nil,
        checkpoint: nil,
        attempt: 0,
        createdAt: now,
        updatedAt: now
      )
      self.tasks.append(task)
      self.persistLocked()
      let toRun = self.dispatchNextQueuedTaskLocked()
      self.lock.unlock()

      if let toRun {
        self.emitExecute(toRun)
      }
      return task.id
    }

    AsyncFunction("pumpQueue") { () -> Void in
      var toStart: [StoredBackgroundTask] = []
      self.lock.lock()
      self.ensureLoadedLocked()
      while let next = self.dispatchNextQueuedTaskLocked() {
        toStart.append(next)
      }
      self.lock.unlock()
      for task in toStart {
        self.emitExecute(task)
      }
    }

    AsyncFunction("pause") { (taskId: String) in
      var wasRunning = false
      self.lock.lock()
      self.ensureLoadedLocked()
      if let idx = self.tasks.firstIndex(where: { $0.id == taskId }) {
        wasRunning = self.tasks[idx].state == "running"
        self.tasks[idx].state = "paused"
        self.tasks[idx].updatedAt = self.nowMs()
        self.persistLocked()
      }
      self.updateBackgroundAssertionLocked()
      self.lock.unlock()
      if wasRunning {
        DispatchQueue.main.async {
          self.sendEvent("LNReaderTaskInterrupted", ["taskId": taskId, "action": "pause"])
        }
      }
    }

    AsyncFunction("resume") { (taskId: String) in
      self.lock.lock()
      self.ensureLoadedLocked()
      guard let idx = self.tasks.firstIndex(where: { $0.id == taskId }) else {
        self.lock.unlock()
        throw NSError(domain: "NativeBackgroundTasks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Unknown background task: \(taskId)"])
      }
      if self.tasks[idx].state == "paused" {
        self.tasks[idx].state = "queued"
        self.tasks[idx].updatedAt = self.nowMs()
        self.persistLocked()
      }
      let next = self.dispatchNextQueuedTaskLocked()
      self.lock.unlock()
      if let next {
        self.emitExecute(next)
      }
    }

    AsyncFunction("cancel") { (taskId: String) in
      var wasRunning = false
      self.lock.lock()
      self.ensureLoadedLocked()
      if let idx = self.tasks.firstIndex(where: { $0.id == taskId }) {
        wasRunning = self.tasks[idx].state == "running"
        self.tasks[idx].state = "cancelled"
        self.tasks[idx].updatedAt = self.nowMs()
        self.persistLocked()
      }
      let next = self.dispatchNextQueuedTaskLocked()
      self.lock.unlock()
      if wasRunning {
        DispatchQueue.main.async {
          self.sendEvent("LNReaderTaskInterrupted", ["taskId": taskId, "action": "cancel"])
        }
      }
      if let next {
        self.emitExecute(next)
      }
    }

    AsyncFunction("updateProgress") { (taskId: String, progress: Double, progressText: String) in
      self.lock.lock()
      self.ensureLoadedLocked()
      if let idx = self.tasks.firstIndex(where: { $0.id == taskId }) {
        self.tasks[idx].progress = progress < 0 ? nil : progress
        self.tasks[idx].progressText = progressText.isEmpty ? nil : progressText
        self.tasks[idx].updatedAt = self.nowMs()
        self.persistLocked()
      }
      self.lock.unlock()
    }

    AsyncFunction("updateCheckpoint") { (taskId: String, checkpoint: String) in
      self.lock.lock()
      self.ensureLoadedLocked()
      if let idx = self.tasks.firstIndex(where: { $0.id == taskId }) {
        self.tasks[idx].checkpoint = checkpoint
        self.tasks[idx].updatedAt = self.nowMs()
        self.persistLocked()
      }
      self.lock.unlock()
    }

    AsyncFunction("postWarning") { (taskId: String, title: String, message: String) in
      _ = taskId
      _ = title
      _ = message
      // Warnings are non-fatal notifications on Android; on iOS JS handles alerts/toasts in-app.
    }

    AsyncFunction("complete") { (taskId: String, completionText: String) in
      self.lock.lock()
      self.ensureLoadedLocked()
      if let idx = self.tasks.firstIndex(where: { $0.id == taskId }) {
        if self.tasks[idx].state == "running" || self.tasks[idx].state == "queued" {
          self.tasks[idx].state = "completed"
        }
        self.tasks[idx].checkpoint = nil
        self.tasks[idx].progress = 1
        self.tasks[idx].progressText = completionText
        self.tasks[idx].updatedAt = self.nowMs()
        self.persistLocked()
      }
      let next = self.dispatchNextQueuedTaskLocked()
      self.lock.unlock()
      if let next {
        self.emitExecute(next)
      }
    }

    AsyncFunction("fail") { (taskId: String, error: String, shouldRetry: Bool) in
      _ = shouldRetry
      self.lock.lock()
      self.ensureLoadedLocked()
      if let idx = self.tasks.firstIndex(where: { $0.id == taskId }) {
        if self.tasks[idx].state != "paused" && self.tasks[idx].state != "cancelled" {
          self.tasks[idx].state = "failed"
        }
        self.tasks[idx].progress = nil
        self.tasks[idx].progressText = error
        self.tasks[idx].updatedAt = self.nowMs()
        self.persistLocked()
      }
      let next = self.dispatchNextQueuedTaskLocked()
      self.lock.unlock()
      if let next {
        self.emitExecute(next)
      }
    }

    AsyncFunction("scheduleLibraryUpdates") { (intervalHours: Int, title: String, description: String) in
      let cfg = ScheduledTaskConfig(
        intervalHours: intervalHours,
        title: title,
        description: description,
        directoryUri: nil,
        updatedAt: self.nowMs()
      )
      if let data = try? JSONEncoder().encode(cfg) {
        UserDefaults.standard.set(data, forKey: Self.libraryUpdateScheduleKey)
      }
    }

    AsyncFunction("cancelLibraryUpdates") {
      UserDefaults.standard.removeObject(forKey: Self.libraryUpdateScheduleKey)
    }

    AsyncFunction("scheduleAutomaticBackups") { (intervalHours: Int, title: String, description: String, directoryUri: String) in
      let cfg = ScheduledTaskConfig(
        intervalHours: intervalHours,
        title: title,
        description: description,
        directoryUri: directoryUri.isEmpty ? nil : directoryUri,
        updatedAt: self.nowMs()
      )
      if let data = try? JSONEncoder().encode(cfg) {
        UserDefaults.standard.set(data, forKey: Self.automaticBackupScheduleKey)
      }
    }

    AsyncFunction("cancelAutomaticBackups") {
      UserDefaults.standard.removeObject(forKey: Self.automaticBackupScheduleKey)
    }

    OnDestroy {
      self.lock.lock()
      if self.bgTaskId != .invalid {
        let idToEnd = self.bgTaskId
        self.bgTaskId = .invalid
        DispatchQueue.main.async {
          UIApplication.shared.endBackgroundTask(idToEnd)
        }
      }
      self.lock.unlock()
    }
  }
}

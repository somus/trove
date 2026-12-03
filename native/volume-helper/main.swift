// volume-helper: volume identity and mount events for trove (macOS).
//   volume-helper info <path>...   -> one JSON object per path
//   volume-helper list             -> one JSON object per mounted volume
//   volume-helper watch            -> JSON lines {"event":"ready"|"mount"|"unmount"|"willUnmount"|"rename", ...info}
//                                     (rename adds "oldPath", the previous mount point)
import AppKit
import Foundation

func info(_ url: URL) -> [String: Any] {
  let keys: Set<URLResourceKey> = [
    .volumeURLKey, .volumeUUIDStringKey, .volumeNameKey, .volumeIsInternalKey, .volumeIsRemovableKey,
    .volumeIsEjectableKey, .volumeIsLocalKey, .volumeLocalizedFormatDescriptionKey, .volumeTypeNameKey,
    .volumeIsReadOnlyKey, .volumeIsRootFileSystemKey,
  ]
  guard let v = try? url.resourceValues(forKeys: keys) else { return ["path": url.path, "error": "unreadable"] }
  var out: [String: Any] = [
    "path": url.path,
    "volumeUuid": v.volumeUUIDString ?? NSNull(),
    "volumeName": v.volumeName ?? "",
    "mountPoint": v.volume?.path ?? "",
    // volumeIsInternal is nil for network volumes; treat "not known internal" as external.
    "isExternal": !(v.volumeIsInternal ?? false),
    "isRemovable": (v.volumeIsRemovable ?? false) || (v.volumeIsEjectable ?? false),
    "isLocal": v.volumeIsLocal ?? false,
    "isReadOnly": v.volumeIsReadOnly ?? false,
    "fsType": v.volumeTypeName ?? "",
    "format": v.volumeLocalizedFormatDescription ?? "",
  ]
  // statfs gives the BSD device and fs type even when Foundation does not.
  var s = statfs()
  if statfs(url.path, &s) == 0 {
    out["device"] = withUnsafePointer(to: &s.f_mntfromname) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
    if (out["fsType"] as? String ?? "").isEmpty {
      out["fsType"] = withUnsafePointer(to: &s.f_fstypename) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
    }
  }
  return out
}

func emit(_ obj: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "info":
  for p in args.dropFirst(2) { emit(info(URL(fileURLWithPath: p))) }
case "list":
  // Mounted, user-visible volumes (the boot volume included).
  let urls = FileManager.default.mountedVolumeURLs(includingResourceValuesForKeys: nil, options: [.skipHiddenVolumes]) ?? []
  for u in urls { emit(info(u)) }
case "watch":
  setvbuf(stdout, nil, _IONBF, 0)
  // Exit when the parent closes our stdin (normal exit, crash or SIGKILL of the parent).
  FileHandle.standardInput.readabilityHandler = { h in
    if h.availableData.isEmpty { exit(0) }
  }
  let nc = NSWorkspace.shared.notificationCenter
  let pairs: [(NSNotification.Name, String)] = [
    (NSWorkspace.didMountNotification, "mount"),
    (NSWorkspace.didUnmountNotification, "unmount"),
    (NSWorkspace.willUnmountNotification, "willUnmount"),
    (NSWorkspace.didRenameVolumeNotification, "rename"),
  ]
  for (name, event) in pairs {
    nc.addObserver(forName: name, object: nil, queue: .main) { n in
      guard let url = n.userInfo?[NSWorkspace.volumeURLUserInfoKey] as? URL else { return }
      // After unmount the volume is gone, so only the path is reported.
      var obj: [String: Any] = event == "unmount" ? ["path": url.path] : info(url)
      obj["event"] = event
      // A rename moves the mount point (/Volumes/Old -> /Volumes/New); the UUID stays the same.
      if let old = n.userInfo?[NSWorkspace.oldVolumeURLUserInfoKey] as? URL { obj["oldPath"] = old.path }
      emit(obj)
    }
  }
  emit(["event": "ready"])
  RunLoop.main.run()
default:
  FileHandle.standardError.write("usage: volume-helper info <path>... | list | watch\n".data(using: .utf8)!)
  exit(2)
}

// trove-hotkey-helper: global hotkey, menu bar item, folder picker, file icons and
// workspace events for the Trove desktop app.
//
// Protocol: newline-delimited JSON. Events go to stdout, commands come from
// stdin, logs go to stderr. The app spawns this process; when the app dies,
// stdin hits EOF and the helper exits. A process-exit watch on the parent pid
// covers the case where stdin is inherited by something else.
//
// The hotkey uses Carbon RegisterEventHotKey, which needs no Accessibility or
// Input Monitoring permission.
//
// Events:   ready, hotkey, showSearch, showSources, togglePause, toggleLogin, menu, quit,
//           hotkeyRegistered, folderChosen, icon, appActivated, appearance, screen
// Commands: setHotkey, setPaused, setLogin, chooseFolder, icon, simulateHotkey, simulateMenu, screen

import AppKit
import Carbon.HIToolbox
import UniformTypeIdentifiers

setvbuf(stdout, nil, _IOLBF, 0)

func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

/// The words of the menu and the folder chooser, as the app gives them in TROVE_HELPER_WORDS (a JSON object, in the
/// language of the app). The English here is what shows when the helper is run by itself.
let givenWords: [String: String] = {
  guard let json = ProcessInfo.processInfo.environment["TROVE_HELPER_WORDS"]?.data(using: .utf8),
        let words = try? JSONSerialization.jsonObject(with: json) as? [String: String] else { return [:] }
  return words
}()
func word(_ key: String, _ english: String) -> String { givenWords[key] ?? english }

/// The system's icon for files of that extension, written as a PNG into `dir`; nil when it cannot be.
func icon(ext: String, dir: String) -> String? {
  let image = NSWorkspace.shared.icon(for: UTType(filenameExtension: ext) ?? .data)
  // Twice the 40 points of the largest place it is shown, and a little over for a screen of three pixels a point.
  let side = 128
  guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4,
                                      hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
        let ctx = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = ctx
  image.draw(in: NSRect(x: 0, y: 0, width: side, height: side), from: .zero, operation: .copy, fraction: 1)
  NSGraphicsContext.restoreGraphicsState()
  let path = (dir as NSString).appendingPathComponent("\(ext.isEmpty ? "file" : ext).png")
  guard let png = bitmap.representation(using: .png, properties: [:]), (try? png.write(to: URL(fileURLWithPath: path), options: .atomic)) != nil else { return nil }
  return path
}

// trove-hotkey-helper --icons <dir> <ext>...: writes those icons and ends, with their paths on stdout one a line.
if CommandLine.arguments.count > 2, CommandLine.arguments[1] == "--icons" {
  for ext in CommandLine.arguments.dropFirst(3) { print(icon(ext: ext, dir: CommandLine.arguments[2]) ?? "") }
  exit(0)
}

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
    var line = String(data: data, encoding: .utf8)
  else { return }
  line += "\n"
  FileHandle.standardOutput.write(line.data(using: .utf8)!)
}

func log(_ message: String) {
  FileHandle.standardError.write("[hotkey-helper] \(message)\n".data(using: .utf8)!)
}

/// Visible frame of the screen under the mouse, in Cocoa global coordinates.
func mouseScreenFrame() -> [String: Double] {
  let mouse = NSEvent.mouseLocation
  let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
  let f = screen?.visibleFrame ?? .zero
  return ["x": f.origin.x, "y": f.origin.y, "width": f.size.width, "height": f.size.height]
}

func isDarkAppearance() -> Bool {
  UserDefaults.standard.string(forKey: "AppleInterfaceStyle") == "Dark"
}

// MARK: Hotkey

let modifierBits: [String: UInt32] = [
  "cmd": UInt32(cmdKey), "command": UInt32(cmdKey),
  "option": UInt32(optionKey), "alt": UInt32(optionKey),
  "control": UInt32(controlKey), "ctrl": UInt32(controlKey),
  "shift": UInt32(shiftKey),
]

let keyCodes: [String: Int] = [
  "space": kVK_Space, "return": kVK_Return, "tab": kVK_Tab,
  "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E,
  "f": kVK_ANSI_F, "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J,
  "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O,
  "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T,
  "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y,
  "z": kVK_ANSI_Z,
  "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
  "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
  "/": kVK_ANSI_Slash, ".": kVK_ANSI_Period, ",": kVK_ANSI_Comma, ";": kVK_ANSI_Semicolon,
  "'": kVK_ANSI_Quote, "`": kVK_ANSI_Grave, "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal,
  "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "\\": kVK_ANSI_Backslash,
  "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6,
  "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
]

final class Hotkey {
  private var ref: EventHotKeyRef?
  private var handler: EventHandlerRef?
  var onPress: (() -> Void)?

  init() {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    let selfPtr = Unmanaged.passUnretained(self).toOpaque()
    InstallEventHandler(
      GetApplicationEventTarget(),
      { _, _, userData in
        let me = Unmanaged<Hotkey>.fromOpaque(userData!).takeUnretainedValue()
        me.onPress?()
        return noErr
      }, 1, &spec, selfPtr, &handler)
  }

  /// Returns false for an unknown key or when another app already owns the combination.
  func register(key: String, modifiers: [String]) -> Bool {
    if let ref { UnregisterEventHotKey(ref); self.ref = nil }
    guard let code = keyCodes[key.lowercased()] else { return false }
    let mods = modifiers.reduce(UInt32(0)) { $0 | (modifierBits[$1.lowercased()] ?? 0) }
    let id = EventHotKeyID(signature: OSType(0x5452_4F56), id: 1)  // 'TROV'
    let status = RegisterEventHotKey(UInt32(code), mods, id, GetApplicationEventTarget(), 0, &ref)
    if status != noErr { ref = nil }
    return status == noErr
  }
}

// MARK: App

final class Helper: NSObject, NSApplicationDelegate, NSMenuDelegate {
  let hotkey = Hotkey()
  var statusItem: NSStatusItem!
  var pauseItem: NSMenuItem!
  var showItem: NSMenuItem!
  var loginItem: NSMenuItem!
  var parentWatch: DispatchSourceProcess?

  func applicationDidFinishLaunching(_ notification: Notification) {
    hotkey.onPress = { [weak self] in self?.emitShow("hotkey") }
    let key = ProcessInfo.processInfo.environment["TROVE_HOTKEY_KEY"] ?? "space"
    let modifiers = (ProcessInfo.processInfo.environment["TROVE_HOTKEY_MODIFIERS"] ?? "option")
      .split(separator: "+").map(String.init)
    let ok = hotkey.register(key: key, modifiers: modifiers)

    buildStatusItem()
    updateShowShortcut(key: key, modifiers: modifiers, registered: ok)
    emit([
      "type": "ready", "pid": Int(getpid()), "hotkeyRegistered": ok,
      "hotkey": ["key": key, "modifiers": modifiers], "dark": isDarkAppearance(),
      "screen": mouseScreenFrame(),
    ])

    watchParent()
    readCommands()

    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { note in
      let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
      emit([
        "type": "appActivated", "pid": Int(app?.processIdentifier ?? 0),
        "bundleId": app?.bundleIdentifier ?? "",
      ])
    }
    DistributedNotificationCenter.default().addObserver(
      forName: Notification.Name("AppleInterfaceThemeChangedNotification"), object: nil, queue: .main
    ) { _ in emit(["type": "appearance", "dark": isDarkAppearance()]) }
  }

  func emitShow(_ type: String) {
    emit(["type": type, "t": nowMs(), "screen": mouseScreenFrame()])
  }

  // The app icon's cluster of dots in one colour: the large dot is the one that was found, and the others shrink
  // with their distance from it. The drawing is in apps/desktop/scripts/icon.ts.
  func menuBarImage() -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
      // 19 dots hold up only where a point is two pixels or more; a plain screen gets the seven around the centre.
      let sharp = (NSGraphicsContext.current?.cgContext.ctm.a ?? 1) >= 2
      let rings = sharp ? 2 : 1
      let pitch: CGFloat = sharp ? 3.7 : 5.4
      let radii: [CGFloat] = sharp ? [2.1, 1.35, 0.95, 0.7] : [2.9, 1.55, 1.55]
      NSColor.black.setFill()
      for q in -rings...rings {
        for r in -rings...rings where abs(q + r) <= rings {
          let radius = radii[max(abs(q - 1), abs(r + 1), abs(q + r))]
          let x = 9 + pitch * (CGFloat(q) + CGFloat(r) / 2)
          let y = 9 - pitch * 0.866 * CGFloat(r)
          NSBezierPath(ovalIn: NSRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2)).fill()
        }
      }
      return true
    }
    image.isTemplate = true
    image.accessibilityDescription = "Trove"
    return image
  }

  func buildStatusItem() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    if let button = statusItem.button {
      button.image = menuBarImage()
    }
    let menu = NSMenu()
    showItem = NSMenuItem(title: word("showSearch", "Show Search"), action: #selector(showSearch), keyEquivalent: "")
    showItem.target = self
    menu.addItem(showItem)
    let sources = NSMenuItem(title: word("settings", "Settings\u{2026}"), action: #selector(showSources), keyEquivalent: "")
    sources.target = self
    menu.addItem(sources)
    menu.addItem(.separator())
    pauseItem = NSMenuItem(title: word("pause", "Pause Indexing"), action: #selector(togglePause), keyEquivalent: "")
    pauseItem.target = self
    menu.addItem(pauseItem)
    // The app knows whether it starts at login and changes it (setLogin); hidden until it has said so, and where
    // it cannot be: a development run.
    loginItem = NSMenuItem(title: word("startAtLogin", "Start at Login"), action: #selector(toggleLogin), keyEquivalent: "")
    loginItem.target = self
    loginItem.isHidden = true
    menu.addItem(loginItem)
    menu.addItem(.separator())
    let quit = NSMenuItem(title: word("quit", "Quit Trove"), action: #selector(quit), keyEquivalent: "q")
    quit.target = self
    menu.addItem(quit)
    menu.delegate = self
    statusItem.menu = menu
  }

  /// Shows the shortcut next to "Show Search", or nothing when it is not registered.
  func updateShowShortcut(key: String, modifiers: [String], registered: Bool) {
    guard registered else {
      showItem.keyEquivalent = ""
      return
    }
    showItem.keyEquivalent = key.lowercased() == "space" ? " " : key.lowercased()
    var mask: NSEvent.ModifierFlags = []
    for m in modifiers {
      switch m.lowercased() {
      case "cmd", "command": mask.insert(.command)
      case "option", "alt": mask.insert(.option)
      case "control", "ctrl": mask.insert(.control)
      case "shift": mask.insert(.shift)
      default: break
      }
    }
    showItem.keyEquivalentModifierMask = mask
  }

  // Menu actions run inside AppKit's menu-tracking loop. They only emit a line;
  // the app reacts on its own run loop and tells us the new state.
  @objc func showSearch() { emitShow("showSearch") }
  @objc func showSources() { emitShow("showSources") }
  @objc func togglePause() { emit(["type": "togglePause"]) }

  @objc func toggleLogin() { emit(["type": "toggleLogin"]) }
  /// What starts at login may have been changed elsewhere, in Settings or by a command: the app says what is so.
  func menuWillOpen(_ menu: NSMenu) { emit(["type": "menu"]) }

  @objc func quit() {
    emit(["type": "quit"])
    // The parent closes our stdin when it exits; give it a moment, then go anyway.
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { exit(0) }
  }

  func chooseFolder(requestId: Int) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.allowsMultipleSelection = false
    panel.canCreateDirectories = false
    panel.prompt = word("chooseFolder", "Add Folder")
    panel.message = word("chooseFolderMessage", "Choose a folder for Trove to index. Files stay where they are.")
    NSApp.activate(ignoringOtherApps: true)
    let response = panel.runModal()
    let path: Any = response == .OK ? (panel.url?.path ?? NSNull()) : NSNull()
    emit(["type": "folderChosen", "requestId": requestId, "path": path])
  }

  func watchParent() {
    let parent = getppid()
    if parent <= 1 { log("no parent, exiting"); exit(0) }
    let source = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
    source.setEventHandler { log("parent \(parent) exited"); exit(0) }
    source.resume()
    parentWatch = source
  }

  func readCommands() {
    Thread.detachNewThread {
      while let line = readLine() {
        guard let data = line.data(using: .utf8),
          let cmd = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let name = cmd["cmd"] as? String
        else { continue }
        DispatchQueue.main.async { self.handle(name, cmd) }
      }
      log("stdin closed, exiting")
      exit(0)
    }
  }

  func handle(_ name: String, _ cmd: [String: Any]) {
    switch name {
    case "setHotkey":
      let key = cmd["key"] as? String ?? "space"
      let modifiers = cmd["modifiers"] as? [String] ?? ["option"]
      let ok = hotkey.register(key: key, modifiers: modifiers)
      updateShowShortcut(key: key, modifiers: modifiers, registered: ok)
      emit(["type": "hotkeyRegistered", "ok": ok, "key": key, "modifiers": modifiers])
    case "setPaused":
      let paused = cmd["paused"] as? Bool ?? false
      pauseItem.title = paused ? word("resume", "Resume Indexing") : word("pause", "Pause Indexing")
    case "setLogin":
      let on = cmd["on"] as? Bool
      loginItem.isHidden = on == nil
      loginItem.state = on == true ? .on : .off
    case "chooseFolder":
      let requestId = cmd["requestId"] as? Int ?? 0
      // Let the current command loop iteration finish before entering the modal loop.
      DispatchQueue.main.async { self.chooseFolder(requestId: requestId) }
    case "icon":
      emit(["type": "icon", "requestId": cmd["requestId"] as? Int ?? 0, "path": icon(ext: cmd["ext"] as? String ?? "", dir: cmd["dir"] as? String ?? "") ?? NSNull()])
    case "simulateHotkey":
      // Same code as a real key press, minus Carbon delivery. Used for latency checks.
      emitShow("hotkey")
    case "simulateMenu":
      // What a click on the menu bar item's nth entry does, through the item itself. Used by checks of the windows.
      if let menu = statusItem.menu, let index = cmd["index"] as? Int, index < menu.numberOfItems { menu.performActionForItem(at: index) }
    case "screen":
      emit(["type": "screen", "screen": mouseScreenFrame()])
    default:
      log("unknown command \(name)")
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Helper()
app.delegate = delegate
app.run()

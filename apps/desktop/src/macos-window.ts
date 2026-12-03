/**
 * AppKit window control that GPUIX does not expose yet (no hide, position,
 * level, Spaces behaviour or activation policy). Talks to the Objective-C
 * runtime through bun:ffi.
 *
 * Safe because on macOS GPUIX pumps AppKit from the JS main thread
 * (`renderer.tick()`), so these calls run on the AppKit main thread.
 *
 * arm64 only: an NSRect argument is a homogeneous float aggregate and is passed
 * in d0-d3, which is the same as four separate double arguments. Struct
 * returns are not readable through bun:ffi, so screen geometry comes from the
 * Swift helper instead.
 */
import { CString, dlopen, linkSymbols, FFIType, type Pointer } from 'bun:ffi'

const objc = dlopen('/usr/lib/libobjc.A.dylib', {
  objc_getClass: { args: [FFIType.ptr], returns: FFIType.ptr },
  sel_registerName: { args: [FFIType.ptr], returns: FFIType.ptr },
  objc_msgSend: { args: [], returns: FFIType.void },
})
// AppKit must be loaded for NSApplication to resolve. The GPUIX addon already
// links it, but be explicit.
dlopen('/System/Library/Frameworks/AppKit.framework/AppKit', {
  NSApplicationMain: { args: [], returns: FFIType.void },
})

// The symbol's address; bun:ffi exposes it at runtime but not in its types.
const msgSendPtr = (objc.symbols.objc_msgSend as unknown as { ptr: Pointer }).ptr
const P = FFIType.ptr
const send = linkSymbols({
  id: { ptr: msgSendPtr, args: [P, P], returns: P },
  idId: { ptr: msgSendPtr, args: [P, P, P], returns: P },
  idU64: { ptr: msgSendPtr, args: [P, P, FFIType.u64], returns: P },
  u64: { ptr: msgSendPtr, args: [P, P], returns: FFIType.u64 },
  bool: { ptr: msgSendPtr, args: [P, P], returns: FFIType.bool },
  voidVoid: { ptr: msgSendPtr, args: [P, P], returns: FFIType.void },
  voidId: { ptr: msgSendPtr, args: [P, P, P], returns: FFIType.void },
  voidI64: { ptr: msgSendPtr, args: [P, P, FFIType.i64], returns: FFIType.void },
  voidU64: { ptr: msgSendPtr, args: [P, P, FFIType.u64], returns: FFIType.void },
  voidBool: { ptr: msgSendPtr, args: [P, P, FFIType.bool], returns: FFIType.void },
  boolI64: { ptr: msgSendPtr, args: [P, P, FFIType.i64], returns: FFIType.bool },
  setFrame: {
    ptr: msgSendPtr,
    args: [P, P, FFIType.f64, FFIType.f64, FFIType.f64, FFIType.f64, FFIType.bool],
    returns: FFIType.void,
  },
}).symbols

const cstr = (s: string) => Buffer.from(`${s}\0`)
const selCache = new Map<string, Pointer>()
function sel(name: string): Pointer {
  let s = selCache.get(name)
  if (!s) {
    s = objc.symbols.sel_registerName(cstr(name)) as Pointer
    selCache.set(name, s)
  }
  return s
}
const cls = (name: string) => objc.symbols.objc_getClass(cstr(name)) as Pointer

function nsApp(): Pointer {
  return send.id(cls('NSApplication'), sel('sharedApplication')) as Pointer
}

const NSApplicationActivationPolicyRegular = 0
const NSApplicationActivationPolicyAccessory = 1
const NSFloatingWindowLevel = 3
const NSStatusWindowLevel = 25
// NSWindowCollectionBehavior
const MoveToActiveSpace = 1 << 1
const Transient = 1 << 3
const IgnoresCycle = 1 << 6
const FullScreenAuxiliary = 1 << 8

/** First window created by GPUI (class GPUIWindow). */
function gpuiWindow(): Pointer | null {
  const windows = send.id(nsApp(), sel('windows')) as Pointer
  const count = Number(send.u64(windows, sel('count')))
  for (let i = 0; i < count; i++) {
    const w = send.idU64(windows, sel('objectAtIndex:'), i) as Pointer
    const className = send.id(w, sel('className')) as Pointer
    const utf8 = send.id(className, sel('UTF8String')) as Pointer
    const name = new CString(utf8).toString()
    if (name.startsWith('GPUI')) return w
  }
  return null
}

export type ScreenFrame = { x: number; y: number; width: number; height: number }

export class PanelWindow {
  private constructor(private readonly win: Pointer) {}

  static attach(): PanelWindow | null {
    const w = gpuiWindow()
    return w ? new PanelWindow(w) : null
  }

  /** Hide the Dock icon and the app menu bar; required to appear over full-screen Spaces. */
  static setAccessoryPolicy(accessory: boolean) {
    send.boolI64(
      nsApp(),
      sel('setActivationPolicy:'),
      accessory ? NSApplicationActivationPolicyAccessory : NSApplicationActivationPolicyRegular,
    )
  }

  /** Launcher chrome: no traffic lights, not movable, floats, follows the active Space. */
  configureAsPanel() {
    for (const button of [0, 1, 2]) {
      const b = send.idU64(this.win, sel('standardWindowButton:'), button) as Pointer
      if (b) send.voidBool(b, sel('setHidden:'), true)
    }
    send.voidBool(this.win, sel('setMovable:'), false)
    send.voidI64(this.win, sel('setLevel:'), NSStatusWindowLevel)
    send.voidU64(
      this.win,
      sel('setCollectionBehavior:'),
      MoveToActiveSpace | Transient | IgnoresCycle | FullScreenAuxiliary,
    )
    send.voidBool(this.win, sel('setHidesOnDeactivate:'), false)
  }

  /** Cocoa global coordinates (origin bottom-left of the primary screen). */
  setFrame(x: number, y: number, width: number, height: number) {
    send.setFrame(this.win, sel('setFrame:display:'), x, y, width, height, true)
  }

  centerOn(screen: ScreenFrame, width: number, height: number) {
    // Spotlight-style: horizontally centred, upper third of the visible frame.
    const x = screen.x + (screen.width - width) / 2
    const y = screen.y + screen.height * 0.62 - height / 2
    this.setFrame(Math.round(x), Math.round(y), width, height)
  }

  show() {
    const app = nsApp()
    send.voidId(app, sel('unhideWithoutActivation'), null as unknown as Pointer)
    send.voidBool(app, sel('activateIgnoringOtherApps:'), true)
    send.voidId(this.win, sel('makeKeyAndOrderFront:'), null as unknown as Pointer)
  }

  /** Order the window out and hand activation back to the previous app. */
  hide() {
    send.voidId(this.win, sel('orderOut:'), null as unknown as Pointer)
    send.voidId(nsApp(), sel('hide:'), null as unknown as Pointer)
  }

  isVisible(): boolean {
    return send.bool(this.win, sel('isVisible'))
  }

  isKey(): boolean {
    return send.bool(this.win, sel('isKeyWindow'))
  }

  windowNumber(): number {
    return Number(send.u64(this.win, sel('windowNumber')))
  }
}

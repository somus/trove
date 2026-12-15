// One window of a kind at a time: the first to start listens on a socket in the data directory, and a later launch
// tells it what was asked and ends.
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'

/** Tells the window that listens on `socket` what was asked. False when there is none. */
export const tell = (socket: string, word: string) =>
  new Promise<boolean>((resolve) => {
    if (!existsSync(socket)) return resolve(false)
    const none = () => resolve(false)
    Bun.connect({ unix: socket, socket: { open: (s) => void (s.write(word), s.end(), resolve(true)), data() {}, error: none, connectError: none } }).catch(none)
    setTimeout(none, 1000)
  })

/** Listens on `socket` for what later launches ask. */
export function listen(socket: string, onWord: (word: string) => void) {
  mkdirSync(dirname(socket), { recursive: true, mode: 0o700 })
  rmSync(socket, { force: true }) // left by a window that was killed
  Bun.listen({ unix: socket, socket: { data: (_s, word) => onWord(word.toString()) } })
}

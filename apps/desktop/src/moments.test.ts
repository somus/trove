import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { openAt, playerArgs, windowsDefaultApp } from './moments'

describe('opening at a moment', () => {
  const video = '/home/me/talk.mkv'

  it('each player is told where its own way', () => {
    expect(playerArgs('vlc.desktop', video, 6.08)).toEqual(['--start-time=6.1', video])
    expect(playerArgs('org.videolan.VLC.desktop', video, 75)).toEqual(['--start-time=75.0', video])
    expect(playerArgs('mpv.desktop', video, 6.08)).toEqual(['--start=6.1', video])
    expect(playerArgs('C:\\Program Files\\VideoLAN\\VLC\\vlc.exe', video, 6)).toEqual(['--start-time=6.0', video])
    expect(playerArgs('C:\\Program Files\\MPC-HC\\mpc-hc64.exe', video, 6.08)).toEqual([video, '/start', '6080'])
    expect(playerArgs('C:\\Program Files\\MPC-BE\\mpc-be.exe', video, 6)).toEqual([video, '/start', '6000'])
  })

  it('an app not known to take a moment is told nothing', () => {
    expect(playerArgs('org.gnome.Totem.desktop', video, 6)).toBeNull()
    expect(playerArgs('C:\\Windows\\System32\\wmplayer.exe', video, 6)).toBeNull()
    expect(playerArgs('', video, 6)).toBeNull()
  })

  it.skipIf(process.platform !== 'win32')('Windows says which program opens a kind of file', async () => {
    expect((await windowsDefaultApp('.txt')).toLowerCase()).toEndWith('.exe')
    // A kind nothing opens gets the "Open with" window, which is told nothing.
    expect(playerArgs(await windowsDefaultApp('.no-such-kind'), 'x', 6)).toBeNull()
  })

  it('a file whose app cannot be told is left for the plain way', async () => {
    // Nothing plays a Markdown file from a moment, on any system.
    expect(await openAt(join(import.meta.dir, '..', '..', '..', 'packages', 'core', 'test-fixtures', 'sample.md'), 6)).toBe(false)
  })
})

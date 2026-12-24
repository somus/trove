import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type IndexingSettings, changeMcp, indexingInForce, parseIndexing, parseSettings, pruneMcpAllowList, readSettings, settingsFile, writeSettings } from './settings.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trove-settings-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('parseSettings', () => {
  test('rejects unknown keys under mcp, so a typo cannot lift the allow-list', () => {
    expect(() => parseSettings({ mcp: { enabled: true, allowedSourceIDs: [1] } })).toThrow(
      'settings: unknown key under mcp: allowedSourceIDs (expected enabled, allowedContextIds, allowedSourceIds, allowedAccountIds, allowedDevices, saveTo)',
    )
    // The folder MCP copies into is a full path: a relative one would depend on where the server was started.
    expect(parseSettings({ mcp: { enabled: true, saveTo: '/Users/me/Inbox' } }).mcp.saveTo).toBe('/Users/me/Inbox')
    expect(() => parseSettings({ mcp: { enabled: true, saveTo: 'Inbox' } })).toThrow('mcp.saveTo must be the full path of a folder')
    expect(() => parseSettings({ mcp: { enabled: true, a: 1, b: 2 } })).toThrow('unknown keys under mcp: a, b')
    expect(() => parseSettings({ mcp: [] })).toThrow('mcp must be an object')
    expect(parseSettings({ mcp: { enabled: true, allowedSourceIds: [] } })).toEqual({ mcp: { enabled: true, allowedSourceIds: [] } })
    expect(parseSettings({ mcp: { enabled: true, allowedDevices: [{ id: 'abc' }, { id: 'def', sourceIds: [2] }] } }).mcp.allowedDevices).toEqual([{ id: 'abc' }, { id: 'def', sourceIds: [2] }])
    expect(() => parseSettings({ mcp: { enabled: true, allowedDevices: ['abc'] } })).toThrow('needs a device id')
  })

  test('readSettings names the file and throws on a typo', () => {
    writeFileSync(settingsFile(dir), JSON.stringify({ mcp: { enabled: true, allowedContextIDs: [3] } }))
    expect(() => readSettings(dir)).toThrow(`${settingsFile(dir)}: settings: unknown key under mcp: allowedContextIDs`)
  })
})

describe('pruneMcpAllowList', () => {
  const stored = () => JSON.parse(readFileSync(settingsFile(dir), 'utf8'))

  test('drops removed ids and keeps an emptied list, which allows nothing', () => {
    writeSettings({ paused: true, mcp: { enabled: true, allowedSourceIds: [2, 5], allowedContextIds: [7] } }, dir)
    pruneMcpAllowList({ sourceIds: [2] }, dir)
    expect(stored()).toEqual({ paused: true, mcp: { enabled: true, allowedSourceIds: [5], allowedContextIds: [7] } })
    // An account that was removed is no longer named either.
    writeSettings({ paused: true, mcp: { enabled: true, allowedSourceIds: [5], allowedAccountIds: [9, 11], allowedContextIds: [7] } }, dir)
    pruneMcpAllowList({ sourceIds: [9] }, dir)
    expect(stored()).toEqual({ paused: true, mcp: { enabled: true, allowedSourceIds: [5], allowedAccountIds: [11], allowedContextIds: [7] } })
    writeSettings({ paused: true, mcp: { enabled: true, allowedSourceIds: [5], allowedContextIds: [7] } }, dir)
    pruneMcpAllowList({ contextIds: [7] }, dir)
    pruneMcpAllowList({ sourceIds: [5] }, dir)
    expect(stored()).toEqual({ paused: true, mcp: { enabled: true, allowedSourceIds: [], allowedContextIds: [] } })
  })

  test('leaves the file alone when no list names a removed id', () => {
    pruneMcpAllowList({ sourceIds: [1], contextIds: [1] }, dir)
    expect(() => readFileSync(settingsFile(dir))).toThrow()
    writeSettings({ mcp: { enabled: true } }, dir)
    pruneMcpAllowList({ sourceIds: [1] }, dir)
    expect(stored()).toEqual({ mcp: { enabled: true } })
  })
})

describe('indexing settings', () => {
  test('every key has a default, and a list in the file replaces its default whole', () => {
    expect(indexingInForce()).toMatchObject({ onBattery: 'recent', pauseWhenHot: true, gentle: false, slowWhenWarm: false, exclude: { hidden: true, patterns: [] } })
    expect(indexingInForce().exclude.folders).toContain('node_modules')
    const mine = indexingInForce({ onBattery: 'all', exclude: { folders: ['Archive'] } })
    expect(mine.onBattery).toBe('all')
    expect(mine.exclude.folders).toEqual(['Archive'])
    expect(mine.exclude.projectFolders).toContain('build')
  })

  test('the file keeps what was set and refuses what it does not know', () => {
    const set: IndexingSettings = { onBattery: 'nothing', pauseWhenHot: false, gentle: true, slowWhenWarm: true, hours: { from: '22:00', to: '07:00' }, exclude: { hidden: false, patterns: ['*.log'] } }
    expect(parseSettings({ mcp: { enabled: false }, indexing: set }).indexing).toEqual(set)
    for (const bad of [{ onBattery: 'sometimes' }, { hours: { from: '25:00', to: '07:00' } }, { hours: { from: '22:00' } }, { exclude: { folders: 'node_modules' } }, { exclude: { folder: [] } }, { pauseWhenHot: 'yes' }, { speed: 'slow' }]) {
      expect(() => parseIndexing(bad)).toThrow(/settings: /)
    }
    // A list that is the default again, in any order, is no longer a change.
    const folders = [...indexingInForce().exclude.folders].reverse()
    expect(parseIndexing({ gentle: true, exclude: { patterns: [], folders }, unread: { nameHas: ['x'] } })).toEqual({ gentle: true, unread: { nameHas: ['x'] } })
  })
})

describe('changeMcp', () => {
  test('replaces what is given, takes out what is null, and leaves the rest', () => {
    changeMcp({ enabled: true, allowedSourceIds: [1, 2], saveTo: '/Users/me/Inbox' }, dir)
    changeMcp({ allowedSourceIds: [], allowedAccountIds: [9], saveTo: undefined }, dir)
    // An empty list allows nothing, and is not the same as none.
    expect(readSettings(dir).mcp).toEqual({ enabled: true, allowedSourceIds: [], allowedAccountIds: [9], saveTo: '/Users/me/Inbox' })
    changeMcp({ allowedSourceIds: null, allowedAccountIds: null, saveTo: null }, dir)
    expect(readSettings(dir).mcp).toEqual({ enabled: true })
  })

  test('writes nothing when a value or a key is wrong', () => {
    changeMcp({ enabled: true, allowedSourceIds: [1] }, dir)
    expect(() => changeMcp({ saveTo: 'Inbox' }, dir)).toThrow('full path')
    expect(() => changeMcp({ allowedSourceIDs: [2] } as never, dir)).toThrow('unknown key under mcp')
    expect(readSettings(dir).mcp).toEqual({ enabled: true, allowedSourceIds: [1] })
  })
})

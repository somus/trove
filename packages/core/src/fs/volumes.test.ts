// Runs the real volume-helper when it is built (bash native/volume-helper/build.sh).
import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeDir } from '../paths.ts'
import { helperVolumes, linuxVolumes, windowsVolumes, type Mount, type VolumeEvent, type WindowsVolume } from './volumes.ts'

const helper = join(nativeDir(), 'volume-helper')

describe.skipIf(!existsSync(helper))('volume-helper', () => {
  test('info and list agree on the volume holding the temp dir', async () => {
    const v = helperVolumes(helper)
    const tmp = await v.info(realpathSync(tmpdir()))
    expect(tmp.uuid).toMatch(/^[0-9A-F-]{36}$/)
    expect(tmp.mountPoint).toBe('/')
    const mounted = await v.listMounted()
    expect(mounted.some((m) => m.uuid === tmp.uuid)).toBe(true)
  })

  test('watch starts and stops', async () => {
    const said: string[] = []
    const events: VolumeEvent[] = []
    const w = helperVolumes(helper, { log: (line) => said.push(line) }).watch((e) => events.push(e))
    await Bun.sleep(100)
    w.stop()
    await Bun.sleep(100)
    // A helper that dies or prints something else is said and started again, with a resync.
    expect(said).toEqual([])
    expect(events.filter((e) => e.type === 'resync')).toEqual([])
  })
})

describe('volume watch supervision', () => {
  // The helper is a shell script here, and the volume-helper is the macOS service.
  test.skipIf(process.platform === 'win32')('bad lines and throwing listeners are survived, renames are reported, and a dead helper is restarted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-vh-'))
    const helper = join(dir, 'fake-helper')
    const runs = join(dir, 'runs')
    const vol = (event: string, extra = '') =>
      `{"event":"${event}","path":"/Volumes/B","volumeUuid":"U-1","volumeName":"B","mountPoint":"/Volumes/B"${extra}}`
    // Each run prints a broken line, a rename and a mount, then dies as if it crashed.
    writeFileSync(
      helper,
      ['#!/bin/sh', `echo run >> '${runs}'`, `echo '{"event":"ready"}'`, `echo 'not json {'`, `echo '${vol('rename', ',"oldPath":"/Volumes/A"')}'`, `echo '${vol('mount')}'`, 'exit 3', ''].join('\n'),
    )
    chmodSync(helper, 0o755)
    const events: VolumeEvent[] = []
    const logs: string[] = []
    const w = helperVolumes(helper, { log: (l) => logs.push(l), restartDelayMs: 50 }).watch((e) => {
      events.push(e)
      if (e.type === 'mount') throw new Error('store is locked')
    })
    try {
      const end = Date.now() + 5000
      while (events.filter((e) => e.type === 'resync').length < 2 && Date.now() < end) await Bun.sleep(20)
      expect(events.slice(0, 3)).toEqual([
        { type: 'rename', volume: { uuid: 'U-1', name: 'B', mountPoint: '/Volumes/B', isExternal: false, isRemovable: false, fsType: '' } },
        { type: 'mount', volume: { uuid: 'U-1', name: 'B', mountPoint: '/Volumes/B', isExternal: false, isRemovable: false, fsType: '' } },
        { type: 'resync' },
      ])
      expect(logs.some((l) => l.includes('malformed line'))).toBe(true)
      expect(logs.some((l) => l.includes('volume event mount failed: store is locked'))).toBe(true)
      expect(logs.some((l) => l.includes('volume-helper watch exited (3)'))).toBe(true)
    } finally {
      w.stop()
    }
    const runCount = async () => (await Bun.file(runs).text()).split('\n').filter(Boolean).length
    // Every start before the stop: the first one and one per resync. The last may not have written its line yet.
    const started = events.filter((e) => e.type === 'resync').length + 1
    for (let i = 0; i < 100 && (await runCount()) < started; i++) await Bun.sleep(20)
    await Bun.sleep(300)
    // Stopped: no more restarts.
    expect(await runCount()).toBe(started)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('volumes on Linux', () => {
  const disk = (target: string, uuid: string | null = 'ROOT-UUID', label: string | null = null): Mount => ({ uuid, target, fstype: uuid ? 'ext4' : 'tmpfs', label, source: '/dev/x' })

  test('a filesystem is one volume at its shortest mount point, and one without a UUID is known by its mount point', async () => {
    const table = [disk('/'), disk('/var/lib/docker/btrfs'), disk('/mnt/data', 'DATA-UUID', 'Data'), disk('/run', null)]
    const v = linuxVolumes({ mounts: async (args) => (args[0] === '--target' ? [args[1] === '/run/x' ? disk('/run', null) : args[1]!.startsWith('/mnt/data') ? table[2]! : table[1]!] : table) })
    expect((await v.listMounted()).map((m) => [m.uuid, m.mountPoint, m.name])).toEqual([['ROOT-UUID', '/', 'Root'], ['DATA-UUID', '/mnt/data', 'Data'], ['mount:/run', '/run', 'run']])
    // A path under a second mount of the root filesystem is on the root volume.
    expect(await v.info('/var/lib/docker/btrfs/x')).toMatchObject({ uuid: 'ROOT-UUID', mountPoint: '/' })
    expect(await v.info('/mnt/data/docs')).toMatchObject({ uuid: 'DATA-UUID', mountPoint: '/mnt/data', fsType: 'ext4' })
    // A bind mount in a container, a network share: no UUID, so where it is mounted is what names it.
    expect(await v.info('/run/x')).toMatchObject({ uuid: 'mount:/run', mountPoint: '/run', fsType: 'tmpfs' })
  })

  test('a container root on overlay and a VM share on virtiofs are volumes; what the kernel makes up is not', async () => {
    const mount = (target: string, fstype: string): Mount => ({ uuid: null, target, fstype, label: null, source: fstype })
    const table = [mount('/', 'overlay'), mount('/proc', 'proc'), mount('/sys', 'sysfs'), mount('/sys/fs/cgroup', 'cgroup2'), mount('/dev/pts', 'devpts'), mount('/mnt/share', 'virtiofs')]
    // As findmnt answers: libmount counts overlay and virtiofs as pseudo filesystems, so `--real` leaves them out.
    const v = linuxVolumes({ mounts: async (args) => (args.includes('--real') ? table.filter((m) => !['overlay', 'virtiofs', 'proc', 'sysfs', 'cgroup2', 'devpts'].includes(m.fstype)) : table) })
    expect((await v.listMounted()).map((m) => [m.uuid, m.fsType])).toEqual([['mount:/', 'overlay'], ['mount:/mnt/share', 'virtiofs']])
  })

  test('a drive that comes, moves or goes is reported at the next poll', async () => {
    let table = [disk('/')]
    const events: string[] = []
    const watch = linuxVolumes({ pollMs: 10, mounts: async () => table }).watch((e) => events.push(e.type === 'mount' ? `mount ${e.volume.mountPoint}` : e.type === 'unmount' ? `unmount ${e.mountPoint}` : e.type))
    const settle = () => Bun.sleep(60)
    await settle()
    // What was there at the start is not news.
    expect(events).toEqual([])
    table = [disk('/'), disk('/media/usb', 'USB-UUID')]
    await settle()
    table = [disk('/'), disk('/media/stick', 'USB-UUID')]
    await settle()
    table = [disk('/')]
    await settle()
    watch.stop()
    expect(events).toEqual(['mount /media/usb', 'unmount /media/usb', 'mount /media/stick', 'unmount /media/stick'])
  })
})

describe('volumes on Windows', () => {
  const vol = (guid: string, Name: string | null, DriveType = 3, Label: string | null = null): WindowsVolume => ({ DeviceID: `\\\\?\\Volume{${guid}}\\`, Name, Label, FileSystem: 'NTFS', DriveType })
  const table = [vol('AAAA-1', 'C:\\', 3, 'System'), vol('BBBB-2', 'D:\\', 2), vol('CCCC-3', 'C:\\Mounts\\Archive\\'), vol('DDDD-4', null), vol('EEEE-5', 'E:\\', 5)]
  const v = windowsVolumes({ list: async () => table })

  test('a disk is known by its volume GUID; one with no letter and an optical drive are left out', async () => {
    expect((await v.listMounted()).map((m) => [m.uuid, m.mountPoint, m.name, m.isRemovable])).toEqual([
      ['aaaa-1', 'C:\\', 'System', false],
      ['bbbb-2', 'D:\\', 'D:\\', true],
      ['cccc-3', 'C:\\Mounts\\Archive', 'C:\\Mounts\\Archive', false],
    ])
  })

  test('a path is on the volume mounted nearest above it, whatever the case of its letters', async () => {
    expect(await v.info('c:\\Users\\sam\\Documents')).toMatchObject({ uuid: 'aaaa-1', mountPoint: 'C:\\' })
    expect(await v.info('C:\\Mounts\\Archive\\2019')).toMatchObject({ uuid: 'cccc-3' })
    expect(await v.info('C:\\Mounts\\Archived')).toMatchObject({ uuid: 'aaaa-1' })
    expect(await v.info('D:\\')).toMatchObject({ uuid: 'bbbb-2' })
  })

  test('a mapped drive or a share, which Windows does not list, is known by its root', async () => {
    expect(await v.info('Z:\\projects\\notes')).toMatchObject({ uuid: 'mount:z:\\', mountPoint: 'Z:\\' })
    expect(await v.info('\\\\nas\\media\\films')).toMatchObject({ uuid: 'mount:\\\\nas\\media\\', mountPoint: '\\\\nas\\media' })
  })
})

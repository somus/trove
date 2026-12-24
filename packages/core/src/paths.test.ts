import { expect, test } from 'bun:test'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { dataDirEnv, trovePaths } from './paths.ts'

const NAMES = ['TROVE_DATA_DIR', 'XDG_DATA_HOME', 'LOCALAPPDATA'] as const

/** The data folder with only these set of the variables that move it. */
function dataDirWith(env: Partial<Record<(typeof NAMES)[number], string>>): string {
  const before = NAMES.map((name) => [name, process.env[name]] as const)
  const put = (name: string, value: string | undefined) => (value === undefined ? delete process.env[name] : (process.env[name] = value))
  for (const name of NAMES) put(name, env[name])
  try {
    return trovePaths().dataDir
  } finally {
    for (const [name, value] of before) put(name, value)
  }
}

test('a trove that another program starts is told the data folder only when it is not the default', () => {
  const usual = dataDirWith({})
  expect(usual).toStartWith(homedir())
  expect(dataDirEnv(usual)).toEqual({})
  // The daemon is always started with TROVE_DATA_DIR set, to the default too.
  expect(dataDirEnv(dataDirWith({ TROVE_DATA_DIR: `${usual}/` }))).toEqual({})

  const other = join(tmpdir(), 'trove data')
  expect(dataDirEnv(other)).toEqual({ TROVE_DATA_DIR: other })
  // The program starts it in a folder of its own.
  expect(dataDirEnv(relative(process.cwd(), other))).toEqual({ TROVE_DATA_DIR: other })
})

test.if(process.platform === 'linux')('a data folder moved by XDG_DATA_HOME is told too', () => {
  const moved = dataDirWith({ XDG_DATA_HOME: '/srv/data' })
  expect(dataDirEnv(moved)).toEqual({ TROVE_DATA_DIR: '/srv/data/trove' })
})

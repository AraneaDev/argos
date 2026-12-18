import { beforeEach, expect, it } from 'vitest'
import { cliEnv, readChanges, NOT_INSTALLED } from './cli'
import { reset } from './state'
import { ENV, ENV_PATH, fakePort } from './__tests__/fake-port'

beforeEach(() => reset({}))

it('reads the installation once and fails closed on truncated helper output', async () => {
  const port = fakePort({ run: () => ({ exitCode: 0, stdout: '{}', isStdoutTruncated: true }) })
  expect(await cliEnv(port.io)).toEqual({ ok: true, value: ENV })
  await expect(readChanges(port.io, null, 0)).rejects.toThrow('Unavailable')
  expect(port.reads).toEqual([ENV_PATH])
  expect(port.runs[0]?.argv).toEqual([ENV.node, ENV.cli, 'pane-helper', 'changes', ENV.home])
})

it.each(['not json', '{}', '[]', '{"home":false}'])('refuses invalid installation metadata %s', async text => {
  const port = fakePort({ files: { [ENV_PATH]: text } })
  await expect(readChanges(port.io, null, 0)).rejects.toThrow(NOT_INSTALLED)
  expect(port.runs).toHaveLength(0)
})

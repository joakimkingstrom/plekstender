import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { dropFromDevice, forgetDevice, keepOnDevice, keptKeys, onDevice } from './onDevice'

it('keeps values on the device, by key, until it’s told to forget them', async () => {
  expect(await onDevice('table:1')).toBeUndefined()
  await keepOnDevice('table:1', { version: 'a', keys: [1, 2, 3] })
  await keepOnDevice('source:1:x', [4, 5])
  await keepOnDevice('source:1:y', [6])
  await keepOnDevice('source:2:x', [7])
  expect(await onDevice('table:1')).toEqual({ version: 'a', keys: [1, 2, 3] })
  expect(await keptKeys('source:1:')).toEqual(['source:1:x', 'source:1:y'])

  await dropFromDevice('source:1:x')
  expect(await keptKeys('source:')).toEqual(['source:1:y', 'source:2:x'])

  await forgetDevice()
  expect(await onDevice('table:1')).toBeUndefined()
  expect(await keptKeys('')).toEqual([])
})

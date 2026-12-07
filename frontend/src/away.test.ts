import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { forgetForAway, kept, keepForAway } from './away'
import { keepOnDevice, onDevice } from './player/onDevice'

it('forgets everything kept for a time Plekstender can’t say, on signing out', async () => {
  keepForAway({ id: 1, username: 'joakim' } as never, [])
  localStorage.setItem('plekstender-kept-ratings', '[]')
  await keepOnDevice('table:1', { version: 'a' })
  expect(kept()).not.toBeNull()

  forgetForAway()
  expect(kept()).toBeNull()
  expect(localStorage.getItem('plekstender-kept-ratings')).toBeNull()
  expect(await onDevice('table:1')).toBeUndefined()
})

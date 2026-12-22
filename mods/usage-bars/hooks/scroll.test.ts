import { test, expect } from 'claude-code/testing'
import { isSnapBack } from './scroll'

test('an instant return to the top right after a move down is ignored', () => {
  expect(isSnapBack({ at: 1000, offset: 4 }, { by: -4, offset: 0 }, 1019)).toBe(true)
})

test('the person’s own moves up still go through', () => {
  const last = { at: 1000, offset: 4 }
  expect(isSnapBack(last, { by: -4, offset: 0 }, 1200)).toBe(false) // later
  expect(isSnapBack(last, { by: -1, offset: 3 }, 1010)).toBe(false) // a step up
  expect(isSnapBack(null, { by: -4, offset: 0 }, 1010)).toBe(false)
  expect(isSnapBack({ at: 1000, offset: 0 }, { by: 0, offset: 0 }, 1010)).toBe(false)
})

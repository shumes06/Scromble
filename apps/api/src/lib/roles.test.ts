import { describe, expect, it } from 'vitest'
import type { Role, SessionUser } from '@scromble/shared'
import { assertCanActOn, atLeast, canActOn } from './roles.js'
import { AppError } from './errors.js'

const actor = (role: Role, id = 'actor-id'): SessionUser => ({
  id,
  handle: 'someone',
  displayName: 'Someone',
  role,
  mustChangePassword: false,
})

describe('atLeast', () => {
  it('ranks member < admin < super_admin', () => {
    expect(atLeast('member', 'member')).toBe(true)
    expect(atLeast('member', 'admin')).toBe(false)
    expect(atLeast('admin', 'member')).toBe(true)
    expect(atLeast('admin', 'admin')).toBe(true)
    expect(atLeast('admin', 'super_admin')).toBe(false)
    expect(atLeast('super_admin', 'admin')).toBe(true)
  })
})

describe('canActOn', () => {
  // Security invariant 3. If any of the `false` cases flips, an admin can manufacture a
  // peer or take over the super-admin, and the invite tree stops being rooted in
  // physical access to the machine.
  const cases: Array<[Role, Role, boolean]> = [
    ['admin', 'member', true],
    ['admin', 'admin', false],
    ['admin', 'super_admin', false],
    ['super_admin', 'member', true],
    ['super_admin', 'admin', true],
    ['super_admin', 'super_admin', false],
    ['member', 'member', false],
    ['member', 'admin', false],
    ['member', 'super_admin', false],
  ]

  for (const [actorRole, targetRole, expected] of cases) {
    it(`${actorRole} acting on ${targetRole} -> ${expected}`, () => {
      expect(canActOn({ role: actorRole }, { role: targetRole })).toBe(expected)
    })
  }
})

describe('assertCanActOn', () => {
  it('refuses an admin targeting another admin', () => {
    expect(() => assertCanActOn(actor('admin'), { role: 'admin', id: 'other' })).toThrow(AppError)
  })

  it('refuses an admin targeting the super-admin', () => {
    expect(() => assertCanActOn(actor('admin'), { role: 'super_admin', id: 'other' })).toThrow(
      AppError,
    )
  })

  it('refuses acting on yourself, whatever your role', () => {
    expect(() => assertCanActOn(actor('super_admin', 'me'), { role: 'member', id: 'me' })).toThrow(
      /self-service/,
    )
  })

  it('allows an admin targeting a member', () => {
    expect(() => assertCanActOn(actor('admin'), { role: 'member', id: 'other' })).not.toThrow()
  })
})

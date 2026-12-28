import { describe, expect, it } from 'vitest'

import {
  dashboardSocketSource,
  hostedPlayerCsp,
  playerCsp,
  reportCsp
} from '../src/player-csp.js'

const directive = (policy: string, name: string) =>
  policy
    .split('; ')
    .find((part) => part.startsWith(`${name} `))
    ?.slice(name.length + 1)

describe('playerCsp', () => {
  it('allows scripts and connections only from the player itself', () => {
    const policy = playerCsp()

    expect(directive(policy, 'script-src')).toBe("'self'")
    expect(directive(policy, 'connect-src')).toBe("'self'")
    expect(directive(policy, 'frame-ancestors')).toBe("'none'")
  })

  it('lets the replay load archived stylesheets and fonts from blob URLs, and no script', () => {
    const policy = playerCsp()

    expect(directive(policy, 'style-src')?.split(' ')).toContain('blob:')
    expect(directive(policy, 'font-src')?.split(' ')).toContain('blob:')
    expect(directive(policy, 'script-src')).not.toContain('blob:')
  })

  it('appends extra connection sources to connect-src alone', () => {
    const policy = playerCsp(['ws://localhost:3000'])

    expect(directive(policy, 'connect-src')).toBe("'self' ws://localhost:3000")
    expect(directive(policy, 'script-src')).toBe("'self'")
  })
})

describe('hostedPlayerCsp', () => {
  it('adds https to connect-src alone, for a zip `?trace=` names', () => {
    const policy = hostedPlayerCsp()

    expect(directive(policy, 'connect-src')).toBe("'self' https:")
    expect(policy).toBe(playerCsp(['https:']))
  })
})

describe('dashboardSocketSource', () => {
  it.each(['localhost:3000', '127.0.0.1:62952', 'devbox.local', '[::1]:3000'])(
    'allows the socket of host %s',
    (host) => {
      expect(dashboardSocketSource(host)).toEqual([`ws://${host}`])
    }
  )

  it.each([undefined, '', 'evil.com; script-src *', 'a b', 'host:3000/path'])(
    'reflects nothing for %j',
    (host) => {
      expect(dashboardSocketSource(host)).toEqual([])
    }
  )
})

describe('reportCsp', () => {
  const policy = reportCsp('sha256-abc=')

  it('runs only the script it names and connects nowhere', () => {
    expect(directive(policy, 'script-src')).toBe("'sha256-abc='")
    expect(directive(policy, 'connect-src')).toBe("'none'")
    expect(directive(policy, 'default-src')).toBe("'none'")
  })

  it('leaves out frame-ancestors, which a page cannot set for itself', () => {
    expect(directive(policy, 'frame-ancestors')).toBeUndefined()
    expect(directive(policy, 'object-src')).toBe("'none'")
  })
})

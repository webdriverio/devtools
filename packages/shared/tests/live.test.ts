import { describe, expect, it } from 'vitest'

import { liveMcpHint, liveMcpHost, liveMcpLines } from '../src/live.js'

describe('liveMcpHost', () => {
  it('names localhost for an all-interfaces bind, and a loopback bind as it is', () => {
    expect(liveMcpHost('0.0.0.0')).toBe('localhost')
    expect(liveMcpHost('::')).toBe('localhost')
    expect(liveMcpHost(undefined)).toBe('localhost')
    expect(liveMcpHost('')).toBe('localhost')
    expect(liveMcpHost('localhost')).toBe('localhost')
    expect(liveMcpHost('127.0.0.1')).toBe('127.0.0.1')
    expect(liveMcpHost('::1')).toBe('[::1]')
  })

  it('names none for a bind off loopback, where MCP is not served', () => {
    expect(liveMcpHost('192.168.1.10')).toBeUndefined()
    expect(liveMcpHost('devbox.local')).toBeUndefined()
  })
})

describe('liveMcpLines', () => {
  it('prints the hint with the address an AI reaches', () => {
    expect(liveMcpLines('0.0.0.0', 3002)).toEqual(
      liveMcpHint('http://localhost:3002')
    )
  })

  it('says why MCP is off for a bind off loopback', () => {
    expect(liveMcpLines('192.168.1.10', 3002)).toEqual([
      expect.stringMatching(/mcp needs a loopback bind.*192\.168\.1\.10/)
    ])
  })
})

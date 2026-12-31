import { describe, expect, it } from 'vitest'
import type { RunnerRequestBody } from '@wdio/devtools-shared'
import {
  buildTitleGrep,
  getFilterBuilder,
  groupFilterArgs,
  runAllFilters,
  suiteGreps,
  warmFilterArgs
} from '../src/framework-filters.js'

function payload(
  overrides: Partial<RunnerRequestBody> = {}
): RunnerRequestBody {
  return {
    entryType: 'test',
    label: '',
    framework: 'mocha',
    ...overrides
  } as RunnerRequestBody
}

describe('getFilterBuilder fallback (DEFAULT_FILTERS)', () => {
  it('passes --spec when specArg is given', () => {
    const fn = getFilterBuilder(undefined)
    expect(fn({ specArg: '/a.test.ts', payload: payload() })).toEqual([
      '--spec',
      '/a.test.ts'
    ])
  })

  it('returns [] when no specArg is given', () => {
    const fn = getFilterBuilder(undefined)
    expect(fn({ specArg: undefined, payload: payload() })).toEqual([])
  })

  it('uses default for unknown runner ids', () => {
    const fn = getFilterBuilder('unknown-runner' as never)
    expect(fn({ specArg: '/x.ts', payload: payload() })).toEqual([
      '--spec',
      '/x.ts'
    ])
  })
})

describe('mocha filter builder', () => {
  const fn = getFilterBuilder('mocha')

  it('adds --spec + --mochaOpts.grep when both are set', () => {
    expect(
      fn({ specArg: '/a.test.ts', payload: payload({ fullTitle: 'Login >' }) })
    ).toEqual(['--spec', '/a.test.ts', '--mochaOpts.grep', 'Login >'])
  })

  it('omits --mochaOpts.grep when fullTitle is empty', () => {
    expect(fn({ specArg: '/a.test.ts', payload: payload() })).toEqual([
      '--spec',
      '/a.test.ts'
    ])
  })

  it('omits --spec when specArg is undefined', () => {
    expect(
      fn({ specArg: undefined, payload: payload({ fullTitle: 'X' }) })
    ).toEqual(['--mochaOpts.grep', 'X'])
  })

  // These assert BEHAVIOUR, not the pattern's spelling: mocha compiles the grep
  // with `new RegExp(str)` and matches it against its own SPACE-joined full
  // title, while WDIO reports `fullTitle` DOT-joined. Asserting the string
  // shape hides that mismatch — the pattern can look perfectly escaped and
  // still match no test, which surfaces only as "1 skipped".
  const grepFor = (fullTitle: string): RegExp => {
    const filters = fn({
      specArg: '/a.test.ts',
      payload: payload({ fullTitle })
    })
    return new RegExp(filters[filters.indexOf('--mochaOpts.grep') + 1])
  }

  it('matches a title whose suite name carries regex metacharacters', () => {
    expect(
      grepFor(
        'Login (failing).asserts the wrong flash message so the run fails'
      ).test('Login (failing) asserts the wrong flash message so the run fails')
    ).toBe(true)
  })

  it('matches a plain dot-joined title', () => {
    expect(
      grepFor('Login.logs into the secure area with valid credentials').test(
        'Login logs into the secure area with valid credentials'
      )
    ).toBe(true)
  })

  it('does not match a sibling test in the same spec', () => {
    expect(
      grepFor('Login.logs into the secure area with valid credentials').test(
        'Login shows an error message for an invalid username'
      )
    ).toBe(false)
  })

  it('does not match a same-named test under a different suite', () => {
    expect(grepFor('Login.logs in').test('Signup logs in')).toBe(false)
  })
})

describe('jasmine filter builder', () => {
  const fn = getFilterBuilder('jasmine')
  it('mirrors mocha shape with --jasmineOpts.grep', () => {
    expect(
      fn({ specArg: '/a.ts', payload: payload({ fullTitle: 'A' }) })
    ).toEqual(['--spec', '/a.ts', '--jasmineOpts.grep', 'A'])
  })

  it('matches a title whose suite name carries regex metacharacters', () => {
    const filters = fn({
      specArg: '/a.ts',
      payload: payload({ fullTitle: 'Login (x).works [1]' })
    })
    const grep = new RegExp(filters[filters.indexOf('--jasmineOpts.grep') + 1])
    expect(grep.test('Login (x) works [1]')).toBe(true)
  })
})

describe('nightwatch filter builder', () => {
  const fn = getFilterBuilder('nightwatch')

  it('strips trailing :line from specArg (Nightwatch does not support it)', () => {
    expect(
      fn({
        specArg: '/a.test.ts:42',
        payload: payload({ entryType: 'test', label: 'should pass' })
      })
    ).toEqual(['/a.test.ts', '--testcase', 'should pass'])
  })

  it('passes positional spec without --testcase for suite entryType', () => {
    expect(
      fn({
        specArg: '/a.test.ts',
        payload: payload({ entryType: 'suite' as never })
      })
    ).toEqual(['/a.test.ts'])
  })

  it('returns empty filters when no specArg and no label', () => {
    expect(fn({ specArg: undefined, payload: payload() })).toEqual([])
  })
})

describe('cucumber filter builder', () => {
  const fn = getFilterBuilder('cucumber')

  it('feature-level: strips line and runs the whole feature', () => {
    expect(
      fn({
        specArg: '/login.feature:10',
        payload: payload({ suiteType: 'feature' as never })
      })
    ).toEqual(['--spec', '/login.feature'])
  })

  it('scenario file:line takes priority when feature/line are provided', () => {
    expect(
      fn({
        specArg: '/a.feature',
        payload: payload({
          featureFile: '/login.feature',
          featureLine: 12
        } as never)
      })
    ).toEqual(['--spec', '/login.feature:12'])
  })

  it('test entry with row number: uses anchored regex --cucumberOpts.name', () => {
    const result = fn({
      specArg: '/login.feature',
      payload: payload({
        entryType: 'test',
        fullTitle: '3: User signs in with valid creds'
      } as never)
    })
    expect(result).toEqual([
      '--spec',
      '/login.feature',
      '--cucumberOpts.name',
      '^3:\\s*User signs in with valid creds$'
    ])
  })

  it('test entry with no row prefix uses plain name filter', () => {
    const result = fn({
      specArg: '/login.feature',
      payload: payload({
        entryType: 'test',
        fullTitle: 'Plain scenario'
      } as never)
    })
    expect(result).toEqual([
      '--spec',
      '/login.feature',
      '--cucumberOpts.name',
      'Plain scenario'
    ])
  })

  it('test entry with non-numeric prefix falls back to plain name', () => {
    const result = fn({
      specArg: '/login.feature',
      payload: payload({
        entryType: 'test',
        fullTitle: 'foo: bar'
      } as never)
    })
    // colon present but rowNumber is "foo" not digits → plain name path
    expect(result.slice(-2)).toEqual(['--cucumberOpts.name', 'foo: bar'])
  })

  it('suite-level: only spec, no name filter', () => {
    expect(
      fn({
        specArg: '/login.feature',
        payload: payload({ entryType: 'suite' as never })
      })
    ).toEqual(['--spec', '/login.feature'])
  })

  it('escapes regex metacharacters in scenario name', () => {
    const result = fn({
      specArg: '/x.feature',
      payload: payload({
        entryType: 'test',
        fullTitle: '1: a.b*c'
      } as never)
    })
    expect(result[result.length - 1]).toBe('^1:\\s*a\\.b\\*c$')
  })
})

describe('nightwatch-cucumber filter builder', () => {
  const fn = getFilterBuilder('nightwatch-cucumber')

  it('adds --name with anchored regex for scenario-level reruns', () => {
    expect(
      fn({
        specArg: undefined,
        payload: payload({ fullTitle: 'My Scenario' })
      })
    ).toEqual(['--name', '^My Scenario$'])
  })

  it('skips --name for feature-level (suiteType=feature)', () => {
    expect(
      fn({
        specArg: undefined,
        payload: payload({
          suiteType: 'feature' as never,
          fullTitle: 'unused'
        })
      })
    ).toEqual([])
  })

  it('skips --name when runAll is set', () => {
    expect(
      fn({
        specArg: undefined,
        payload: payload({ runAll: true as never, fullTitle: 'unused' })
      })
    ).toEqual([])
  })

  it('escapes regex metacharacters in the scenario name', () => {
    expect(
      fn({ specArg: undefined, payload: payload({ fullTitle: 'a.b*c' }) })
    ).toEqual(['--name', '^a\\.b\\*c$'])
  })
})

describe('runAllFilters', () => {
  const selection = {
    wdioSpecs: ['/abs/a.e2e.ts'],
    nightwatchArgs: ['/abs/tests/login.js', '--tag', 'smoke']
  }

  it('replays the Nightwatch selection for both Nightwatch runners', () => {
    expect(runAllFilters('nightwatch', selection)).toEqual(
      selection.nightwatchArgs
    )
    expect(runAllFilters('nightwatch-cucumber', selection)).toEqual(
      selection.nightwatchArgs
    )
  })

  it('scopes every other runner to the WDIO initial specs', () => {
    expect(runAllFilters('mocha', selection)).toEqual([
      '--spec',
      '/abs/a.e2e.ts'
    ])
    expect(runAllFilters(undefined, selection)).toEqual([
      '--spec',
      '/abs/a.e2e.ts'
    ])
  })
})

describe('warmFilterArgs', () => {
  const payload = {
    uid: 'u',
    entryType: 'test' as const,
    fullTitle: 'Login (failing).asserts the flash'
  }

  it("gives mocha and jasmine their grep as runner options, escaped as the CLI's", () => {
    const grep = buildTitleGrep(payload.fullTitle)
    expect(warmFilterArgs('mocha', payload)).toEqual({ mochaOpts: { grep } })
    expect(warmFilterArgs('jasmine', payload)).toEqual({
      jasmineOpts: { grep }
    })
  })

  it('runs the whole spec when the rerun names no title', () => {
    expect(warmFilterArgs('mocha', { uid: 'u', entryType: 'suite' })).toEqual(
      {}
    )
  })

  it('has no warm filter for any other runner', () => {
    for (const runner of ['cucumber', 'nightwatch', 'unknown', undefined]) {
      expect(warmFilterArgs(runner, payload)).toBeUndefined()
    }
  })
})

describe('groupFilterArgs', () => {
  const test = (fullTitle: string) => ({
    uid: fullTitle,
    entryType: 'test' as const,
    fullTitle
  })

  it('names several tests at once, none of them by the start of a longer name', () => {
    const { mochaOpts } = groupFilterArgs('mocha', [
      test('Login.logs in'),
      test('Login.logs out')
    ]) as { mochaOpts: { grep: string } }
    const grep = new RegExp(mochaOpts.grep)

    expect(grep.test('Login logs in')).toBe(true)
    expect(grep.test('Login logs out')).toBe(true)
    expect(grep.test('Login logs in after a reload')).toBe(false)
    expect(grep.test('Other Login logs in')).toBe(false)
    expect(groupFilterArgs('jasmine', [test('a')])).toEqual({
      jasmineOpts: { grep: '^\\s*a$' }
    })
  })

  it('runs a suite without the one whose longer name starts the same', () => {
    const suites = ['Cart', 'Cart total', 'Cart (old)']
    const [cart, total] = suites.map((fullTitle) => {
      const { mochaOpts } = groupFilterArgs(
        'mocha',
        [{ uid: fullTitle, entryType: 'suite', fullTitle }],
        suites
      ) as { mochaOpts: { grep: string } }
      return new RegExp(mochaOpts.grep)
    })
    const names = [
      'Cart adds',
      'Cart totals',
      'Cart total adds',
      'Cart (old) x'
    ]
    expect(names.filter((name) => cart.test(name))).toEqual([
      'Cart adds',
      'Cart totals'
    ])
    expect(names.filter((name) => total.test(name))).toEqual([
      'Cart total adds'
    ])
  })

  it('names Cucumber scenarios by their lines', () => {
    const scenario = (featureLine: number) => ({
      uid: String(featureLine),
      entryType: 'suite' as const,
      suiteType: 'suite' as const,
      featureFile: '/f/login.feature',
      featureLine
    })
    expect(groupFilterArgs('cucumber', [scenario(4), scenario(12)])).toEqual({
      cucumberFeaturesWithLineNumbers: [
        '/f/login.feature:4',
        '/f/login.feature:12'
      ]
    })
    // WebdriverIO gives a scenario's line in its source only.
    expect(
      groupFilterArgs('cucumber', [
        {
          uid: '7',
          entryType: 'suite',
          suiteType: 'scenario',
          callSource: '/f/login.feature:7'
        }
      ])
    ).toEqual({ cucumberFeaturesWithLineNumbers: ['/f/login.feature:7'] })
    expect(
      groupFilterArgs('cucumber', [
        { ...scenario(1), suiteType: 'feature' as const }
      ])
    ).toEqual({})
  })

  it('runs the whole file when one of them has no name', () => {
    expect(
      groupFilterArgs('mocha', [test('a'), { uid: 'b', entryType: 'suite' }])
    ).toEqual({})
  })
})

describe('suiteGreps', () => {
  it('runs every test of the file once, a suite written since with the last one', () => {
    const suites = ['Cart', 'Cart total', 'Shop (old)', 'Menu']
    const greps = suiteGreps(suites).map((grep) => new RegExp(grep))
    const runs = (name: string) =>
      greps.flatMap((grep, i) => (grep.test(name) ? [suites[i]] : []))

    expect(runs('Cart adds')).toEqual(['Cart'])
    expect(runs('Cart totals')).toEqual(['Cart'])
    expect(runs('Cart total adds')).toEqual(['Cart total'])
    expect(runs(' Shop (old) opens')).toEqual(['Shop (old)'])
    expect(runs('Menu lists the Cart total')).toEqual(['Menu'])
    expect(runs('New suite opens')).toEqual(['Menu'])
    expect(runs('a test in no suite')).toEqual(['Menu'])
  })
})

describe('runAllFilters with a number of suites at once', () => {
  const selection = (nightwatchArgs: string[], wdioSpecs: string[] = []) => ({
    nightwatchArgs,
    wdioSpecs
  })

  it("puts it in place of Nightwatch's own, and one runs them in turn", () => {
    const own = selection(['a.js', '--workers', '8', '--env', 'chrome'])
    expect(runAllFilters('nightwatch', own, 3)).toEqual([
      '--workers=3',
      'a.js',
      '--env',
      'chrome'
    ])
    expect(runAllFilters('nightwatch', own, 1)[0]).toBe('--serial')
    expect(runAllFilters('nightwatch', own)).toEqual(own.nightwatchArgs)
  })

  it("starts Cucumber's own workers, which it has none of for one", () => {
    const own = selection(['--parallel=8', '--tags', '@smoke'])
    const rest = ['--tags', '@smoke']
    expect(runAllFilters('nightwatch-cucumber', own, 3)).toEqual([
      '--parallel=3',
      ...rest
    ])
    expect(runAllFilters('nightwatch-cucumber', own, 1)).toEqual(rest)
  })

  it('sets it for WebdriverIO beside its specs', () => {
    expect(runAllFilters('mocha', selection([], ['/a.ts']), 3)).toEqual([
      '--maxInstances',
      '3',
      '--spec',
      '/a.ts'
    ])
  })
})

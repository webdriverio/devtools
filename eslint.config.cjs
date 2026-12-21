const js = require('@eslint/js')
const tsParser = require('@typescript-eslint/parser')
const tsPlugin = require('@typescript-eslint/eslint-plugin')
const importPlugin = require('eslint-plugin-import')
const unicorn = require('eslint-plugin-unicorn')
const prettierConfig = require('eslint-config-prettier')
const prettierPlugin = require('eslint-plugin-prettier')
const security = require('eslint-plugin-security')

module.exports = [
  {
    ignores: [
      'node_modules/**',
      '**/dist/**',
      '**/dist-hosted/**',
      '**/.tsup/**',
      '**/allure-report/**',
      '**/allure-results/**'
    ]
  },
  // Base JS config
  {
    ...js.configs.recommended,
    plugins: {
      unicorn,
      import: importPlugin,
      prettier: prettierPlugin
    },
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: 'module'
    },
    rules: {
      ...prettierConfig.rules,
      'prettier/prettier': [
        'error',
        {
          bracketSpacing: true,
          semi: false,
          singleQuote: true,
          trailingComma: 'none'
        }
      ],
      quotes: ['error', 'single', { avoidEscape: true }],
      camelcase: ['error', { properties: 'never' }],
      semi: ['error', 'never'],
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-multiple-empty-lines': [2, { max: 1, maxEOF: 1 }],
      'array-bracket-spacing': ['error', 'never'],
      'brace-style': ['error', '1tbs', { allowSingleLine: true }],
      'comma-spacing': ['error', { before: false, after: true }],
      'no-lonely-if': 'error',
      'dot-notation': 'error',
      'no-else-return': 'error',
      'no-tabs': 'error',
      'no-trailing-spaces': [
        'error',
        { skipBlankLines: false, ignoreComments: false }
      ],
      'no-var': 'error',
      'unicode-bom': ['error', 'never'],
      curly: ['error', 'all'],
      'object-curly-spacing': ['error', 'always'],
      'keyword-spacing': ['error'],
      'require-atomic-updates': 0,
      'linebreak-style': ['error', 'unix'],
      'import/extensions': ['error', 'ignorePackages'],
      'no-restricted-syntax': [
        'error',
        'IfStatement > ExpressionStatement > AssignmentExpression'
      ]
    }
  },

  // TypeScript files
  {
    files: ['**/*.ts'],
    plugins: {
      '@typescript-eslint': tsPlugin
    },
    languageOptions: {
      parser: tsParser
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', ignoreRestSiblings: true }
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-unused-vars': 'off',
      'no-undef': 'off',
      'no-redeclare': 'off'
    }
  },

  // Code-quality warnings (.claude/rules/code-style.md).
  // Kept as `warn` so existing legacy violations surface in IDE/CI without
  // blocking the build. Promote to `error` once known debt (CLAUDE.md § Known debt)
  // is cleared.
  // MUST come before the test-file override block — flat config rule blocks
  // apply in order, so later blocks override earlier ones for matching files.
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      'max-lines': [
        'warn',
        { max: 500, skipBlankLines: true, skipComments: true }
      ],
      'max-lines-per-function': [
        'warn',
        { max: 50, skipBlankLines: true, skipComments: true, IIFEs: true }
      ]
    }
  },

  // Security rules — local mirror of the high-signal CodeQL findings that
  // burned us in CI. Keeps the round-trip short: `pnpm lint` flags the same
  // patterns the PR's CodeQL scan would. GitHub-managed default-setup CodeQL
  // still runs as the authoritative gate (it has taint flow /
  // interprocedural analysis these rules can't match).
  //
  // Rule selection is conservative — rules that produced >0 true positives
  // here or that fire on unambiguously bad patterns (eval, new Buffer).
  // Excluded:
  //   - detect-non-literal-fs-filename: 50+ false positives on legitimate
  //     internal file reads (config/test-file discovery, source loading).
  //   - detect-non-literal-require: createRequire patterns are by design.
  //   - detect-object-injection: fires on every `arr[i]`.
  //   - detect-possible-timing-attacks: not relevant for this dashboard.
  {
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    plugins: { security },
    rules: {
      // Matches CodeQL `js/polynomial-redos` + `js/redos`. The detector is
      // somewhat over-conservative (flags benign `(\d+)?` patterns) but the
      // false-positive cost (one-off review) is lower than missing a real
      // ReDoS — keep at `warn`.
      'security/detect-unsafe-regex': 'warn',
      // Matches CodeQL `js/non-literal-regexp`. `new RegExp(userInput)` is a
      // ReDoS vector; even when inputs are controlled it's worth eyes.
      'security/detect-non-literal-regexp': 'warn',
      // Matches CodeQL `js/code-injection`. Should never appear.
      'security/detect-eval-with-expression': 'error',
      // Node.js footguns that should never appear in production code.
      'security/detect-buffer-noassert': 'error',
      'security/detect-new-buffer': 'error',
      'security/detect-pseudoRandomBytes': 'error'
    }
  },

  // The memory measuring spec configures the adapter with a top-level await, before mocha loads the tests.
  {
    files: ['examples/selenium-js/measure/**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module' }
  },
  // TypeScript test files — turns off the size rules. MUST come AFTER the
  // production rules block above so the off-rule wins for matching files.
  {
    files: ['**/*.test.ts'],
    rules: {
      'dot-notation': 'off',
      'max-lines': 'off',
      'max-lines-per-function': 'off',
      // Test fixtures intentionally use `any` to construct partial mocks
      // without restating every field of the real type. The cost of forcing
      // proper types here is high (lots of `as unknown as RealType` casts)
      // and the benefit is low — tests don't ship.
      '@typescript-eslint/no-explicit-any': 'off',
      // Tests legitimately build dynamic regexes from fixture data.
      'security/detect-non-literal-regexp': 'off',
      'security/detect-unsafe-regex': 'off'
    }
  },

  // CLAUDE.md § Layering — no cross-adapter imports.
  // Adapters (service, nightwatch-devtools, selenium-devtools) own
  // framework-specific glue only. Anything shared between them belongs in
  // packages/core (and is currently duplicated — see CLAUDE.md § Known debt).
  {
    files: ['packages/service/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@wdio/nightwatch-devtools',
                '@wdio/nightwatch-devtools/*'
              ],
              message:
                'Adapters must not import from each other (CLAUDE.md § Layering). Extract shared logic to packages/core.'
            },
            {
              group: ['@wdio/selenium-devtools', '@wdio/selenium-devtools/*'],
              message:
                'Adapters must not import from each other (CLAUDE.md § Layering). Extract shared logic to packages/core.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/nightwatch-devtools/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@wdio/devtools-service', '@wdio/devtools-service/*'],
              message:
                'Adapters must not import from each other (CLAUDE.md § Layering). Extract shared logic to packages/core.'
            },
            {
              group: ['@wdio/selenium-devtools', '@wdio/selenium-devtools/*'],
              message:
                'Adapters must not import from each other (CLAUDE.md § Layering). Extract shared logic to packages/core.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/selenium-devtools/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@wdio/devtools-service', '@wdio/devtools-service/*'],
              message:
                'Adapters must not import from each other (CLAUDE.md § Layering). Extract shared logic to packages/core.'
            },
            {
              group: [
                '@wdio/nightwatch-devtools',
                '@wdio/nightwatch-devtools/*'
              ],
              message:
                'Adapters must not import from each other (CLAUDE.md § Layering). Extract shared logic to packages/core.'
            }
          ]
        }
      ]
    }
  },

  // CLAUDE.md § Layering — backend does not import from adapters or app.
  // Backend is framework-agnostic; framework branching uses a typed
  // FrameworkId from packages/shared, never adapter internals.
  {
    files: ['packages/backend/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@wdio/devtools-service', '@wdio/devtools-service/*'],
              message:
                'Backend must not depend on any adapter (CLAUDE.md § Layering). Move shared types/constants to packages/shared.'
            },
            {
              group: [
                '@wdio/nightwatch-devtools',
                '@wdio/nightwatch-devtools/*'
              ],
              message:
                'Backend must not depend on any adapter (CLAUDE.md § Layering). Move shared types/constants to packages/shared.'
            },
            {
              group: ['@wdio/selenium-devtools', '@wdio/selenium-devtools/*'],
              message:
                'Backend must not depend on any adapter (CLAUDE.md § Layering). Move shared types/constants to packages/shared.'
            },
            {
              group: ['@/*', '@components/*'],
              message:
                'Backend must not import from app (CLAUDE.md § Layering). App talks to backend over WS/HTTP using shared contracts.'
            },
            {
              group: ['@wdio/devtools-core', '@wdio/devtools-core/*'],
              message:
                'Backend must not depend on core (CLAUDE.md § Layering). core is framework-agnostic ADAPTER logic. For trace-format transforms use @wdio/devtools-trace, which sits below both; anything else belongs in shared.'
            }
          ]
        }
      ]
    }
  },

  // CLAUDE.md § Layering — app does not import from adapters or backend.
  // App communicates with backend only over WS/HTTP, with contracts
  // defined in packages/shared.
  {
    files: ['packages/app/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@wdio/devtools-trace',
              message:
                'App may import only trace-reader from trace (CLAUDE.md § Layering), which the hosted player runs in the browser. The writers need Node; the backend writes zips with them.'
            }
          ],
          patterns: [
            {
              group: ['@wdio/devtools-service', '@wdio/devtools-service/*'],
              message:
                'App must not import from adapters (CLAUDE.md § Layering). Move shared types/constants to packages/shared.'
            },
            {
              group: [
                '@wdio/nightwatch-devtools',
                '@wdio/nightwatch-devtools/*'
              ],
              message:
                'App must not import from adapters (CLAUDE.md § Layering). Move shared types/constants to packages/shared.'
            },
            {
              group: ['@wdio/selenium-devtools', '@wdio/selenium-devtools/*'],
              message:
                'App must not import from adapters (CLAUDE.md § Layering). Move shared types/constants to packages/shared.'
            },
            {
              group: ['@wdio/devtools-backend', '@wdio/devtools-backend/*'],
              message:
                'App must not import from backend directly (CLAUDE.md § Layering). Communicate via WS/HTTP using shared contracts.'
            },
            {
              group: ['@wdio/devtools-core', '@wdio/devtools-core/*'],
              message:
                'App must not import from core (CLAUDE.md § Layering). core is framework-agnostic adapter logic; the app receives normalized events over WS.'
            },
            {
              // The bare name is in `paths`: here it would exclude the directory, which `!` cannot undo.
              group: [
                '@wdio/devtools-trace/*',
                '!@wdio/devtools-trace/trace-reader'
              ],
              message:
                'App may import only trace-reader from trace (CLAUDE.md § Layering), which the hosted player runs in the browser. The writers need Node; the backend writes zips with them.'
            }
          ]
        }
      ]
    }
  },

  // CLAUDE.md § Layering — core is for adapters only. Backend, app, and script
  // must not depend on core. Core itself may only import from shared.
  {
    files: ['packages/core/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@wdio/devtools-service', '@wdio/devtools-service/*'],
              message:
                'core must not depend on any adapter (CLAUDE.md § Layering). Adapters import core, not the other way around.'
            },
            {
              group: [
                '@wdio/nightwatch-devtools',
                '@wdio/nightwatch-devtools/*'
              ],
              message:
                'core must not depend on any adapter (CLAUDE.md § Layering). Adapters import core, not the other way around.'
            },
            {
              group: ['@wdio/selenium-devtools', '@wdio/selenium-devtools/*'],
              message:
                'core must not depend on any adapter (CLAUDE.md § Layering). Adapters import core, not the other way around.'
            },
            {
              group: ['@wdio/devtools-backend', '@wdio/devtools-backend/*'],
              message:
                'core must not depend on backend (CLAUDE.md § Layering). core is the lower layer.'
            },
            {
              group: ['@/*', '@components/*'],
              message:
                'core must not depend on app (CLAUDE.md § Layering). core is Node-side adapter logic.'
            }
          ]
        }
      ]
    }
  },

  // CLAUDE.md § Layering — trace sits below core and backend, and both import it.
  // It holds pure transforms over shared types only: anything it pulled from
  // core would re-create the dependency the split exists to remove.
  {
    files: ['packages/trace/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@wdio/devtools-core', '@wdio/devtools-core/*'],
              message:
                'trace must not depend on core (CLAUDE.md § Layering). core imports trace; keeping the arrow one-way is what lets backend use trace at all.'
            },
            {
              group: ['@wdio/devtools-backend', '@wdio/devtools-backend/*'],
              message:
                'trace must not depend on backend (CLAUDE.md § Layering). trace is the lower layer.'
            },
            {
              group: ['@wdio/devtools-service', '@wdio/devtools-service/*'],
              message:
                'trace must not depend on any adapter (CLAUDE.md § Layering). Adapters import trace, not the other way around.'
            },
            {
              group: [
                '@wdio/nightwatch-devtools',
                '@wdio/nightwatch-devtools/*'
              ],
              message:
                'trace must not depend on any adapter (CLAUDE.md § Layering). Adapters import trace, not the other way around.'
            },
            {
              group: ['@wdio/selenium-devtools', '@wdio/selenium-devtools/*'],
              message:
                'trace must not depend on any adapter (CLAUDE.md § Layering). Adapters import trace, not the other way around.'
            },
            {
              group: ['@/*', '@components/*'],
              message:
                'trace must not depend on app (CLAUDE.md § Layering). trace is Node-side transform logic.'
            }
          ]
        }
      ]
    }
  },
  // CLAUDE.md § Layering: trace-query is a published reader of a run's output. It reads zips through trace and nothing else, so @wdio/mcp installs no capture, server or adapter code.
  {
    files: ['packages/trace-query/**/*.{ts,tsx,js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@wdio/devtools-trace',
              message:
                'trace-query imports trace by subpath only (CLAUDE.md § Layering). The index re-exports the zip writer, whose CJS yazl would be inlined behind a require shim that throws on import.'
            }
          ],
          patterns: [
            {
              group: [
                '@wdio/devtools-core',
                '@wdio/devtools-core/*',
                '@wdio/devtools-backend',
                '@wdio/devtools-backend/*',
                '@wdio/devtools-service',
                '@wdio/devtools-service/*',
                '@wdio/nightwatch-devtools',
                '@wdio/nightwatch-devtools/*',
                '@wdio/selenium-devtools',
                '@wdio/selenium-devtools/*',
                '@wdio/opentelemetry',
                '@/*',
                '@components/*',
                '@core/*'
              ],
              message:
                'trace-query imports only shared and trace (CLAUDE.md § Layering). Shared reading logic belongs in trace, so otel and trace-query inline one copy.'
            }
          ]
        }
      ]
    }
  }
]

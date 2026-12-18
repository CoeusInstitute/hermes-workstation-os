// One rule, as a gate: a hook called after an early return passes the compiler, the tests and the build, then throws React
// error 300 the first time the branch flips and blanks the window. Nothing else is linted here.
import tsParser from '@typescript-eslint/parser'
import reactHooks from 'eslint-plugin-react-hooks'

export default [
  { ignores: ['out/**', 'release/**', 'release-next/**', 'node_modules/**', 'vendor/**', 'src/renderer/vendor/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } } },
    plugins: { 'react-hooks': reactHooks },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'react-hooks/rules-of-hooks': 'error' }
  }
]

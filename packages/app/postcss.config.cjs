module.exports = {
  plugins: {
    'postcss-import': {},
    // The component tests start at the repo root, where Tailwind would register every
    // package's sources and the runner would then load them all.
    '@tailwindcss/postcss': { base: __dirname }
  }
}

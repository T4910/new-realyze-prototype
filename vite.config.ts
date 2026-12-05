import { defineConfig, lazyPlugins } from 'vite-plus'
import { devtools } from '@tanstack/devtools-vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { nitro } from 'nitro/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Paths that are generated or not part of this app yet.
const ignorePatterns = ['dist/**', 'realyze/**', 'src/routeTree.gen.ts', 'convex/_generated/**']

const config = defineConfig({
  fmt: {
    singleQuote: true,
    semi: false,
    ignorePatterns,
  },
  lint: {
    ignorePatterns,
    // ESLint plugins run through Oxlint's JS plugin support.
    jsPlugins: [
      { name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' },
      '@tanstack/eslint-plugin-router',
      '@tanstack/eslint-plugin-query',
    ],
    rules: {
      'vite-plus/prefer-vite-plus-imports': 'error',

      // @tanstack/eslint-plugin-router — flat/recommended
      '@tanstack/router/create-route-property-order': 'warn',
      '@tanstack/router/route-param-names': 'error',

      // @tanstack/eslint-plugin-query — flat/recommended
      // (no-void-query-fn and no-rest-destructuring need type information,
      // which Oxlint JS plugins don't provide yet; they no-op until then.)
      '@tanstack/query/exhaustive-deps': 'error',
      '@tanstack/query/no-rest-destructuring': 'warn',
      '@tanstack/query/stable-query-client': 'error',
      '@tanstack/query/no-unstable-deps': 'error',
      '@tanstack/query/infinite-query-property-order': 'error',
      '@tanstack/query/no-void-query-fn': 'error',
      '@tanstack/query/mutation-property-order': 'error',
    },
    options: { typeAware: true, typeCheck: true },
  },
  resolve: { tsconfigPaths: true },
  // Better Auth's Convex adapter must be bundled for SSR.
  ssr: { noExternal: ['@convex-dev/better-auth'] },
  test: {
    // Convex functions run in convex-test's edge-runtime environment.
    environment: 'edge-runtime',
    server: { deps: { inline: ['convex-test'] } },
    include: ['convex/**/*.test.ts', 'src/**/*.test.ts', 'src/**/*.test.tsx'],
    // Rendered component tests set `// @vitest-environment happy-dom` per file.
  },
  plugins: lazyPlugins(() => [
    // Console piping echoes logs between browser and server in a loop that freezes the page.
    devtools({ consolePiping: { enabled: false } }),
    tailwindcss(),
    tanstackStart(),
    // Server build for hosting; picks the Vercel preset when built on Vercel.
    nitro(),
    viteReact(),
  ]),
})

export default config

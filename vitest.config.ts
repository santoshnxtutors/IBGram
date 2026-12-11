import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  test: {
    // Vitest's default pattern also matches the Playwright specs in e2e/, which
    // fail at collection ("Playwright Test did not expect test.describe()").
    exclude: [...configDefaults.exclude, 'e2e/**', '.next*/**', 'tmp/**', 'deploy/**'],
    environment: 'jsdom',
    globals: true,
    testTimeout: 30000,
    setupFiles: './vitest.setup.ts',
    alias: {
      // `server-only` throws on import outside a server component, which made
      // every test that touched an admin _lib module fail at COLLECTION time --
      // before a single assertion ran. Stubbing it once here beats a
      // vi.mock('server-only') line rediscovered in each new test file.
      'server-only': path.resolve(__dirname, './vitest.server-only-stub.ts'),
      // A build-time transform with nothing behind it under vitest; see the stub.
      'next/font/google': path.resolve(__dirname, './vitest.next-font-stub.ts'),
      '@': path.resolve(__dirname, './src'),
      '@ibgram/authentication': path.resolve(__dirname, './authentication/src/index.ts'),
      '@ibgram/shared': path.resolve(__dirname, './shared/src/index.ts')
    }
  }
})

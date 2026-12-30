import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

const local = path => fileURLToPath(new URL(path, import.meta.url));

// This config is never loaded by the normal development or production build.
export default defineConfig({
  root: local('./demo'),
  base: './',
  publicDir: false,
  // Do not load the application's .env files, including a configured API base.
  envDir: false,
  plugins: [react(), {
    name: 'demo-isolation-check',
    generateBundle() {
      for (const id of this.getModuleIds()) {
        if (/\/src\/(api\/client\.js|context\/AuthContext\.jsx|context\/Workspace\.jsx|context\/ThemeContext\.jsx|utils\/currency\.js|App\.jsx|main\.jsx)$/.test(id)) {
          this.error('Production module must not enter the demo build: ' + id);
        }
      }
    },
  }],
  resolve: {
    alias: [
      { find: /^(?:\.\.\/)+api\/client(?:\.js)?$/, replacement: local('./demo/api.js') },
      { find: /^(?:\.\.\/)+context\/Workspace(?:\.jsx)?$/, replacement: local('./demo/workspace.js') },
      { find: /^(?:(?:\.\.\/)+utils\/|\.\/)currency(?:\.js)?$/, replacement: local('./demo/currency.js') },
    ],
  },
  build: { outDir: local('./dist-demo'), emptyOutDir: true, modulePreload: { polyfill: false } },
  preview: { host: '127.0.0.1', port: 4174, strictPort: true },
});

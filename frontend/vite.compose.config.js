import { mergeConfig } from 'vite';
import config from './vite.config.js';

export default mergeConfig(config, {
  server: {
    // Listen inside the container. Compose publishes this on host loopback only.
    host: '0.0.0.0',
    strictPort: true,
    proxy: {
      '/api': { target: 'http://backend:3000' },
    },
  },
});

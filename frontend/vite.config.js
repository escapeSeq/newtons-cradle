import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Reload the whole page on any source change instead of hot-swapping modules.
 * The cradle keeps its simulation state (angles, pivots, velocities) in refs,
 * which Fast Refresh would preserve — so edits to physics/constants would not
 * visibly take effect until a manual refresh.
 */
const fullReloadOnChange = () => ({
  name: 'full-reload-on-change',
  handleHotUpdate({ server, file }) {
    server.config.logger.info(`page reload ${file}`, { timestamp: true })
    server.ws.send({ type: 'full-reload', path: '*' })
    return []
  },
})

export default defineConfig({
  plugins: [react(), fullReloadOnChange()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    watch: {
      // Needed for file-change events across the Docker bind mount.
      usePolling: true,
      interval: 200,
    },
  },
})

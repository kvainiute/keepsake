import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In local dev the FastAPI server runs on :8000 (see README).
// On Vercel, /api/* is routed to the Python function by vercel.json instead.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8000',
    },
  },
})

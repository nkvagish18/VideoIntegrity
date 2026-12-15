import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const certsDir = path.join(repoRoot, 'certs');
const certPath = path.join(certsDir, 'server.crt');
const keyPath = path.join(certsDir, 'server.key');

const disableHttps = process.env.FRAMESEAL_HTTP_ONLY === '1';
const hasHttpsCerts = !disableHttps && fs.existsSync(certPath) && fs.existsSync(keyPath);
const backendTarget = process.env.FRAMESEAL_BACKEND_URL || 'http://127.0.0.1:8000';
const wsTarget = backendTarget.replace(/^http/i, 'ws');

function attachForwardHeaders(proxyReq, req) {
  const remoteIp = req?.socket?.remoteAddress || '';
  if (remoteIp) {
    proxyReq.setHeader('X-Real-IP', remoteIp);
    proxyReq.setHeader('X-Forwarded-For', remoteIp);
  }
  if (hasHttpsCerts) {
    proxyReq.setHeader('X-Forwarded-Proto', 'https');
  }
}

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    ...(hasHttpsCerts
      ? {
          https: {
            key: fs.readFileSync(keyPath),
            cert: fs.readFileSync(certPath),
          },
        }
      : {}),
    proxy: {
      '/api': {
        target: backendTarget,
        changeOrigin: false,
        secure: false,
        configure: (proxy) => {
          proxy.on('proxyReq', attachForwardHeaders);
        },
      },
      '/health': {
        target: backendTarget,
        changeOrigin: false,
        secure: false,
        configure: (proxy) => {
          proxy.on('proxyReq', attachForwardHeaders);
        },
      },
      '/ws': {
        target: wsTarget,
        ws: true,
        changeOrigin: false,
        secure: false,
        configure: (proxy) => {
          proxy.on('proxyReqWs', attachForwardHeaders);
        },
      },
    },
  },
  preview: {
    port: 5173,
    host: true,
    ...(hasHttpsCerts
      ? {
          https: {
            key: fs.readFileSync(keyPath),
            cert: fs.readFileSync(certPath),
          },
        }
      : {}),
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks: {
          'motion-vendor': ['framer-motion', 'gsap'],
          'charts-vendor': ['recharts'],
          'three-vendor': ['three', '@react-three/fiber', '@react-three/drei/core/Line.js', '@react-three/drei/core/OrbitControls.js', '@react-three/drei/web/Html.js'],
        },
      },
    },
  },
});

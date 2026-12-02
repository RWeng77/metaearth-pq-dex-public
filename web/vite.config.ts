import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Signing-side code shared with the end-to-end tests. Its imports must resolve
    // to this app's node_modules, hence the dedupe list.
    alias: {
      '@shared': fileURLToPath(new URL('../e2e', import.meta.url)),
      // CosmJS carries its own older @noble/hashes, so this one cannot be deduped
      // wholesale; pin just the entry point the shared code imports.
      '@noble/hashes/sha2.js': fileURLToPath(new URL('./node_modules/@noble/hashes/sha2.js', import.meta.url)),
    },
    dedupe: [
      '@cosmjs/cosmwasm-stargate',
      '@cosmjs/proto-signing',
      '@cosmjs/stargate',
      '@cosmjs/tendermint-rpc',
      'cosmjs-types',
      '@noble/post-quantum',
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
    fs: { allow: ['..'] },
    // The local chain's RPC sends no CORS headers, so the browser reaches it through here.
    proxy: { '/local-rpc': { target: 'http://127.0.0.1:36657', rewrite: (path) => path.replace(/^\/local-rpc/, '') } },
  },
});

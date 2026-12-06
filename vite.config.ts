import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';

/** Gera o service worker (modo offline + isolamento de origem) com a lista de ficheiros do build. */
function serviceWorker(): Plugin {
  return {
    name: 'surgiplan-sw',
    apply: 'build',
    generateBundle(_opts, bundle) {
      // pré-carrega a aplicação; ficheiros grandes (motor de IA) ficam em cache só quando usados
      const files = Object.values(bundle)
        .filter((f) => !f.fileName.endsWith('.map'))
        .filter((f) => (f.type === 'chunk' ? f.code.length : (f.source as any).length) < 2_000_000)
        .map((f) => f.fileName)
        .filter((n) => n !== 'sw.js');
      const pre = ['./', ...files, 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
      const version = Date.now().toString(36);
      const code = readFileSync('src/pwa/sw.template.js', 'utf8').replace('__VERSION__', version).replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(pre));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: code });
    },
  };
}

// `vite build --mode artifact`: versão para alojamento com ficheiros ≤ 15 MB (sem WebGPU na IA:
// usa o ONNX Runtime só WebAssembly, ~11 MB em vez de ~22 MB)
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [serviceWorker()],
  worker: { format: 'es' },
  resolve: {
    alias:
      mode === 'artifact'
        ? [
            { find: /^(.*onnxruntime-web\/dist\/)ort\.webgpu\.min\.mjs$/, replacement: '$1ort.min.mjs' },
            { find: /^(.*onnxruntime-web\/dist\/ort-wasm-simd-threaded)\.jsep\.(wasm|mjs)(\?url)?$/, replacement: '$1.$2$3' },
          ]
        : [],
  },
  // isolamento de origem: permite WebAssembly multi-thread (SharedArrayBuffer) na IA
  server: { headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } },
  preview: { headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  build: {
    target: 'es2022',
    outDir: mode === 'artifact' ? 'dist-artifact' : 'dist',
    // a biblioteca 3D muda raramente: ficheiro próprio que fica em cache entre atualizações da app
    rollupOptions: { output: { manualChunks: (id: string) => (/node_modules\/three\//.test(id) ? 'three' : /node_modules\/(dicom-parser|jpeg-js)\//.test(id) ? 'dicom' : undefined) } },
    chunkSizeWarningLimit: 800,
  },
  test: { environment: 'node', testTimeout: 60000 },
}) as any);

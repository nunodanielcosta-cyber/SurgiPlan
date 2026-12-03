import { defineConfig } from 'vite';

// `vite build --mode artifact`: versão para alojamento com ficheiros ≤ 15 MB (sem WebGPU na IA:
// usa o ONNX Runtime só WebAssembly, ~11 MB em vez de ~22 MB)
export default defineConfig(({ mode }) => ({
  base: './',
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
  build: { target: 'es2022', outDir: mode === 'artifact' ? 'dist-artifact' : 'dist' },
  test: { environment: 'node', testTimeout: 60000 },
}) as any);

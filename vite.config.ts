import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';
import { resolveBuildMetadata } from './src/shared/config/build-metadata.resolver';

export default defineConfig(({mode}) => {
  const _env = loadEnv(mode, '.', '');
  void _env;
  const buildMetadata = resolveBuildMetadata({ repoRoot: __dirname });
  return {
    root: 'src/renderer',
    plugins: [vue(), tailwindcss()],
    define: {
      '__BUILD_COMMIT__': JSON.stringify(buildMetadata.commit),
      '__BUILD_COMMIT_FULL__': JSON.stringify(buildMetadata.commitFull),
      '__BUILD_COMMIT_SOURCE__': JSON.stringify(buildMetadata.commitSource),
      '__APP_VERSION__': JSON.stringify(buildMetadata.version),
    },
    resolve: {
      dedupe: ['vue', 'pinia', 'three'],
      alias: {
        '@': path.resolve(__dirname, './src/renderer'),
        '@shared': path.resolve(__dirname, './src/shared'),
      },
    },
    optimizeDeps: {
      include: [
        'vue',
        'pinia',
        'lucide-vue-next',
        'dompurify',
        'marked',
        'jsep',
        'litegraph.js',
        'three',
        'three/addons/utils/BufferGeometryUtils.js',
        'three/examples/jsm/lights/RectAreaLightUniformsLib.js',
        'three/examples/jsm/postprocessing/BokehPass.js',
        'three/examples/jsm/postprocessing/EffectComposer.js',
        'three/examples/jsm/postprocessing/GTAOPass.js',
        'three/examples/jsm/postprocessing/OutputPass.js',
        'three/examples/jsm/postprocessing/Pass.js',
        'three/examples/jsm/postprocessing/RenderPass.js',
        'three/examples/jsm/postprocessing/ShaderPass.js',
        'three/examples/jsm/postprocessing/UnrealBloomPass.js',
        'three/examples/jsm/shaders/CopyShader.js',
        'three/examples/jsm/shaders/FXAAShader.js',
        'three/examples/jsm/shaders/LuminosityHighPassShader.js',
      ],
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      allowedHosts: true,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {
      allowedHosts: true,
    },
    build: {
      outDir: '../../dist',
      emptyOutDir: true,
    }
  };
});

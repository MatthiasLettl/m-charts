import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { defineConfig, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

import { createWebgpuServerStreamResponse } from '../../api/webgpu-stream.ts';
import { createStaticPages } from './staticPages.ts';
import { WEBGPU_SERVER_STREAM_ENDPOINT } from './src/data/webgpuServerStreamProtocol.ts';

export default defineConfig({
  // The licenses of MapLibre and others ask for their text next to the code.
  build: { copyPublicDir: process.env.VITE_BROWSER_FIXTURES !== '1', license: { fileName: 'licenses.md' } },
  // They load with the first Parquet file or map. Finding them only then would reload the page in development.
  optimizeDeps: { include: ['hyparquet', 'hyparquet-compressors', 'maplibre-gl', 'pmtiles'] },
  plugins: [isolationPlugin(), react(), tailwindcss(), webgpuServerStreamDevelopmentPlugin(), staticPagesPlugin(), mapLicensePlugin()],
  resolve: {
    alias: {
      '@matthiaslettl/m-charts/plots': new URL('../../packages/m-charts/src/plots/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/client-data-view': new URL('../../packages/m-charts/src/client-data-view/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/plot-engine': new URL('../../packages/m-charts/src/plot-engine/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/plot-engine-webgpu': new URL('../../packages/m-charts/src/plot-engine-webgpu/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/m-scatter': new URL('../../packages/m-charts/src/m-scatter/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/m-scatter-webgpu': new URL('../../packages/m-charts/src/m-scatter-webgpu/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/m-parallel': new URL('../../packages/m-charts/src/m-parallel/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/m-parallel-webgpu': new URL('../../packages/m-charts/src/m-parallel-webgpu/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/m-histogram-webgpu': new URL('../../packages/m-charts/src/m-histogram-webgpu/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/m-histogram': new URL('../../packages/m-charts/src/m-histogram/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/scatter': new URL('../../packages/m-charts/src/m-scatter/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/parallel': new URL('../../packages/m-charts/src/m-parallel/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts/histogram': new URL('../../packages/m-charts/src/m-histogram/index.ts', import.meta.url).pathname,
      '@matthiaslettl/m-charts': new URL('../../packages/m-charts/src/index.ts', import.meta.url).pathname,
    },
  },
});

/**
 * The workers of a page may only share memory when nothing from another origin gets in without its consent.
 * `vercel.json` sends the same headers, and neither sends them with the documentation.
 */
function isolationPlugin(): Plugin {
  const isolate = ({ middlewares }: { readonly middlewares: Connect.Server }) => {
    middlewares.use((request, response, next) => {
      if (!/^\/docs(?:[/?]|$)/u.test(request.url ?? '/')) {
        response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      }
      next();
    });
  };
  return { name: 'm-charts-isolation', configurePreviewServer: isolate, configureServer: isolate };
}

/** The npm package declares BSD-3-Clause but ships without its notice.
 * https://github.com/protomaps/PMTiles/blob/3b10e67edb65c6b04549f74c0279cef8328d859c/LICENSE */
function mapLicensePlugin(): Plugin {
  return {
    name: 'm-charts-map-license',
    apply: 'build',
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const licenses = bundle['licenses.md'];
        if (licenses?.type !== 'asset' || typeof licenses.source !== 'string') throw new Error('Missing demo licences.');
        if (!licenses.source.includes('Copyright 2021 Protomaps LLC')) {
          const notice = await readFile(new URL('./pmtiles-LICENSE.txt', import.meta.url), 'utf8');
          licenses.source = licenses.source.replace(/^(## pmtiles - .*?)$/mu, `$1\n\n${notice}`);
        }
        if (!licenses.source.includes('Copyright 2021 Protomaps LLC')) throw new Error('Missing PMTiles licence.');
      },
    },
  };
}

function staticPagesPlugin(): Plugin {
  return {
    name: 'm-charts-static-pages',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const index = bundle['index.html'];
      if (index?.type !== 'asset') throw new Error('The build has no index.html.');
      const { 'index.html': indexHtml, ...files } = createStaticPages(String(index.source));
      index.source = indexHtml!;
      for (const [fileName, source] of Object.entries(files)) {
        this.emitFile({ fileName, source, type: 'asset' });
      }
    },
  };
}

function webgpuServerStreamDevelopmentPlugin(): Plugin {
  return {
    name: 'm-charts-webgpu-server-stream-development',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const requestUrl = new URL(request.url ?? '/', 'http://localhost');
        if (requestUrl.pathname !== WEBGPU_SERVER_STREAM_ENDPOINT) {
          next();
          return;
        }
        const controller = new AbortController();
        request.once('aborted', () => controller.abort());
        response.once('close', () => {
          if (!response.writableEnded) controller.abort();
        });
        const webRequest = new Request(requestUrl, {
          method: request.method ?? 'GET',
          signal: controller.signal,
        });
        try {
          await writeWebResponse(
            response,
            createWebgpuServerStreamResponse(webRequest),
          );
        } catch (error) {
          if (controller.signal.aborted) return;
          next(error);
        }
      });
    },
  };
}

async function writeWebResponse(
  target: ServerResponse,
  source: Response,
): Promise<void> {
  target.statusCode = source.status;
  source.headers.forEach((value, key) => target.setHeader(key, value));
  if (source.body === null) {
    target.end();
    return;
  }
  const reader = source.body.getReader();
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      if (!target.write(result.value)) {
        await new Promise<void>((resolve) => target.once('drain', resolve));
      }
    }
    target.end();
  } finally {
    reader.releaseLock();
  }
}

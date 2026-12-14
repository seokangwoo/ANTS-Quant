import {handleApiRequest} from './src/api/marketApi';

export interface WorkerAssetsBinding {
  fetch: (request: Request | string) => Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: WorkerAssetsBinding;
  [key: string]: unknown;
}

export interface WorkerExecutionContext {
  waitUntil: (promise: Promise<unknown>) => void;
  passThroughOnException?: () => void;
}

function getEdgeCache(): Cache | null {
  try {
    if (typeof caches === 'undefined') return null;
    const cfCaches = caches as CacheStorage & {default?: Cache};
    return cfCaches.default ?? null;
  } catch {
    return null;
  }
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/') || url.pathname === '/api') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          },
        });
      }

      const isCacheableGet =
        request.method === 'GET' &&
        url.pathname !== '/api/health' &&
        url.searchParams.get('refresh') !== '1';

      const edgeCache = isCacheableGet ? getEdgeCache() : null;
      if (edgeCache) {
        try {
          const cached = await edgeCache.match(request);
          if (cached) return cached;
        } catch {
          // Ignore edge cache read failures and continue to live API handler
        }
      }

      const response = await handleApiRequest(request, {
        subrequestSafe: true,
        waitUntil: (promise) => ctx.waitUntil(promise),
      });

      if (edgeCache && response.status === 200) {
        try {
          const headers = new Headers(response.headers);
          headers.set('Cache-Control', 'public, max-age=180');
          const cacheCopy = new Response(response.clone().body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
          ctx.waitUntil(edgeCache.put(request, cacheCopy));
        } catch {
          // Ignore edge cache write failures
        }
      }

      return response;
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('ASSETS binding is not configured.', {status: 404});
  },
};

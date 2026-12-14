import {handleApiRequest} from '../../src/api/marketApi';

interface PagesContext {
  request: Request;
  env: Record<string, unknown>;
  params: Record<string, string | string[]>;
  waitUntil: (promise: Promise<unknown>) => void;
  next: () => Promise<Response>;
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

export async function onRequest(context: PagesContext): Promise<Response> {
  const {request} = context;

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

  const url = new URL(request.url);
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
      // Ignore edge cache errors and fall through to live handler
    }
  }

  const response = await handleApiRequest(request, {
    subrequestSafe: true,
    waitUntil: (promise) => context.waitUntil(promise),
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
      context.waitUntil(edgeCache.put(request, cacheCopy));
    } catch {
      // Ignore edge cache write failures
    }
  }

  return response;
}

import 'dotenv/config';
import express, {
  type Request as ExpressRequest,
  type Response as ExpressResponse,
} from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {handleApiRequest} from './src/api/marketApi.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

async function toWebRequest(req: ExpressRequest): Promise<Request> {
  const host = req.headers.host || `localhost:${PORT}`;
  let url: URL;
  try {
    url = new URL(req.originalUrl, `http://${host}`);
  } catch {
    url = new URL(req.originalUrl || '/', `http://localhost:${PORT}`);
  }

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  let body: string | undefined;
  if (hasBody && req.body !== undefined) {
    body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
  }

  return new Request(url.toString(), {
    method,
    headers,
    ...(body !== undefined ? {body} : {}),
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '256kb'}));

  app.use('/api', async (req: ExpressRequest, res: ExpressResponse) => {
    try {
      const webReq = await toWebRequest(req);
      const apiResp = await handleApiRequest(webReq, {subrequestSafe: false});

      res.status(apiResp.status);
      apiResp.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const buf = Buffer.from(await apiResp.arrayBuffer());
      res.send(buf);
    } catch {
      res.status(500).json({error: '내부 API 처리 중 오류가 발생했습니다.'});
    }
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/.*/, (_req: ExpressRequest, res: ExpressResponse) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Not built');
      }
    });
  } else {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Quantitative Analysis server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

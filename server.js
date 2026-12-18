// Servidor sin dependencias: sirve la web y hace de puente con Yahoo Finance
// (el navegador no puede llamar a Yahoo directamente por CORS).
// Tus posiciones NO pasan por aquí: se guardan solo en tu navegador.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDiag } from './lib/diag.js';
import { handleChart, handleIntraday, handleQuotes, handleSearch } from './lib/handlers.js';

const PUBLIC = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 3000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/quotes') {
      const { status, body } = await handleQuotes(url.searchParams);
      return send(res, status, body);
    }
    if (url.pathname === '/api/intraday') {
      const { status, body } = await handleIntraday(url.searchParams);
      return send(res, status, body);
    }
    if (url.pathname === '/api/diag') {
      const body = await runDiag();
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(body, null, 2));
    }
    if (url.pathname === '/api/chart') {
      const { status, body } = await handleChart(url.searchParams);
      return send(res, status, body);
    }
    if (url.pathname === '/api/search') {
      const { status, body } = await handleSearch(url.searchParams);
      return send(res, status, body);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Método no permitido' });

    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\]|\.\.)+/, '');
    const file = join(PUBLIC, rel || 'index.html');
    if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Prohibido' });
    try {
      const data = await readFile(file);
      return send(res, 200, data, TYPES[extname(file)] || 'application/octet-stream');
    } catch {
      return send(res, 404, 'No encontrado', 'text/plain; charset=utf-8');
    }
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Error interno' });
  }
});

// Un error inesperado no debe tumbar la app entera: se registra y se sigue.
process.on('unhandledRejection', (e) => console.error('Promesa sin capturar:', e));
process.on('uncaughtException', (e) => console.error('Excepción sin capturar:', e));
server.requestTimeout = 30_000;
server.headersTimeout = 35_000;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => console.log(`Patrimonio en http://localhost:${PORT}`));
}

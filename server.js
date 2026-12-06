// Helyi futtatás teszteléshez: npm run dev  (a .env fájlból olvassa a beállításokat)
import http from 'node:http';
import { handle } from './lib/router.js';

const port = Number(process.env.PORT || 7000);
http.createServer(handle).listen(port, () => {
  const t = process.env.ADDON_TOKEN ? `/${process.env.ADDON_TOKEN}` : '';
  console.log(`Addon fut: http://localhost:${port}${t}/manifest.json`);
});

// Helyi futtatás teszteléshez: npm run dev  (a .env fájlból olvassa a beállításokat)
import http from 'node:http';
import { handle } from './lib/router.js';

const port = Number(process.env.PORT || 7000);
// Token nélkül csak erről a gépről érhető el.
const host = process.env.ADDON_TOKEN ? process.env.HOST : '127.0.0.1';
http.createServer(handle).listen(port, host, () => {
  const t = process.env.ADDON_TOKEN ? '/<ADDON_TOKEN>' : ''; // a token nem kerül a naplóba
  console.log(`Addon fut: http://localhost:${port}${t}/manifest.json`);
});

// Local test server: LOCAL_SQLITE=./local.db node server.js
import http from 'node:http';
import { safeHandle } from './lib/router.js';

const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => safeHandle(req, res)).listen(port, () => console.log(`http://localhost:${port}`));

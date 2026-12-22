import { safeHandle } from '../lib/router.js';

export default async function handler(req, res) {
  await safeHandle(req, res);
}

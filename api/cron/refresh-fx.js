import { handleApiRequest } from '../../lib/router.js';

export default async function handler(req, res) {
  req.url = '/api/cron/refresh-fx';
  return handleApiRequest(req, res);
}

import type { RequestHandler } from 'express';
import { digest, Fault } from '../core.js';
import { pool } from '../repositories/db.js';
import { demoSeller } from '../config.js';

export function panelAccess(role: 'admin' | 'seller', localDemo = false): RequestHandler {
  return async (req, res, next) => {
    const host = req.get('host') ?? '';
    const origin = req.get('origin');
    if (
      req.get('x-pix-panel') !== '1' ||
      (origin && origin !== req.protocol + '://' + host) ||
      req.get('sec-fetch-site') === 'cross-site'
    )
      throw new Fault(403, 'forbidden');
    const header = req.get('authorization');
    if (
      !header &&
      role === 'seller' &&
      localDemo &&
      ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') &&
      /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
    ) {
      res.locals.actor = process.env.SELLER_ID ?? demoSeller;
    } else {
      const token = /^Bearer ([A-Za-z0-9_-]{32,160})$/.exec(header ?? '')?.[1];
      if (!token) throw new Fault(401, 'unauthorized');
      const user = (
        await pool.query('SELECT id,role FROM users WHERE token_hash=$1', [digest(token)])
      ).rows[0];
      if (!user) throw new Fault(401, 'unauthorized');
      if (user.role !== role) throw new Fault(403, 'forbidden');
      res.locals.actor = user.id;
    }
    next();
  };
}

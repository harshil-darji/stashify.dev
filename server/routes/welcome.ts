// OWNER: S19 app-shell. POST /api/welcome: seed the one-time welcome note (idempotent).
import { Router } from 'express';
import { currentUser, h, type Ctx } from '../lib/http';
import { ROUTES, type WelcomeResponse } from '../../shared/api';
import { seedWelcome } from '../welcome/seed';

export function welcomeRouter(ctx: Ctx): Router {
  const r = Router();
  r.post(
    ROUTES.welcome,
    h((_req, res) => {
      const user = currentUser(res);
      const out: WelcomeResponse = seedWelcome(ctx, user.id);
      res.json(out);
    }),
  );
  return r;
}

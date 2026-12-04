import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { ACTIONS, RfiAction } from '../domain/stateMachine';
import { AppError } from '../errors';
import { authenticate } from '../middleware/auth';
import * as admin from '../services/adminService';
import { SESSION_COOKIE, login, sessionCookieOptions } from '../services/authService';
import * as progress from '../services/progressService';
import { weeklyReportPdf } from '../services/reportService';
import * as rfis from '../services/rfiService';
import { loadLayers } from '../services/context';
import { reader } from '../db';

const id = (v: unknown, what = 'id'): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(400, 'VALIDATION', `Bad ${what}`);
  return n;
};
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length ? v : undefined);

export function apiRouter(): Router {
  const r = Router();

  // ----- auth (public) -----
  const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
  r.post('/auth/login', loginLimiter, async (req, res) => {
    const { token, actor } = await login(req.body?.username, req.body?.password);
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
    res.json({ user: actor, token });
  });
  r.post('/auth/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });
  r.get('/health', (_req, res) => res.json({ ok: true }));

  // Everything below needs a signed-in user.
  r.use(authenticate);
  const actor = (req: any) => req.actor;

  r.get('/auth/me', (req, res) => res.json({ user: actor(req), clock: admin.clockState() }));

  // ----- reference data -----
  r.get('/layers', async (_req, res) => res.json(await loadLayers(reader)));
  r.get('/packages', async (req, res) => res.json(await admin.listPackages(actor(req))));
  r.get('/overview', async (req, res) => res.json(await progress.overview(actor(req))));

  // ----- RFIs -----
  r.get('/rfis', async (req, res) => {
    const q = req.query;
    res.json(
      await rfis.listRfis(actor(req), {
        packageId: q.packageId ? id(q.packageId, 'packageId') : undefined,
        layer: str(q.layer),
        status: str(q.status),
        q: str(q.q),
        atRisk: q.atRisk === 'true',
        overdue: q.overdue === 'true',
        limit: q.limit ? Number(q.limit) : undefined,
      }),
    );
  });
  r.post('/rfis/validate', async (req, res) => res.json(await rfis.previewRange(actor(req), req.body ?? {})));
  r.post('/rfis', async (req, res) => res.status(201).json(await rfis.createRfi(actor(req), req.body)));
  r.get('/rfis/:id', async (req, res) => res.json(await rfis.getRfi(actor(req), id(req.params.id))));
  r.patch('/rfis/:id', async (req, res) => res.json(await rfis.updateDraft(actor(req), id(req.params.id), req.body)));
  r.delete('/rfis/:id', async (req, res) => {
    await rfis.deleteDraft(actor(req), id(req.params.id));
    res.status(204).end();
  });
  r.post('/rfis/:id/actions/:action', async (req, res) => {
    const action = req.params.action.replace('-', '_') as RfiAction;
    if (!ACTIONS.includes(action)) throw new AppError(400, 'UNKNOWN_ACTION', `Unknown action "${req.params.action}"`);
    res.json(await rfis.act(actor(req), id(req.params.id), action, req.body));
  });

  // ----- package progress -----
  r.get('/packages/:id/strip', async (req, res) => res.json(await progress.getStrip(actor(req), id(req.params.id), str(req.query.asOf))));
  r.get('/packages/:id/progress', async (req, res) =>
    res.json(await progress.getProgress(actor(req), id(req.params.id), str(req.query.asOf))),
  );
  r.get('/packages/:id/stretch', async (req, res) =>
    res.json(
      await progress.stretchDetails(actor(req), id(req.params.id), String(req.query.layer ?? ''), Number(req.query.from), Number(req.query.to)),
    ),
  );
  r.get('/packages/:id/planned-vs-actual', async (req, res) => res.json(await progress.plannedVsActual(actor(req), id(req.params.id))));
  r.get('/packages/:id/stuck', async (req, res) => res.json(await progress.getStuck(actor(req), id(req.params.id))));
  r.get('/packages/:id/plan', async (req, res) => res.json(await progress.getPlan(actor(req), id(req.params.id))));
  r.post('/packages/:id/plan', async (req, res) =>
    res.json(await progress.uploadPlan(actor(req), id(req.params.id), req.body?.csv, req.body?.fileName)),
  );
  r.get('/packages/:id/revocations', async (req, res) => res.json(await rfis.listRevocations(actor(req), id(req.params.id))));
  r.post('/packages/:id/revocations', async (req, res) => res.status(201).json(await rfis.revokeApproval(actor(req), id(req.params.id), req.body)));
  r.get('/packages/:id/report.pdf', async (req, res) => {
    const pdf = await weeklyReportPdf(actor(req), id(req.params.id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="weekly-progress-${req.params.id}.pdf"`);
    res.send(pdf);
  });

  // ----- admin -----
  r.post('/packages', async (req, res) => res.status(201).json(await admin.createPackage(actor(req), req.body)));
  r.patch('/packages/:id', async (req, res) => res.json(await admin.updatePackage(actor(req), id(req.params.id), req.body)));
  r.patch('/layers/:id', async (req, res) => res.json(await admin.updateLayer(actor(req), id(req.params.id), req.body)));
  r.post('/layers/order', async (req, res) => res.json(await admin.reorderLayers(actor(req), req.body)));
  r.get('/companies', async (_req, res) => res.json(await admin.listCompanies()));
  r.post('/companies', async (req, res) => res.status(201).json(await admin.createCompany(actor(req), req.body)));
  r.get('/users', async (req, res) => res.json(await admin.listUsers(actor(req))));
  r.post('/users', async (req, res) => res.status(201).json(await admin.createUser(actor(req), req.body)));
  r.patch('/users/:id', async (req, res) => res.json(await admin.updateUser(actor(req), id(req.params.id), req.body)));
  r.get('/settings', async (_req, res) => res.json(await admin.getSettings()));
  r.patch('/settings', async (req, res) => res.json(await admin.updateSettings(actor(req), req.body)));
  r.get('/clock', (_req, res) => res.json(admin.clockState()));
  r.post('/clock', async (req, res) => res.json(await admin.setClock(actor(req), req.body)));
  r.get('/audit', async (req, res) =>
    res.json(
      await admin.listAudit(actor(req), {
        entity: str(req.query.entity),
        entityId: str(req.query.entityId),
        user: str(req.query.user),
        action: str(req.query.action),
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        before: req.query.before ? Number(req.query.before) : undefined,
      }),
    ),
  );

  r.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'No such API endpoint')));
  return r;
}

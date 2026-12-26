import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import Lead, { FOLLOW_UP_ACTIONS, ILead, LEAD_STATUSES } from './models/Lead';
import { User } from './models/User';
import * as leads from './services/leadService';
import { env } from './config/env';
import { formatDate, formatDateTime, istDateKey } from './utils/ist';
import { escapeRegex } from './utils/text';

/**
 * Claude connector: lets the owner say "Riya asked about a newborn shoot, call her in two months"
 * and have it land in the CRM. It can only reach enquiries: no money, no deleting.
 */
const brief = (l: ILead) => ({
  id: String(l._id), name: l.clientName, phone: l.phoneNumber, instagram: l.instaId || undefined, stage: l.status, type: l.eventType,
  source: l.source, budget: l.budget, nextFollowUp: l.nextFollowUpDate ? `${istDateKey(l.nextFollowUpDate)} (${l.followUpAction})` : null,
  followUpNote: l.followUpNote || undefined, lostReason: l.lostReason || undefined, notes: l.notes || undefined,
  meetings: l.meetings.filter((m) => m.status === 'Scheduled').map((m) => `${formatDateTime(m.scheduledAt)} ${m.location}`.trim()),
  recent: l.activities.slice(-4).map((a) => `${formatDate(a.at)} ${a.type}: ${a.note}`),
});
const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const guarded = <T>(fn: (args: T) => Promise<unknown>) => async (args: T) => {
  try {
    return reply(await fn(args));
  } catch (error) {
    const extra = error instanceof leads.LeadError ? error.extra : {};
    return { ...reply({ error: error instanceof Error ? error.message : 'Something went wrong', ...extra }), isError: true };
  }
};

const buildServer = (actor: leads.Actor): McpServer => {
  const server = new McpServer({ name: 'kairos-crm', version: '1.0.0' }, {
    instructions: `Kairos Studio's enquiry CRM. Dates are Indian dates. Today is ${istDateKey()}. Find a lead before changing it, and ask if several match.`,
  });
  // The SDK's generic types are very deep; the zod schemas below still check every call at run time.
  const tool = (name: string, description: string, inputSchema: z.ZodRawShape, readOnly: boolean, fn: (args: any) => Promise<unknown>) =>
    (server.registerTool as any)(name, { description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: false } }, guarded(fn));

  const followUp = {
    nextFollowUpDate: day.optional().describe('Date to contact them next'),
    followUpAction: z.enum(FOLLOW_UP_ACTIONS).optional(),
    followUpNote: z.string().optional().describe('What to talk about then'),
  };
  tool('add_lead', 'Save a new enquiry. Reminder emails go out 4 days before, 1 day before and on the follow-up date.', {
    clientName: z.string(), phoneNumber: z.string().optional(), instaId: z.string().optional(),
    source: z.string().optional().describe('Instagram, WhatsApp, Phone Call, Meta Ads, Google, Referral, Exhibition or other'),
    eventType: z.string().optional().describe('Newborn, Maternity, Birthday, Corporate, Product, Influencer, Wedding, Interior or other'),
    eventDate: day.optional(), eventLocation: z.string().optional(), budget: z.number().optional(), notes: z.string().optional(),
    status: z.enum(LEAD_STATUSES).optional().describe('Later = asked to be contacted after some weeks or months'),
    allowDuplicate: z.boolean().optional().describe('Only true if the user confirmed a second entry for the same number'),
    ...followUp,
  }, false, async (a) => brief(await leads.createLead(a, actor)));

  tool('find_leads', 'Search enquiries by name, phone, notes or stage.', {
    text: z.string().optional(), status: z.enum(LEAD_STATUSES).optional(),
  }, true, async ({ text, status }) => {
    const filter: any = status ? { status } : {};
    if (text) {
      const like = { $regex: escapeRegex(text), $options: 'i' };
      filter.$or = [{ clientName: like }, { phoneNumber: like }, { instaId: like }, { notes: like }];
    }
    return (await Lead.find(filter).sort({ updatedAt: -1 }).limit(25)).map(brief);
  });

  tool('get_agenda', 'Who to contact: overdue, today and the next 7 days, plus meetings and enquiries with no next date.', {}, true, async () => {
    const a = await leads.getAgenda();
    return {
      overdue: a.overdue.map((x) => ({ ...brief(x.lead), daysLate: -x.days })), today: a.today.map((x) => brief(x.lead)),
      upcoming: a.upcoming.map((x) => brief(x.lead)),
      meetings: a.meetings.map((x) => ({ name: x.lead.clientName, at: formatDateTime(x.meeting.scheduledAt), place: x.meeting.location })),
      noNextDate: a.unplanned.map((l) => ({ id: String(l._id), name: l.clientName, stage: l.status })),
    };
  });

  tool('log_contact', 'Record a call, message or meeting that happened, or a note. Can also change the stage and set the next date.', {
    leadId: z.string(), type: z.enum(['call', 'whatsapp', 'email', 'meeting', 'note']), note: z.string(),
    status: z.enum(LEAD_STATUSES).optional(), lostReason: z.string().optional(), ...followUp,
  }, false, async ({ leadId, ...a }) => brief(await leads.logActivity(leadId, a, actor)));

  tool('update_lead', 'Change details, stage or follow-up date of an enquiry.', {
    leadId: z.string(), clientName: z.string().optional(), phoneNumber: z.string().optional(), instaId: z.string().optional(),
    source: z.string().optional(), eventType: z.string().optional(), eventDate: day.optional(), eventLocation: z.string().optional(),
    budget: z.number().optional(), notes: z.string().optional().describe('Replaces the existing notes'),
    status: z.enum(LEAD_STATUSES).optional(), lostReason: z.string().optional(), ...followUp,
  }, false, async ({ leadId, ...a }) => brief(await leads.updateLead(leadId, a, actor)));

  tool('add_meeting', 'Fix a meeting with an enquiry.', {
    leadId: z.string(), date: day, time: z.string().regex(/^\d{2}:\d{2}$/).describe('24-hour India time, HH:MM'),
    location: z.string().optional(), agenda: z.string().optional(),
  }, false, async ({ leadId, date, time, ...a }) =>
    brief(await leads.addMeeting(leadId, { ...a, scheduledAt: `${date}T${time}:00+05:30` }, actor)));

  return server;
};

const matches = (given: string): boolean => {
  const hash = (v: string) => crypto.createHash('sha256').update(v).digest();
  return env.MCP_SECRET.length >= 24 && crypto.timingSafeEqual(hash(given), hash(env.MCP_SECRET));
};

export const mcpRouter = Router();
mcpRouter.use(rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }));
mcpRouter.post('/:secret', async (req: Request, res: Response) => {
  if (!matches(req.params.secret)) { res.status(404).end(); return; }
  const owner = await User.findOne({ role: 'admin', isActive: { $ne: false } }).sort({ createdAt: 1 });
  if (!owner) { res.status(503).end(); return; }
  const server = buildServer({ id: String(owner._id), name: `${owner.name} (Claude)` });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req as any, res as any, req.body);
});
mcpRouter.all('/:secret', (_req, res) => { res.status(405).set('Allow', 'POST').end(); });

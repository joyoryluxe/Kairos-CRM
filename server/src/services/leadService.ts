import Lead, {
  ACTIVITY_TYPES, ActivityType, CLOSED_STATUSES, FOLLOW_UP_ACTIONS, FollowUpAction, ILead, LEAD_STATUSES, LeadStatus,
} from '../models/Lead';
import { syncCalendarEvent } from './calendarSync';
import { addDaysToKey, formatDate, formatDateTime, istDateKey, istDaysUntil } from '../utils/ist';
import { whatsappNumber } from '../utils/text';

export class LeadError extends Error {
  constructor(message: string, public statusCode = 400, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export interface Actor { id: string; name?: string }

const EDITABLE = [
  'clientName', 'phoneNumber', 'email', 'instaId', 'source', 'inquiryDate', 'eventType', 'eventDate',
  'eventLocation', 'budget', 'notes',
] as const;

const isClosed = (status: LeadStatus) => CLOSED_STATUSES.includes(status);
const parseDate = (value: unknown, label: string): Date | null => {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(value as string);
  if (isNaN(d.getTime())) throw new LeadError(`${label} is not a valid date`);
  return d;
};
const log = (lead: ILead, type: ActivityType, note: string, by?: string) => {
  lead.activities.push({ type, note, at: new Date(), by: by || '' });
};

export const findLead = async (id: string): Promise<ILead> => {
  if (!/^[a-f\d]{24}$/i.test(id)) throw new LeadError('Lead not found', 404);
  const lead = await Lead.findById(id);
  if (!lead) throw new LeadError('Lead not found', 404);
  return lead;
};

const setFollowUp = (lead: ILead, data: any, by?: string, silent = false) => {
  if ('followUpAction' in data && data.followUpAction) {
    if (!FOLLOW_UP_ACTIONS.includes(data.followUpAction)) throw new LeadError('Unknown follow-up type');
    lead.followUpAction = data.followUpAction as FollowUpAction;
  }
  if ('followUpNote' in data) lead.followUpNote = String(data.followUpNote ?? '');
  if ('nextFollowUpDate' in data) {
    const next = parseDate(data.nextFollowUpDate, 'Follow-up date');
    const before = lead.nextFollowUpDate ? istDateKey(lead.nextFollowUpDate) : '';
    const after = next ? istDateKey(next) : '';
    if (before !== after) {
      lead.nextFollowUpDate = next;
      lead.followUpSetAt = next ? new Date() : null;
      if (next && !silent) {
        log(lead, 'followup', `Next follow-up: ${formatDate(next)} (${lead.followUpAction || 'Call'})${lead.followUpNote ? ` – ${lead.followUpNote}` : ''}`, by);
      }
      if (!next) lead.followUpNote = '';
    }
  }
};

const setStatus = (lead: ILead, status: LeadStatus, reason: string | undefined, by?: string) => {
  if (!LEAD_STATUSES.includes(status)) throw new LeadError('Unknown stage');
  if (lead.status !== status) {
    const from = lead.status;
    lead.status = status;
    log(lead, 'status', `${from} → ${status}${status === 'Lost' && reason ? ` (${reason})` : ''}`, by);
  }
  if (status === 'Lost') {
    if (reason !== undefined) lead.lostReason = reason;
  } else {
    lead.lostReason = '';
  }
  // A won or lost enquiry needs no more reminders.
  if (isClosed(status)) {
    lead.nextFollowUpDate = null;
    lead.followUpSetAt = null;
    lead.followUpNote = '';
  }
};

/** Keeps this lead's follow-up, event and meetings in Google Calendar, then stores the event ids. */
export const saveAndSync = async (lead: ILead): Promise<ILead> => {
  await lead.save();
  const phone = `Phone: ${lead.phoneNumber || '—'}`;
  const followUp = lead.nextFollowUpDate && !isClosed(lead.status) ? istDateKey(lead.nextFollowUpDate) : null;
  const followUpId = await syncCalendarEvent(
    lead.followUpCalendarEventId,
    followUp
      ? {
          summary: `📞 ${lead.followUpAction || 'Call'}: ${lead.clientName}`,
          description: `${lead.eventType} enquiry – ${lead.status}\n${phone}${lead.followUpNote ? `\n${lead.followUpNote}` : ''}`,
          start: new Date(`${followUp}T00:00:00Z`),
          end: new Date(`${addDaysToKey(followUp, 1)}T00:00:00Z`),
          allDay: true,
        }
      : null
  );
  let changed = followUpId !== (lead.followUpCalendarEventId || undefined);
  lead.followUpCalendarEventId = followUpId;

  for (const m of lead.meetings) {
    // Finished meetings stay in the calendar as history; only cancelled ones are removed.
    if (m.status === 'Done') continue;
    const id = await syncCalendarEvent(
      m.googleCalendarEventId,
      m.status === 'Scheduled'
        ? {
            summary: `🤝 Meeting: ${lead.clientName}`,
            description: `${lead.eventType} enquiry\n${phone}${m.agenda ? `\n${m.agenda}` : ''}`,
            location: m.location || undefined,
            start: m.scheduledAt,
            end: new Date(m.scheduledAt.getTime() + 60 * 60 * 1000),
          }
        : null
    );
    if (id !== (m.googleCalendarEventId || undefined)) {
      m.googleCalendarEventId = id;
      changed = true;
    }
  }
  if (changed) await lead.save();
  return lead;
};

export const findDuplicate = async (phone?: string): Promise<ILead | null> => {
  const digits = whatsappNumber(phone);
  if (!digits) return null;
  const leads = await Lead.find({ status: { $nin: CLOSED_STATUSES } }).select('clientName phoneNumber status');
  return leads.find((l) => whatsappNumber(l.phoneNumber) === digits) || null;
};

export const createLead = async (body: any, actor: Actor): Promise<ILead> => {
  if (!String(body.clientName ?? '').trim()) throw new LeadError('Name is required');
  if (!body.allowDuplicate) {
    const existing = await findDuplicate(body.phoneNumber);
    if (existing) {
      throw new LeadError(`This number is already saved as "${existing.clientName}" (${existing.status}).`, 409, {
        duplicate: { _id: existing._id, clientName: existing.clientName, status: existing.status },
      });
    }
  }
  const lead = new Lead({ user: actor.id, clientName: body.clientName });
  applyFields(lead, body);
  if (body.status) {
    if (!LEAD_STATUSES.includes(body.status)) throw new LeadError('Unknown stage');
    lead.status = body.status;
    if (body.status === 'Lost') lead.lostReason = body.lostReason || '';
  }
  log(lead, 'created', `Enquiry added (${lead.source})`, actor.name);
  if (!isClosed(lead.status)) setFollowUp(lead, body, actor.name);
  return saveAndSync(lead);
};

const applyFields = (lead: ILead, body: any) => {
  for (const f of EDITABLE) {
    if (!(f in body) || body[f] === undefined) continue;
    let value = body[f];
    if (f === 'eventDate') value = parseDate(value, 'Event date');
    if (f === 'inquiryDate') value = parseDate(value, 'Enquiry date') || new Date();
    if (f === 'budget') {
      value = value === '' || value === null ? undefined : Number(value);
      if (value !== undefined && (isNaN(value) || value < 0)) throw new LeadError('Budget must be a number');
    }
    if ((f === 'source' || f === 'eventType') && !value) value = 'Other';
    (lead as any)[f] = value;
  }
};

export const updateLead = async (id: string, body: any, actor: Actor): Promise<ILead> => {
  const lead = await findLead(id);
  applyFields(lead, body);
  if (body.status) setStatus(lead, body.status, body.lostReason, actor.name);
  else if ('lostReason' in body && lead.status === 'Lost') lead.lostReason = body.lostReason || '';
  if (!isClosed(lead.status)) setFollowUp(lead, body, actor.name);
  return saveAndSync(lead);
};

/** "I called / messaged them, this is what happened, and this is when I talk to them next." */
export const logActivity = async (id: string, body: any, actor: Actor): Promise<ILead> => {
  const lead = await findLead(id);
  const type = (body.type || 'note') as ActivityType;
  if (!ACTIVITY_TYPES.includes(type)) throw new LeadError('Unknown activity type');
  const note = String(body.note ?? '').trim();
  const contacted = ['call', 'whatsapp', 'email', 'meeting'].includes(type);
  if (type === 'note' && !note && !('nextFollowUpDate' in body) && !body.status) throw new LeadError('Write a note first');

  if (contacted || note) log(lead, type, note, actor.name);
  if (contacted) {
    lead.lastContactedDate = new Date();
    // The follow-up that was due has now happened.
    if (!('nextFollowUpDate' in body) && lead.nextFollowUpDate && istDaysUntil(lead.nextFollowUpDate) <= 0) {
      setFollowUp(lead, { nextFollowUpDate: null });
    }
    if (lead.status === 'New' && !body.status) setStatus(lead, 'Contacted', undefined, actor.name);
  }
  if (body.status) setStatus(lead, body.status, body.lostReason, actor.name);
  if (!isClosed(lead.status)) setFollowUp(lead, body, actor.name);
  return saveAndSync(lead);
};

export const addMeeting = async (id: string, body: any, actor: Actor): Promise<ILead> => {
  const lead = await findLead(id);
  const when = parseDate(body.scheduledAt, 'Meeting time');
  if (!when) throw new LeadError('Choose the meeting date and time');
  lead.meetings.push({
    scheduledAt: when, location: body.location || '', agenda: body.agenda || '', status: 'Scheduled', outcome: '',
  });
  log(lead, 'meeting', `Meeting fixed: ${formatDateTime(when)}${body.location ? ` at ${body.location}` : ''}`, actor.name);
  return saveAndSync(lead);
};

export const updateMeeting = async (id: string, meetingId: string, body: any, actor: Actor): Promise<ILead> => {
  const lead = await findLead(id);
  const meeting = lead.meetings.find((m) => String(m._id) === meetingId);
  if (!meeting) throw new LeadError('Meeting not found', 404);
  if ('scheduledAt' in body) {
    const when = parseDate(body.scheduledAt, 'Meeting time');
    if (!when) throw new LeadError('Choose the meeting date and time');
    if (when.getTime() !== meeting.scheduledAt.getTime()) {
      log(lead, 'meeting', `Meeting moved to ${formatDateTime(when)}`, actor.name);
      meeting.scheduledAt = when;
    }
  }
  if ('location' in body) meeting.location = body.location || '';
  if ('agenda' in body) meeting.agenda = body.agenda || '';
  if ('outcome' in body) meeting.outcome = body.outcome || '';
  if (body.status && body.status !== meeting.status) {
    if (!['Scheduled', 'Done', 'Cancelled'].includes(body.status)) throw new LeadError('Unknown meeting status');
    meeting.status = body.status;
    if (body.status === 'Done') {
      lead.lastContactedDate = new Date();
      log(lead, 'meeting', `Meeting done${meeting.location ? ` at ${meeting.location}` : ''}${meeting.outcome ? `: ${meeting.outcome}` : ''}`, actor.name);
    }
    if (body.status === 'Cancelled') log(lead, 'meeting', `Meeting on ${formatDate(meeting.scheduledAt)} cancelled`, actor.name);
  }
  if (!isClosed(lead.status)) setFollowUp(lead, body, actor.name);
  return saveAndSync(lead);
};

export const removeLead = async (id: string): Promise<void> => {
  const lead = await findLead(id);
  await syncCalendarEvent(lead.followUpCalendarEventId, null);
  await syncCalendarEvent(lead.googleCalendarEventId, null);
  for (const m of lead.meetings) await syncCalendarEvent(m.googleCalendarEventId, null);
  await lead.deleteOne();
};

/** Everything the studio has to do about its enquiries, sorted by date. */
export const getAgenda = async () => {
  const open = await Lead.find({ status: { $nin: CLOSED_STATUSES } });
  const dated = open
    .filter((l) => l.nextFollowUpDate)
    .map((lead) => ({ lead, days: istDaysUntil(lead.nextFollowUpDate!) }))
    .sort((a, b) => a.days - b.days);
  const withMeetings = await Lead.find({ 'meetings.status': 'Scheduled' });
  const meetings = withMeetings
    .flatMap((lead) => lead.meetings.filter((m) => m.status === 'Scheduled').map((meeting) => ({
      lead, meeting, days: istDaysUntil(meeting.scheduledAt),
    })))
    .sort((a, b) => a.meeting.scheduledAt.getTime() - b.meeting.scheduledAt.getTime());
  return {
    overdue: dated.filter((x) => x.days < 0),
    today: dated.filter((x) => x.days === 0),
    upcoming: dated.filter((x) => x.days > 0 && x.days <= 7),
    meetings: meetings.filter((x) => x.days <= 7),
    // Open enquiries nobody has planned to call again: these are the ones that get forgotten.
    unplanned: open.filter((l) => !l.nextFollowUpDate && !l.meetings.some((m) => m.status === 'Scheduled')),
  };
};

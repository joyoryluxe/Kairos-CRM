import cron from 'node-cron';
import Maternity from '../models/Maternity';
import CorporateEvent from '../models/CorporateEvent';
import Influencer from '../models/Influencer';
import Lead, { CLOSED_STATUSES, ILead } from '../models/Lead';
import Edit from '../models/Edit';
import NotificationLog from '../models/NotificationLog';
import { emailService, EmailOptions } from './emailService';
import { getAgenda } from './leadService';
import { env } from '../config/env';
import {
  addDaysToKey, formatDate, formatDateTime, formatTime, istDateKey, istDayEnd, istDayStart, istDaysUntil, istMinutesNow, TZ,
} from '../utils/ist';
import { whatsappNumber } from '../utils/text';

// Mail goes out only in the daytime, India time.
const FIRST_MAIL = 8 * 60;
const DIGEST_TIME = 8 * 60 + 30;
const LAST_MAIL = 21 * 60;

/** Lead follow-up mails: this many days before the date, and on the day itself. */
const LEAD_REMINDER_DAYS = [4, 1, 0];

const SHOOTS = [
  { model: Maternity as any, field: 'shootDateAndTime', name: 'babyName', label: 'Maternity', fallback: 'Newborn Shoot' },
  { model: CorporateEvent as any, field: 'eventDateAndTime', name: 'eventName', label: 'Corporate', fallback: 'Event' },
  { model: Influencer as any, field: 'shootDateAndTime', name: 'shootName', label: 'Influencer', fallback: 'Shoot' },
];

const onDay = (key: string) => ({ $gte: istDayStart(key), $lte: istDayEnd(key) });
const inDays = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

export const leadCard = (lead: ILead) => ({
  client: lead.clientName,
  action: lead.followUpAction || 'Call',
  type: lead.eventType,
  stage: lead.status,
  phone: lead.phoneNumber || '',
  note: lead.followUpNote || '',
  last: [...lead.activities].reverse().find((a) => a.note && ['note', 'call', 'whatsapp', 'email', 'meeting'].includes(a.type))?.note || lead.notes || '',
  date: lead.nextFollowUpDate ? formatDate(lead.nextFollowUpDate) : '',
  whatsapp: whatsappNumber(lead.phoneNumber) ? `https://wa.me/${whatsappNumber(lead.phoneNumber)}` : '',
  link: `${env.APP_URL}/dashboard/leads/${lead._id}`,
});

class CronService {
  private running = false;

  init() {
    // Checking every few minutes means a mail still goes out later the same day
    // if the server was asleep or the mail service was down at the exact minute.
    cron.schedule('*/5 * * * *', () => this.tick(), { timezone: TZ });
    setTimeout(() => this.tick(), 20_000);
    console.log('Reminders are on (India time)');
  }

  async tick(now: Date = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const minutes = istMinutesNow(now);
      if (minutes < FIRST_MAIL || minutes > LAST_MAIL) return;
      const jobs: Array<[string, () => Promise<void>]> = [
        ['shoot reminders', () => this.shootReminders(now)],
        ['lead follow-ups', () => this.leadFollowUps(now)],
        ['meetings', () => this.meetingReminders(now)],
        ['deadlines', () => this.deadlineReminders(now)],
        ['birthdays', () => this.birthdayReminders(now)],
        ['updates', () => this.statusUpdates()],
      ];
      if (minutes >= DIGEST_TIME) jobs.unshift(['daily digest', () => this.dailyDigest(now)]);
      // One failing job must not stop the others.
      for (const [name, job] of jobs) {
        try {
          await job();
        } catch (error) {
          console.error(`Reminder job "${name}" failed:`, error instanceof Error ? error.message : error);
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Sends a mail once per key. If sending fails, the key is freed so the next check tries again. */
  private async once(key: string, record: { _id?: any; model: string; type: string }, mail: Omit<EmailOptions, 'to'>): Promise<boolean> {
    if (await NotificationLog.exists({ key })) return false;
    let entry;
    try {
      entry = await NotificationLog.create({ key, recordId: record._id, modelName: record.model, type: record.type });
    } catch (error: any) {
      if (error?.code === 11000) return false;
      throw error;
    }
    try {
      await emailService.sendEmail({ ...mail, to: env.ADMIN_EMAIL });
      return true;
    } catch (error) {
      await NotificationLog.deleteOne({ _id: entry._id });
      throw error;
    }
  }

  private async shootReminders(now: Date) {
    const tomorrow = addDaysToKey(istDateKey(now), 1);
    for (const { model, field, name, label, fallback } of SHOOTS) {
      const records = await model.find({ [field]: onDay(tomorrow), status: { $nin: ['Cancelled', 'Completed'] } });
      for (const r of records) {
        await this.once(`shoot-tomorrow:${r._id}:${tomorrow}`, { _id: r._id, model: label, type: 'shoot-reminder' }, {
          subject: `Shoot Reminder: ${r.clientName} tomorrow!`,
          template: 'shoot-reminder',
          context: {
            clientName: r.clientName,
            shootName: r[name] || fallback,
            shootDate: formatDateTime(r[field]),
            location: [r.address?.street, r.address?.city].filter(Boolean).join(', '),
          },
        });
      }
    }
  }

  private async leadFollowUps(now: Date) {
    const today = istDateKey(now);
    const leads = await Lead.find({
      nextFollowUpDate: { $gte: istDayStart(today), $lte: istDayEnd(addDaysToKey(today, LEAD_REMINDER_DAYS[0])) },
      status: { $nin: CLOSED_STATUSES },
    });
    for (const lead of leads) {
      const due = istDateKey(lead.nextFollowUpDate!);
      const left = istDaysUntil(lead.nextFollowUpDate!, now);
      // The nearest reminder that is already due: with 3 days left that is still the 4-day one,
      // which covers a day when the server was off.
      const step = [...LEAD_REMINDER_DAYS].sort((a, b) => a - b).find((d) => d >= left)!;
      // Don't mail at once about a date that was only chosen after that reminder's day.
      const reminderDay = addDaysToKey(due, -step);
      if (lead.followUpSetAt && istDateKey(lead.followUpSetAt) >= reminderDay) continue;
      const card = leadCard(lead);
      await this.once(`lead-followup:${lead._id}:${due}:${step}`, { _id: lead._id, model: 'Lead', type: 'lead-followup' }, {
        subject: `${card.action} ${lead.clientName} ${inDays(left)}${left > 1 ? ` (${formatDate(lead.nextFollowUpDate)})` : ''}`,
        template: 'lead-followup',
        context: { when: inDays(left), lead: card },
      });
    }
  }

  private async meetingReminders(now: Date) {
    const tomorrow = addDaysToKey(istDateKey(now), 1);
    const leads = await Lead.find({ 'meetings.status': 'Scheduled' });
    for (const lead of leads) {
      for (const m of lead.meetings) {
        if (m.status !== 'Scheduled' || istDateKey(m.scheduledAt) !== tomorrow) continue;
        await this.once(`meeting:${m._id}:${m.scheduledAt.getTime()}`, { _id: lead._id, model: 'Lead', type: 'meeting' }, {
          subject: `Meeting tomorrow: ${lead.clientName}, ${formatTime(m.scheduledAt)}`,
          template: 'lead-followup',
          context: {
            when: 'tomorrow',
            meeting: { time: formatDateTime(m.scheduledAt), location: m.location, agenda: m.agenda },
            lead: { ...leadCard(lead), action: 'Meeting' },
          },
        });
      }
    }
  }

  private async deadlineReminders(now: Date) {
    const today = istDateKey(now);
    for (let i = 1; i <= 3; i++) {
      const day = addDaysToKey(today, i);
      for (const { model, name, label } of SHOOTS) {
        const records = await model.find({ deliveryDeadline: onDay(day), status: { $nin: ['Cancelled', 'Completed'] } });
        for (const r of records) {
          await this.once(`deadline:${r._id}:${day}:${i}`, { _id: r._id, model: label, type: 'deadline' }, {
            subject: `Deadline Reminder: ${r.clientName} ${inDays(i)}`,
            template: 'deadline-reminder',
            context: { clientName: r.clientName, shootName: r[name] || 'the project', deadlineDate: formatDate(r.deliveryDeadline), daysRemaining: i },
          });
        }
      }
      for (const e of await Edit.find({ deadline: onDay(day), status: { $nin: ['Done', 'Delivered'] } })) {
        await this.once(`edit-deadline:${e._id}:${day}:${i}`, { _id: e._id, model: 'Edit', type: 'deadline' }, {
          subject: `Edit Deadline: ${e.title} ${inDays(i)}`,
          template: 'admin-notification',
          context: {
            title: 'Edit Deadline',
            message: `"${e.title}" has to be delivered ${inDays(i)}.`,
            details: [
              { label: 'Client', value: e.clientName }, { label: 'Deadline', value: formatDate(e.deadline) }, { label: 'Priority', value: e.priority },
            ],
          },
        });
      }
    }
  }

  /** A week before (time to offer a birthday shoot), the day before, and on the day. */
  private async birthdayReminders(now: Date) {
    const today = istDateKey(now);
    const babies = await Maternity.find({ birthDate: { $ne: null }, status: { $ne: 'Cancelled' } });
    for (const i of [7, 1, 0]) {
      const day = addDaysToKey(today, i);
      for (const b of babies) {
        const born = istDateKey(b.birthDate!);
        if (born.slice(5) !== day.slice(5) || born >= day) continue;
        const age = Number(day.slice(0, 4)) - Number(born.slice(0, 4));
        await this.once(`birthday:${b._id}:${day}:${i}`, { _id: b._id, model: 'Maternity', type: 'birthday' }, {
          subject: `🎂 ${b.babyName || `${b.clientName}'s baby`} turns ${age} ${inDays(i)}`,
          template: 'admin-notification',
          context: {
            title: 'Birthday',
            message: i === 7 ? 'A good time to offer a birthday shoot.' : 'Send your wishes.',
            details: [
              { label: 'Baby', value: b.babyName || '—' }, { label: 'Client', value: b.clientName },
              { label: 'Phone', value: b.phoneNumber }, { label: 'Birthday', value: formatDate(day) },
            ],
          },
        });
      }
    }
  }

  private async statusUpdates() {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    for (const l of await Lead.find({ status: 'Booked', updatedAt: { $gte: since } })) {
      await this.once(`lead-booked:${l._id}`, { _id: l._id, model: 'Lead', type: 'lead-booked' }, {
        subject: `Lead Confirmed: ${l.clientName}`,
        template: 'admin-notification',
        context: {
          title: 'Lead Booked',
          message: `${l.clientName} has confirmed the booking!`,
          details: [{ label: 'Type', value: l.eventType }, { label: 'Event date', value: formatDate(l.eventDate) }],
        },
      });
    }
    for (const e of await Edit.find({ status: 'Done', updatedAt: { $gte: since } })) {
      await this.once(`edit-done:${e._id}`, { _id: e._id, model: 'Edit', type: 'edit-done' }, {
        subject: `Edit Finished: ${e.title}`,
        template: 'admin-notification',
        context: {
          title: 'Edit Done',
          message: `"${e.title}" for ${e.clientName} is ready.`,
          details: [{ label: 'Client', value: e.clientName }],
        },
      });
    }
  }

  /** The morning mail: today's shoots, deadlines, follow-ups and meetings in one place. */
  private async dailyDigest(now: Date) {
    const today = istDateKey(now);
    const key = `digest:${today}`;
    if (await NotificationLog.exists({ key })) return;

    const shoots: any[] = [];
    const deadlines: any[] = [];
    for (const { model, field, name, label, fallback } of SHOOTS) {
      for (const s of await model.find({ [field]: onDay(today), status: { $ne: 'Cancelled' } }).sort({ [field]: 1 })) {
        shoots.push({ client: s.clientName, type: label, title: s[name] || fallback, time: formatTime(s[field]), at: s[field] });
      }
      for (const s of await model.find({ deliveryDeadline: onDay(today), status: { $nin: ['Cancelled', 'Completed'] } })) {
        deadlines.push({ client: s.clientName, type: label, title: s[name] || 'Delivery' });
      }
    }
    shoots.sort((a, b) => a.at - b.at);
    for (const e of await Edit.find({ deadline: onDay(today), status: { $nin: ['Done', 'Delivered'] } })) {
      deadlines.push({ client: e.clientName, type: 'Edit', title: e.title });
    }

    const agenda = await getAgenda();
    const followUps = [...agenda.overdue, ...agenda.today].map(({ lead, days }) => ({
      ...leadCard(lead), late: days < 0 ? `${-days} day${days === -1 ? '' : 's'} late` : '',
    }));
    const meetings = agenda.meetings.filter((m) => m.days === 0).map(({ lead, meeting }) => ({
      ...leadCard(lead), time: formatTime(meeting.scheduledAt), location: meeting.location,
    }));
    const inquiries = (await Lead.find({ inquiryDate: { $gte: istDayStart(addDaysToKey(today, -1)), $lte: istDayEnd(today) } })).map((l) => ({ client: l.clientName, type: l.eventType, source: l.source }));

    if (!shoots.length && !deadlines.length && !followUps.length && !meetings.length && !inquiries.length) return;

    await this.once(key, { model: 'Digest', type: 'daily-digest' }, {
      subject: `☀️ KAIROS Daily Digest - ${formatDate(now)}`,
      template: 'daily-digest',
      context: {
        date: now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }),
        shoots, deadlines, inquiries, followUps, meetings,
        hasShoots: shoots.length > 0, hasDeadlines: deadlines.length > 0, hasInquiries: inquiries.length > 0,
        hasFollowUps: followUps.length > 0, hasMeetings: meetings.length > 0,
      },
    });
  }
}

export const cronService = new CronService();

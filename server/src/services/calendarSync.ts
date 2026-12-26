import { User } from '../models/User';
import { googleCalendarService, CalendarEventData, InvalidGrantError } from './googleCalendarService';

/**
 * One studio, one Google Calendar. Whoever on the team saves a record, it goes to the calendar
 * the admin connected. A calendar problem never blocks saving the record itself.
 */
const getStudioCalendarUser = async () => {
  const users = await User.find({ googleCalendarConnected: true })
    .select('+googleRefreshToken')
    .sort({ createdAt: 1 });
  const usable = users.filter((u) => u.googleRefreshToken && u.isActive !== false);
  return usable.find((u) => u.role === 'admin') || usable[0] || null;
};

const handleFailure = async (error: unknown, userId?: any) => {
  if (error instanceof InvalidGrantError && userId) {
    await User.updateOne(
      { _id: userId },
      { $unset: { googleRefreshToken: 1 }, $set: { googleCalendarConnected: false } }
    );
    console.warn('Google Calendar was disconnected by Google. Reconnect it from the Overview page.');
    return;
  }
  console.error('Google Calendar sync failed:', error instanceof Error ? error.message : error);
};

/** Creates or updates the event; removes it when `event` is null. Returns the id to store. */
export const syncCalendarEvent = async (
  existingId: string | undefined | null,
  event: Omit<CalendarEventData, 'id'> | null
): Promise<string | undefined> => {
  const keep = existingId || undefined;
  if (!event && !keep) return undefined;
  let userId: any;
  try {
    const user = await getStudioCalendarUser();
    if (!user) return keep;
    userId = user._id;
    if (!event) {
      const removed = await googleCalendarService.deleteEvent(keep!, user.googleRefreshToken);
      return removed ? undefined : keep;
    }
    return (await googleCalendarService.upsertEvent({ ...event, id: keep }, user.googleRefreshToken)) || keep;
  } catch (error) {
    await handleFailure(error, userId);
    return keep;
  }
};

const HOUR = 60 * 60 * 1000;

/** Keeps a shoot's calendar event in step with the record. */
export const syncShoot = async (doc: any, kind: 'maternity' | 'influencer' | 'corporate'): Promise<void> => {
  const start: Date | undefined = kind === 'corporate' ? doc.eventDateAndTime : doc.shootDateAndTime;
  const active = start && doc.status !== 'Cancelled';
  const text = {
    maternity: {
      summary: `Maternity Shoot: ${doc.clientName}`,
      description: `Package: ${doc.package || 'N/A'}\nPhone: ${doc.phoneNumber}\nNotes: ${doc.notes || ''}`,
    },
    influencer: {
      summary: `Influencer Shoot: ${doc.clientName}`,
      description: `Shoot: ${doc.shootName || 'N/A'}\nPhone: ${doc.phoneNumber}\nInsta: ${doc.instaId || 'N/A'}`,
    },
    corporate: {
      summary: `Corporate Event: ${doc.clientName}`,
      description: `Event: ${doc.eventName || 'N/A'}\nPhone: ${doc.phoneNumber}\nPackage: ${doc.package || 'N/A'}`,
    },
  }[kind];
  const place = [doc.address?.street, doc.address?.city].filter(Boolean).join(', ');
  const nextId = await syncCalendarEvent(
    doc.googleCalendarEventId,
    active
      ? {
          ...text,
          location: place || undefined,
          start: start!,
          end: new Date(start!.getTime() + (kind === 'corporate' ? 4 : 2) * HOUR),
        }
      : null
  );
  if (nextId !== (doc.googleCalendarEventId || undefined)) {
    doc.googleCalendarEventId = nextId;
    await doc.constructor.updateOne(
      { _id: doc._id },
      nextId ? { $set: { googleCalendarEventId: nextId } } : { $unset: { googleCalendarEventId: 1 } },
      { timestamps: false }
    );
  }
};

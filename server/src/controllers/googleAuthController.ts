import { Request, Response } from 'express';
import { google } from 'googleapis';
import jwt from 'jsonwebtoken';
import { User } from '../models/User';
import Maternity from '../models/Maternity';
import Influencer from '../models/Influencer';
import CorporateEvent from '../models/CorporateEvent';
import Lead from '../models/Lead';
import Edit from '../models/Edit';
import { env } from '../config/env';
import { syncCalendarEvent, syncShoot } from '../services/calendarSync';
import { saveAndSync } from '../services/leadService';
import { syncDeadline } from './editController';
import { addDaysToKey, istDateKey } from '../utils/ist';

const oauth2Client = new google.auth.OAuth2(
  env.GOOGLE_CLIENT_ID,
  env.GOOGLE_CLIENT_SECRET,
  env.GOOGLE_REDIRECT_URI
);

export const getGoogleAuthUrl = (req: Request, res: Response) => {
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: ['https://www.googleapis.com/auth/calendar'],
    prompt: 'consent',
    // Signed and short-lived, so nobody can attach their own calendar to this account.
    state: jwt.sign({ id: (req as any).user?.id, use: 'google' }, env.JWT_SECRET, { expiresIn: '15m' }),
  });
  res.json({ success: true, url });
};

export const googleAuthCallback = async (req: Request, res: Response) => {
  const { code, state } = req.query;
  const clientOrigin = env.CLIENT_ORIGIN.split(',')[0].trim().replace(/\/$/, "");

  if (!code) {
    return res.status(400).send('No authorization code provided');
  }

  try {
    const link = jwt.verify(String(state || ''), env.JWT_SECRET) as { id: string; use?: string };
    if (link.use !== 'google') throw new Error('This link is not valid. Please connect again.');
    const { tokens } = await oauth2Client.getToken(code as string);
    const refreshToken = tokens.refresh_token;

    {
      const user = await User.findById(link.id).select('+googleRefreshToken');
      if (user) {
        if (refreshToken) {
          // Always store the newest refresh token.
          user.googleRefreshToken = refreshToken;
          user.googleCalendarConnected = true;
        } else if (!user.googleRefreshToken) {
          // No new token and no existing token — connection incomplete.
          console.warn('Google Auth: No refresh token returned and no token on file. Prompt re-consent.');
          return res.redirect(`${clientOrigin}/dashboard?googleError=${encodeURIComponent('No refresh token received. Please disconnect and reconnect your Google account.')}`);
        }
        // If refreshToken is undefined but we already have one stored, keep the existing one.
        user.googleCalendarConnected = true;
        await user.save();
      }
    }

    // Redirect user back to frontend with a clean URL
    res.redirect(`${clientOrigin}/dashboard?googleConnected=true`);
  } catch (error: any) {
    console.error('Google Auth Callback Error:', error);
    // If it's a "code already used" or similar, it might still have connected.
    res.redirect(`${clientOrigin}/dashboard?googleError=${encodeURIComponent(error.message)}`);
  }
};

/** Puts every active shoot, enquiry and edit deadline into the calendar again. */
export const syncAll = async (_req: Request, res: Response) => {
  const connected = await User.exists({ googleCalendarConnected: true });
  if (!connected) return res.status(400).json({ success: false, message: 'Google Calendar is not connected' });

  const [maternities, influencers, corporateEvents, leads, edits] = await Promise.all([
    Maternity.find({ shootDateAndTime: { $ne: null } }),
    Influencer.find({ shootDateAndTime: { $ne: null } }),
    CorporateEvent.find({ eventDateAndTime: { $ne: null } }),
    Lead.find({}),
    Edit.find({ status: { $nin: ['Done', 'Delivered'] } }),
  ]);

  let count = 0;
  for (const m of maternities) { await syncShoot(m, 'maternity'); if (m.googleCalendarEventId) count++; }
  for (const i of influencers) { await syncShoot(i, 'influencer'); if (i.googleCalendarEventId) count++; }
  for (const c of corporateEvents) { await syncShoot(c, 'corporate'); if (c.googleCalendarEventId) count++; }
  for (const e of edits) { await syncDeadline(e); if (e.googleCalendarEventId) count++; }
  for (const l of leads) {
    const open = !['Booked', 'Lost'].includes(l.status);
    const id = await syncCalendarEvent(l.googleCalendarEventId, open && l.eventDate ? {
      summary: `Lead Event: ${l.clientName} (${l.eventType})`,
      description: `Status: ${l.status}\nPhone: ${l.phoneNumber}${l.eventLocation ? `\nLocation: ${l.eventLocation}` : ''}${l.budget ? `\nBudget: ₹${l.budget}` : ''}`,
      start: new Date(`${istDateKey(l.eventDate)}T00:00:00Z`),
      end: new Date(`${addDaysToKey(istDateKey(l.eventDate), 1)}T00:00:00Z`),
      allDay: true,
    } : null);
    l.googleCalendarEventId = id;
    await saveAndSync(l);
    if (id || l.followUpCalendarEventId) count++;
  }

  if (!(await User.exists({ googleCalendarConnected: true }))) {
    return res.status(400).json({
      success: false, code: 'INVALID_GRANT',
      message: 'Your Google Calendar connection has expired. Please connect it again.',
    });
  }
  res.json({ success: true, message: `Successfully synced ${count} records with Google Calendar.` });
};

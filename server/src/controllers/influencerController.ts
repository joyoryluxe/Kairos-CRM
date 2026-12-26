import { Response } from 'express';
import Influencer from '../models/Influencer';
import { syncCalendarEvent, syncShoot } from '../services/calendarSync';
import { AuthRequest } from '../middleware/authenticate';
import { sanitizeCommonBody } from '../utils/sanitizer';
import { escapeRegex, stripProtected } from '../utils/text';
import { rangeEnd, rangeStart } from '../utils/ist';

// ─── Create ───────────────────────────────────────────────────────────────────
export const createInfluencer = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    sanitizeCommonBody(
      req.body,
      ['shootDateAndTime', 'deliveryDeadline'],
      ['package', 'status'],
      ['extras', 'payments']
    );

    const influencer = await Influencer.create(stripProtected(req.body));

    await syncShoot(influencer, 'influencer');

    res.status(201).json({ success: true, data: influencer });
  } catch (error: any) {
    console.error('CREATE INFLUENCER ERROR:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

// ─── Get All ──────────────────────────────────────────────────────────────────
export const getInfluencers = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const {
      clientName,
      phoneNumber,
      instaId,
      referredBy,
      shootName,
      status,
      package: packageName,
      city,
      shootDateFrom,
      shootDateTo,
      deliveryDeadlineFrom,
      deliveryDeadlineTo,
      paymentStatus,
      dateFrom,
      dateTo,
    } = req.query;

    const filter: any = {};

    // Text search fields (Case-insensitive regex)
    if (clientName) filter.clientName = { $regex: escapeRegex(clientName), $options: 'i' };
    if (phoneNumber) filter.phoneNumber = { $regex: escapeRegex(phoneNumber), $options: 'i' };
    if (instaId) filter.instaId = { $regex: escapeRegex(instaId), $options: 'i' };
    if (referredBy) filter.referredBy = { $regex: escapeRegex(referredBy), $options: 'i' };
    if (shootName) filter.shootName = { $regex: escapeRegex(shootName), $options: 'i' };
    if (city) filter['address.city'] = { $regex: escapeRegex(city), $options: 'i' };

    // Exact match fields
    if (status) filter.status = status;
    if (packageName) filter.package = packageName;

    // Date Range: Shoot Date
    if (shootDateFrom || shootDateTo) {
      filter.shootDateAndTime = {};
      if (shootDateFrom) filter.shootDateAndTime.$gte = rangeStart(shootDateFrom as string);
      if (shootDateTo) filter.shootDateAndTime.$lte = rangeEnd(shootDateTo as string);
    }

    // Date Range: Delivery Deadline
    if (deliveryDeadlineFrom || deliveryDeadlineTo) {
      filter.deliveryDeadline = {};
      if (deliveryDeadlineFrom) filter.deliveryDeadline.$gte = rangeStart(deliveryDeadlineFrom as string);
      if (deliveryDeadlineTo) filter.deliveryDeadline.$lte = rangeEnd(deliveryDeadlineTo as string);
    }

    // Payment Status
    if (paymentStatus === 'pending') {
      filter.balance = { $gt: 0 };
    } else if (paymentStatus === 'paid') {
      filter.balance = { $lte: 0 };
    }

    if (dateFrom || dateTo) {
      const start = dateFrom ? new Date(dateFrom as string) : new Date(0);
      const end = dateTo ? new Date(dateTo as string) : new Date(8640000000000000);

      filter.shootDateAndTime = {
        ...(filter.shootDateAndTime || {}),
        $gte: start,
        $lte: end
      };
    }

    const influencers = await Influencer.find(filter).sort({ createdAt: -1 });

    // Summary calculation based on FILTERED data
    const summary = {
      total: influencers.length,
      totalRevenue: influencers.reduce((sum, e) => sum + (e.total || 0), 0),
      totalReceived: influencers.reduce((sum, e) => sum + (e.advance || 0), 0),
      totalDue: influencers.reduce((sum, e) => sum + Math.max(e.balance || 0, 0), 0),
      totalExpenses: influencers.reduce((sum, e) => sum + (e.expenses || 0), 0),
      totalProfit: influencers.reduce((sum, e) => sum + (e.profit || 0), 0),
    };

    res.status(200).json({ success: true, summary, data: influencers });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── Get One ──────────────────────────────────────────────────────────────────
export const getInfluencerById = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const influencer = await Influencer.findById(req.params.id);
    if (!influencer) {
      res.status(404).json({ success: false, message: 'Influencer record not found' });
      return;
    }
    res.status(200).json({ success: true, data: influencer });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── Update ───────────────────────────────────────────────────────────────────
export const updateInfluencer = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    sanitizeCommonBody(
      req.body,
      ['shootDateAndTime', 'deliveryDeadline'],
      ['package', 'status'],
      ['extras', 'payments']
    );

    const influencer = await Influencer.findById(req.params.id);
    if (!influencer) {
      res.status(404).json({ success: false, message: 'Influencer record not found' });
      return;
    }
    // Totals are worked out from the full saved record, so a small change can never reset them.
    Object.assign(influencer, stripProtected(req.body));
    await influencer.save();

    await syncShoot(influencer, 'influencer');

    res.status(200).json({ success: true, data: influencer });
  } catch (error: any) {
    console.error('UPDATE INFLUENCER ERROR:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

// ─── Delete ───────────────────────────────────────────────────────────────────
export const deleteInfluencer = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const influencer = await Influencer.findByIdAndDelete(req.params.id);
    if (!influencer) {
      res.status(404).json({ success: false, message: 'Influencer record not found' });
      return;
    }
    await syncCalendarEvent(influencer.googleCalendarEventId, null);
    res.status(200).json({ success: true, data: {} });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

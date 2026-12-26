import { Response } from 'express';
import CorporateEvent from '../models/CorporateEvent';
import { syncCalendarEvent, syncShoot } from '../services/calendarSync';
import { AuthRequest } from '../middleware/authenticate';
import { sanitizeCommonBody } from '../utils/sanitizer';
import { escapeRegex, stripProtected } from '../utils/text';
import { rangeEnd, rangeStart } from '../utils/ist';

// Create a new Corporate Event record
export const createCorporateEvent = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    // Unified sanitization
    sanitizeCommonBody(
      req.body,
      ['eventDateAndTime', 'deliveryDeadline'],
      ['package', 'status'],
      ['extras', 'payments']
    );

    const corporateEvent = await CorporateEvent.create(stripProtected(req.body));

    await syncShoot(corporateEvent, 'corporate');

    res.status(201).json({ success: true, data: corporateEvent });
  } catch (error: any) {
    res.status(400).json({ success: false, message: error.message });
  }
};

export const getCorporateEvents = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const {
      clientName,
      phoneNumber,
      eventName,
      city,
      notes,
      eventDateFrom,
      eventDateTo,
      deliveryDeadlineFrom,
      deliveryDeadlineTo,
      status,
      package: packageName,
      paymentStatus,
      dateFrom,
      dateTo
    } = req.query;

    const filter: Record<string, any> = {};

    // 1. Case-insensitive regex filters
    if (clientName) filter.clientName = { $regex: escapeRegex(clientName), $options: 'i' };
    if (phoneNumber) filter.phoneNumber = { $regex: escapeRegex(phoneNumber), $options: 'i' };
    if (eventName) filter.eventName = { $regex: escapeRegex(eventName), $options: 'i' };
    if (notes) filter.notes = { $regex: escapeRegex(notes), $options: 'i' };
    if (city) {
      filter['address.city'] = { $regex: escapeRegex(city), $options: 'i' };
    }

    // 2. Exact match filters
    if (status) filter.status = status;
    if (packageName) filter.package = packageName;

    // 3. Date range filters
    if (eventDateFrom || eventDateTo) {
      filter.eventDateAndTime = {};
      if (eventDateFrom) filter.eventDateAndTime.$gte = rangeStart(eventDateFrom as string);
      if (eventDateTo) filter.eventDateAndTime.$lte = rangeEnd(eventDateTo as string);
    }

    if (deliveryDeadlineFrom || deliveryDeadlineTo) {
      filter.deliveryDeadline = {};
      if (deliveryDeadlineFrom) filter.deliveryDeadline.$gte = rangeStart(deliveryDeadlineFrom as string);
      if (deliveryDeadlineTo) filter.deliveryDeadline.$lte = rangeEnd(deliveryDeadlineTo as string);
    }

    // 4. Payment Status
    if (paymentStatus === 'pending') {
      filter.balance = { $gt: 0 };
    } else if (paymentStatus === 'paid') {
      filter.balance = { $lte: 0 };
    }

    if (dateFrom || dateTo) {
      const start = dateFrom ? new Date(dateFrom as string) : new Date(0);
      const end = dateTo ? new Date(dateTo as string) : new Date(8640000000000000);

      filter.eventDateAndTime = {
        ...(filter.eventDateAndTime || {}),
        $gte: start,
        $lte: end
      };
    }

    const corporateEvents = await CorporateEvent.find(filter).sort({ createdAt: -1 });

    // Summary calculation based on FILTERED data
    const summary = {
      total: corporateEvents.length,
      totalRevenue: corporateEvents.reduce((sum, e) => sum + (e.total || 0), 0),
      totalReceived: corporateEvents.reduce((sum, e) => sum + (e.advance || 0), 0),
      totalDue: corporateEvents.reduce((sum, e) => sum + Math.max(e.balance || 0, 0), 0),
      totalExpenses: corporateEvents.reduce((sum, e) => sum + (e.expenses || 0), 0),
      totalProfit: corporateEvents.reduce((sum, e) => sum + (e.profit || 0), 0),
    };

    res.status(200).json({ success: true, summary, data: corporateEvents });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get a single Corporate Event record by ID
export const getCorporateEventById = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const corporateEvent = await CorporateEvent.findById(req.params.id);
    if (!corporateEvent) {
      res.status(404).json({ success: false, message: 'Corporate Event record not found' });
      return;
    }
    res.status(200).json({ success: true, data: corporateEvent });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update a Corporate Event record
export const updateCorporateEvent = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    // Unified sanitization
    sanitizeCommonBody(
      req.body,
      ['eventDateAndTime', 'deliveryDeadline'],
      ['package', 'status'],
      ['extras', 'payments']
    );

    const corporateEvent = await CorporateEvent.findById(req.params.id);
    if (!corporateEvent) {
      res.status(404).json({ success: false, message: 'Corporate Event record not found' });
      return;
    }
    // Totals are worked out from the full saved record, so a small change can never reset them.
    Object.assign(corporateEvent, stripProtected(req.body));
    await corporateEvent.save();

    await syncShoot(corporateEvent, 'corporate');

    res.status(200).json({ success: true, data: corporateEvent });
  } catch (error: any) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// Delete a Corporate Event record
export const deleteCorporateEvent = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const corporateEvent = await CorporateEvent.findByIdAndDelete(req.params.id);
    if (!corporateEvent) {
      res.status(404).json({ success: false, message: 'Corporate Event record not found' });
      return;
    }
    await syncCalendarEvent(corporateEvent.googleCalendarEventId, null);

    res.status(200).json({ success: true, data: {} });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

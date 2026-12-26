import { Response } from 'express';
import Edit from '../models/Edit';
import { AuthRequest } from '../middleware/authenticate';
import { sanitizeCommonBody } from '../utils/sanitizer';
import { escapeRegex, stripProtected } from '../utils/text';
import { istDateKey, rangeEnd, rangeStart } from '../utils/ist';
import { syncCalendarEvent } from '../services/calendarSync';

const syncDeadline = async (edit: any) => {
  const open = edit.deadline && !['Done', 'Delivered'].includes(edit.status);
  const start = open ? new Date(`${istDateKey(edit.deadline)}T09:00:00+05:30`) : null;
  const id = await syncCalendarEvent(edit.googleCalendarEventId, start && {
    summary: `✂️ Edit Deadline: ${edit.clientName} — ${edit.title}`,
    description: `Type: ${edit.type}\nPriority: ${edit.priority}\nStatus: ${edit.status}\nPhotos/Clips: ${edit.photoClipCount}${edit.notes ? `\nNotes: ${edit.notes}` : ''}`,
    start,
    end: new Date(start.getTime() + 60 * 60 * 1000),
  });
  if (id !== (edit.googleCalendarEventId || undefined)) {
    edit.googleCalendarEventId = id;
    await edit.save();
  }
};
export { syncDeadline };

// ─── Create Edit ──────────────────────────────────────────────────────────────
export const createEdit = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    sanitizeCommonBody(
      req.body,
      ['receivedDate', 'deadline'],
      ['status', 'priority', 'package'],
      ['extras', 'payments']
    );

    const edit = await Edit.create({
      ...stripProtected(req.body),
      user: req.user?.id,
    });
    await syncDeadline(edit);
    res.status(201).json({ success: true, data: edit });
  } catch (error: any) {
    console.error("Error creating edit task:", error);
    res.status(400).json({ success: false, message: error.message });
  }
};

// ─── Get All Edits (Scoped to User) ───────────────────────────────────────────
export const getEdits = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const {
      clientName,
      status,
      priority,
      type,
      dateFrom,
      dateTo,
      receivedDateStart,
      receivedDateEnd,
      deadlineStart,
      deadlineEnd,
    } = req.query;

    const filter: any = {};

    if (clientName) filter.clientName = { $regex: escapeRegex(clientName), $options: 'i' };
    if (status && status !== 'All') filter.status = status;
    if (priority && priority !== 'All') filter.priority = priority;
    if (type && type !== 'All') filter.type = { $regex: escapeRegex(type), $options: 'i' };

    if (receivedDateStart || receivedDateEnd) {
      filter.receivedDate = {};
      if (receivedDateStart) filter.receivedDate.$gte = rangeStart(receivedDateStart as string);
      if (receivedDateEnd) filter.receivedDate.$lte = rangeEnd(receivedDateEnd as string);
    }

    if (deadlineStart || deadlineEnd) {
      filter.deadline = {};
      if (deadlineStart) filter.deadline.$gte = rangeStart(deadlineStart as string);
      if (deadlineEnd) filter.deadline.$lte = rangeEnd(deadlineEnd as string);
    }

    if (dateFrom || dateTo) {
      const start = dateFrom ? new Date(dateFrom as string) : new Date(0);
      const end = dateTo ? new Date(dateTo as string) : new Date(8640000000000000);

      filter.receivedDate = {
        ...(filter.receivedDate || {}),
        $gte: start,
        $lte: end
      };
    }

    const edits = await Edit.find(filter).sort({ deadline: 1 });

    // Summary calculation based on FILTERED data
    const summary = {
      totalRecords: edits.length,
      totalRevenue: edits.reduce((sum, e) => sum + (e.total || 0), 0),
      totalReceived: edits.reduce((sum, e) => sum + (e.advance || 0), 0),
      totalDue: edits.reduce((sum, e) => sum + Math.max(e.balance || 0, 0), 0),
      totalExpenses: edits.reduce((sum, e) => sum + (e.expenses || 0), 0),
      totalProfit: edits.reduce((sum, e) => sum + (e.profit || 0), 0),
    };

    res.status(200).json({ success: true, count: edits.length, summary, data: edits });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── Get Single Edit ──────────────────────────────────────────────────────────
export const getEdit = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const edit = await Edit.findOne({ _id: req.params.id });
    if (!edit) {
      res.status(404).json({ success: false, message: 'Edit not found' });
      return;
    }
    res.status(200).json({ success: true, data: edit });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── Update Edit ──────────────────────────────────────────────────────────────
export const updateEdit = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    sanitizeCommonBody(
      req.body,
      ['receivedDate', 'deadline'],
      ['status', 'priority', 'package'],
      ['extras', 'payments']
    );

    const edit = await Edit.findById(req.params.id);
    if (!edit) {
      res.status(404).json({ success: false, message: 'Edit not found' });
      return;
    }
    Object.assign(edit, stripProtected(req.body));
    await edit.save();
    await syncDeadline(edit);
    res.status(200).json({ success: true, data: edit });
  } catch (error: any) {
    console.error("Error updating edit task:", error);
    res.status(400).json({ success: false, message: error.message });
  }
};

// ─── Delete Edit ──────────────────────────────────────────────────────────────
export const deleteEdit = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const edit = await Edit.findOneAndDelete({ _id: req.params.id });
    if (!edit) {
      res.status(404).json({ success: false, message: 'Edit not found' });
      return;
    }
    await syncCalendarEvent(edit.googleCalendarEventId, null);
    res.status(200).json({ success: true, data: {} });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── Edit Stats (for dashboard) ───────────────────────────────────────────────
export const getEditStats = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const stats = await Edit.aggregate([
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
        },
      },
    ]);

    res.status(200).json({
      success: true,
      data: stats,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

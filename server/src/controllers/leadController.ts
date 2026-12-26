import { Response } from 'express';
import Lead from '../models/Lead';
import { AuthRequest } from '../middleware/authenticate';
import * as leads from '../services/leadService';

const actor = (req: AuthRequest): leads.Actor => ({ id: req.user!.id, name: req.user!.name });

/** Leads belong to the studio, so everyone on the team sees the same list. */
export const createLead = async (req: AuthRequest, res: Response) => {
  res.status(201).json({ success: true, data: await leads.createLead(req.body, actor(req)) });
};
export const getLeads = async (_req: AuthRequest, res: Response) => {
  const data = await Lead.find({}).sort({ createdAt: -1 });
  res.json({ success: true, count: data.length, data });
};
export const getLead = async (req: AuthRequest, res: Response) => {
  res.json({ success: true, data: await leads.findLead(req.params.id) });
};
export const updateLead = async (req: AuthRequest, res: Response) => {
  res.json({ success: true, data: await leads.updateLead(req.params.id, req.body, actor(req)) });
};
export const deleteLead = async (req: AuthRequest, res: Response) => {
  await leads.removeLead(req.params.id);
  res.json({ success: true, data: {} });
};
export const addActivity = async (req: AuthRequest, res: Response) => {
  res.status(201).json({ success: true, data: await leads.logActivity(req.params.id, req.body, actor(req)) });
};
export const addMeeting = async (req: AuthRequest, res: Response) => {
  res.status(201).json({ success: true, data: await leads.addMeeting(req.params.id, req.body, actor(req)) });
};
export const updateMeeting = async (req: AuthRequest, res: Response) => {
  res.json({ success: true, data: await leads.updateMeeting(req.params.id, req.params.meetingId, req.body, actor(req)) });
};
export const getAgenda = async (_req: AuthRequest, res: Response) => {
  res.json({ success: true, data: await leads.getAgenda() });
};

export const getLeadStats = async (_req: AuthRequest, res: Response) => {
  const all = await Lead.find({}).select('status source lostReason');
  const count = (field: 'status' | 'source' | 'lostReason') => {
    const totals: Record<string, number> = {};
    all.forEach((l) => { const k = (l as any)[field]; if (k) totals[k] = (totals[k] || 0) + 1; });
    return Object.entries(totals).map(([_id, n]) => ({ _id, count: n })).sort((a, b) => b.count - a.count);
  };
  res.json({ success: true, data: { statusStats: count('status'), sourceStats: count('source'), lostStats: count('lostReason') } });
};

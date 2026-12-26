import { Router } from 'express';
import {
  addActivity, addMeeting, createLead, deleteLead, getAgenda, getLead, getLeads, getLeadStats, updateLead, updateMeeting,
} from '../controllers/leadController';

const router = Router();

router.route('/').post(createLead).get(getLeads);
router.get('/stats', getLeadStats);
router.get('/agenda', getAgenda);
router.route('/:id').get(getLead).put(updateLead).delete(deleteLead);
router.post('/:id/activities', addActivity);
router.post('/:id/meetings', addMeeting);
router.put('/:id/meetings/:meetingId', updateMeeting);

export default router;

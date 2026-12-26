import mongoose, { Document, Schema } from 'mongoose';

export const LEAD_STATUSES = ['New', 'Contacted', 'Interested', 'Negotiation', 'Later', 'Booked', 'Lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
export const CLOSED_STATUSES: LeadStatus[] = ['Booked', 'Lost'];
export const FOLLOW_UP_ACTIONS = ['Call', 'WhatsApp', 'Meeting', 'Email'] as const;
export type FollowUpAction = (typeof FOLLOW_UP_ACTIONS)[number];
export const ACTIVITY_TYPES = ['created', 'note', 'call', 'whatsapp', 'email', 'meeting', 'status', 'followup'] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export interface ILeadActivity {
  _id?: mongoose.Types.ObjectId;
  type: ActivityType;
  note: string;
  at: Date;
  by?: string;
}

export interface ILeadMeeting {
  _id?: mongoose.Types.ObjectId;
  scheduledAt: Date;
  location: string;
  agenda: string;
  status: 'Scheduled' | 'Done' | 'Cancelled';
  outcome: string;
  googleCalendarEventId?: string;
}

export interface ILead extends Document {
  clientName: string;
  phoneNumber: string;
  email?: string;
  instaId?: string;
  source: string;
  inquiryDate: Date;

  eventType: string;
  eventDate?: Date | null;
  eventLocation?: string;
  budget?: number;

  status: LeadStatus;
  lostReason?: string;

  notes: string;
  lastContactedDate?: Date | null;

  nextFollowUpDate?: Date | null;
  followUpAction?: FollowUpAction;
  followUpNote?: string;
  followUpSetAt?: Date | null;

  activities: ILeadActivity[];
  meetings: ILeadMeeting[];

  googleCalendarEventId?: string;
  followUpCalendarEventId?: string;

  user: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ActivitySchema = new Schema<ILeadActivity>({
  type: { type: String, enum: ACTIVITY_TYPES, default: 'note' },
  note: { type: String, default: '', trim: true },
  at: { type: Date, default: Date.now },
  by: { type: String, default: '' },
});

const MeetingSchema = new Schema<ILeadMeeting>({
  scheduledAt: { type: Date, required: true },
  location: { type: String, default: '', trim: true },
  agenda: { type: String, default: '', trim: true },
  status: { type: String, enum: ['Scheduled', 'Done', 'Cancelled'], default: 'Scheduled' },
  outcome: { type: String, default: '', trim: true },
  googleCalendarEventId: { type: String },
});

const LeadSchema = new Schema<ILead>(
  {
    clientName: { type: String, required: true, trim: true },
    // Instagram enquiries often come without a number, so this is not compulsory.
    phoneNumber: { type: String, default: '', trim: true },
    email: { type: String, lowercase: true, trim: true },
    instaId: { type: String, trim: true },
    source: { type: String, default: 'Other', trim: true },
    inquiryDate: { type: Date, default: Date.now },

    eventType: { type: String, default: 'Other', trim: true },
    eventDate: { type: Date },
    eventLocation: { type: String, trim: true },
    budget: { type: Number, min: 0 },

    status: { type: String, enum: LEAD_STATUSES, default: 'New' },
    lostReason: { type: String, default: '', trim: true },

    notes: { type: String, default: '' },
    lastContactedDate: { type: Date },
    nextFollowUpDate: { type: Date },
    followUpAction: { type: String, enum: FOLLOW_UP_ACTIONS, default: 'Call' },
    followUpNote: { type: String, default: '', trim: true },
    followUpSetAt: { type: Date },

    activities: { type: [ActivitySchema], default: [] },
    meetings: { type: [MeetingSchema], default: [] },

    googleCalendarEventId: { type: String },
    followUpCalendarEventId: { type: String },

    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

LeadSchema.index({ user: 1, status: 1 });
LeadSchema.index({ phoneNumber: 1 });
LeadSchema.index({ nextFollowUpDate: 1 });

export default mongoose.model<ILead>('Lead', LeadSchema);

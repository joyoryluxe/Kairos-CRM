import mongoose, { Document, Schema } from 'mongoose';

export interface INotificationLog extends Document {
  recordId?: mongoose.Types.ObjectId;
  modelName: string;
  type: string;
  key?: string;
  sentAt: Date;
  meta?: {
    year?: number;
    dateKey?: string; // YYYY-MM-DD
  };
}

const NotificationLogSchema: Schema = new Schema(
  {
    recordId: { type: Schema.Types.ObjectId },
    modelName: { type: String, required: true },
    type: { type: String, required: true },
    // One reminder = one key, so the same mail can never go out twice
    key: { type: String },
    sentAt: { type: Date, default: Date.now },
    meta: {
      year: { type: Number },
      dateKey: { type: String },
    },
  },
  { timestamps: true }
);

// Index for fast lookups
NotificationLogSchema.index({ recordId: 1, type: 1, 'meta.dateKey': 1 });
NotificationLogSchema.index({ recordId: 1, type: 1, 'meta.year': 1 });

NotificationLogSchema.index({ key: 1 }, { unique: true, sparse: true });

export default mongoose.model<INotificationLog>('NotificationLog', NotificationLogSchema);

import { Schema, model } from 'mongoose';

/** Remembers the last invoice number used, so a deleted invoice's number is never given out again. */
const CounterSchema = new Schema({ _id: { type: String, required: true }, value: { type: Number, default: 0 } });
export default model<{ _id: string; value: number }>('Counter', CounterSchema);

import mongoose from "mongoose";
import { env } from "./env";

mongoose.set("strictQuery", true);
mongoose.connection.on("disconnected", () => console.warn("MongoDB disconnected, reconnecting…"));
mongoose.connection.on("error", (err) => console.error("MongoDB error:", err.message));

/** Keeps trying until the database answers, so a slow start does not leave the CRM dead. */
export const connectDB = async (): Promise<void> => {
  for (let attempt = 1; ; attempt++) {
    try {
      await mongoose.connect(env.MONGO_URI, { maxPoolSize: 20, serverSelectionTimeoutMS: 15000, socketTimeoutMS: 60000 });
      console.log(`MongoDB connected: ${mongoose.connection.host}`);
      return;
    } catch (error) {
      console.error(`MongoDB connection failed (try ${attempt}):`, error instanceof Error ? error.message : error);
      await new Promise((resolve) => setTimeout(resolve, Math.min(attempt * 5000, 30000)));
    }
  }
};

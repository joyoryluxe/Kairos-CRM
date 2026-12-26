import { Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { User, IUser } from "../models/User";
import { signToken } from "../utils/jwt";
import { AuthRequest } from "../middleware/authenticate";
import { emailService } from "../services/emailService";
import { env } from "../config/env";

const registerSchema = z.object({
  name: z.string().trim().min(2).max(60),
  email: z.string().trim().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
});
const loginSchema = z.object({ email: z.string().trim().email(), password: z.string().min(1) });
const memberSchema = registerSchema.extend({ role: z.enum(["admin", "manager", "sales_rep", "viewer"]).default("sales_rep") });

const publicUser = (user: IUser) => ({
  _id: user._id, id: user._id, name: user.name, email: user.email, role: user.role,
  isActive: user.isActive !== false, lastLogin: user.lastLogin,
  googleCalendarConnected: user.googleCalendarConnected,
});
const session = (user: IUser) => ({
  success: true, token: signToken({ id: user._id.toString(), role: user.role }), user: publicUser(user),
});
const fail = (res: Response, status: number, message: string) => { res.status(status).json({ success: false, message }); };

/** Only creates the very first account. After that, the admin adds people from the Profile page. */
export const register = async (req: Request, res: Response): Promise<void> => {
  if (await User.exists({})) return fail(res, 403, "Sign up is closed. Ask the studio admin to add you.");
  const body = registerSchema.parse(req.body);
  const user = await User.create({ ...body, role: "admin" });
  res.status(201).json(session(user));
};

export const login = async (req: Request, res: Response): Promise<void> => {
  const body = loginSchema.parse(req.body);
  const user = await User.findOne({ email: body.email.toLowerCase() }).select("+password");
  if (!user || !(await user.comparePassword(body.password))) return fail(res, 401, "Invalid email or password");
  if (user.isActive === false) return fail(res, 401, "This account no longer has access");
  user.lastLogin = new Date();
  await user.save({ validateBeforeSave: false });
  res.json(session(user));
};

export const getMe = async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await User.findById(req.user!.id);
  if (!user) return fail(res, 404, "User not found");
  res.json({ success: true, user: publicUser(user) });
};

/** Email and password changes need the current password. */
export const updateProfile = async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await User.findById(req.user!.id).select("+password");
  if (!user) return fail(res, 404, "User not found");

  const name = String(req.body.name ?? user.name).trim();
  const email = String(req.body.email ?? user.email).trim().toLowerCase();
  const password = req.body.password ? String(req.body.password) : "";

  if (email !== user.email || password) {
    if (!(await user.comparePassword(String(req.body.currentPassword ?? "")))) {
      return fail(res, 400, "Your current password is not correct");
    }
    if (password && password.length < 8) return fail(res, 400, "Password must be at least 8 characters");
    z.string().email().parse(email);
  }
  user.name = name;
  user.email = email;
  if (password) user.password = password;
  await user.save();
  res.json({ success: true, user: publicUser(user) });
};

/** The reset link only ever goes out by email. It is never shown in the browser. */
export const forgotPassword = async (req: Request, res: Response): Promise<void> => {
  const email = z.string().trim().email("Please enter a valid email").parse(req.body.email).toLowerCase();
  const user = await User.findOne({ email });
  if (user && user.isActive !== false) {
    const token = user.createPasswordResetToken();
    await user.save({ validateBeforeSave: false });
    const mail = {
      subject: "Reset your KAIROS CRM password",
      template: "reset-password",
      context: { name: user.name, email: user.email, link: `${env.APP_URL}/reset-password/${token}` },
    };
    try {
      await emailService.sendEmail({ ...mail, to: user.email });
    } catch {
      // Until a domain is verified with the mail provider, only the studio's own inbox can receive mail.
      await emailService.sendEmail({ ...mail, to: env.ADMIN_EMAIL }).catch(() => undefined);
    }
  }
  // Same answer either way, so nobody can use this to find out which emails have accounts.
  res.json({ success: true, message: "If this email has an account, a reset link has been sent. It works for 30 minutes." });
};

export const resetPassword = async (req: Request, res: Response): Promise<void> => {
  const user = await User.findOne({
    resetPasswordToken: crypto.createHash("sha256").update(req.params.token).digest("hex"),
    resetPasswordExpire: { $gt: new Date() },
  });
  if (!user || user.isActive === false) return fail(res, 400, "This reset link has expired. Please ask for a new one.");
  const password = z.string().min(8, "Password must be at least 8 characters").parse(req.body.password);
  user.password = password;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpire = undefined;
  await user.save();
  res.json(session(user));
};

// ─── Team (admin only) ────────────────────────────────────────────────────────
export const listTeam = async (_req: AuthRequest, res: Response): Promise<void> => {
  const users = await User.find({}).sort({ createdAt: 1 });
  res.json({ success: true, data: users.map(publicUser) });
};

export const addMember = async (req: AuthRequest, res: Response): Promise<void> => {
  const body = memberSchema.parse(req.body);
  if (await User.findOne({ email: body.email.toLowerCase() })) return fail(res, 409, "This email already has an account");
  const user = await User.create(body);
  res.status(201).json({ success: true, data: publicUser(user) });
};

export const updateMember = async (req: AuthRequest, res: Response): Promise<void> => {
  if (req.params.id === req.user!.id) return fail(res, 400, "You cannot change your own access");
  const user = await User.findById(req.params.id);
  if (!user) return fail(res, 404, "User not found");
  const body = z.object({
    isActive: z.boolean().optional(),
    role: z.enum(["admin", "manager", "sales_rep", "viewer"]).optional(),
  }).parse(req.body);
  if (body.isActive !== undefined) user.isActive = body.isActive;
  if (body.role) user.role = body.role;
  await user.save({ validateBeforeSave: false });
  res.json({ success: true, data: publicUser(user) });
};

export const sendTestEmail = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    await emailService.sendEmail({
      to: env.ADMIN_EMAIL,
      subject: "KAIROS CRM test email",
      template: "admin-notification",
      context: { title: "Email is working", message: "Reminders from your CRM will arrive in this inbox.", details: [] },
    });
    res.json({ success: true, message: `Test email sent to ${env.ADMIN_EMAIL}` });
  } catch {
    fail(res, 502, "The email could not be sent. Check the SMTP settings on the server.");
  }
};

/**
 * Older accounts were all created as "sales_rep", so there may be no admin at all.
 * In that case the studio's own email, or else the oldest account, becomes the admin.
 */
export const ensureAdmin = async (): Promise<void> => {
  if (await User.exists({ role: "admin", isActive: { $ne: false } })) return;
  const user =
    (await User.findOne({ email: { $in: env.ADMIN_EMAIL.toLowerCase().split(",").map((e) => e.trim()) }, isActive: { $ne: false } })) ||
    (await User.findOne({ isActive: { $ne: false } }).sort({ createdAt: 1 }));
  if (!user) return;
  await User.updateOne({ _id: user._id }, { $set: { role: "admin" } });
  console.log(`Admin access given to ${user.email}`);
};

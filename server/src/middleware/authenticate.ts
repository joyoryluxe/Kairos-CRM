import { Request, Response, NextFunction } from "express";
import { verifyToken } from "../utils/jwt";
import { User } from "../models/User";

export interface AuthRequest extends Request {
  user?: { id: string; role: string; name: string };
}

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ success: false, message: "Please sign in" });
    return;
  }

  let id: string;
  try {
    id = verifyToken(authHeader.split(" ")[1]).id;
  } catch {
    res.status(401).json({ success: false, message: "Your session has expired. Please sign in again." });
    return;
  }

  // Looked up every time, so removing someone from the team locks them out straight away.
  const user = await User.findById(id).select("name role isActive");
  if (!user || user.isActive === false) {
    res.status(401).json({ success: false, message: "This account no longer has access" });
    return;
  }
  req.user = { id, role: user.role, name: user.name };
  next();
};

export const authorize =
  (...roles: string[]) =>
  (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ success: false, message: "Only the admin can do this" });
      return;
    }
    next();
  };

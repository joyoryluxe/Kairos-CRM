import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  addMember, forgotPassword, getMe, listTeam, login, register, resetPassword, sendTestEmail, updateMember, updateProfile,
} from "../controllers/authController";
import { authenticate, authorize } from "../middleware/authenticate";

const router = Router();

// Slows down anyone guessing passwords.
const guard = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many tries. Please wait 15 minutes." },
});
const mailGuard = rateLimit({
  windowMs: 15 * 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please wait 15 minutes." },
});

router.post("/register", guard, register);
router.post("/login", guard, login);
router.post("/forgotpassword", mailGuard, forgotPassword);
router.put("/resetpassword/:token", guard, resetPassword);

router.get("/me", authenticate, getMe);
router.put("/profile", authenticate, updateProfile);

router.get("/team", authenticate, authorize("admin"), listTeam);
router.post("/team", authenticate, authorize("admin"), addMember);
router.patch("/team/:id", authenticate, authorize("admin"), updateMember);
router.post("/test-email", authenticate, authorize("admin"), mailGuard, sendTestEmail);

export default router;

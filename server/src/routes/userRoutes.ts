import express from "express";
import {
  registerUser,
  authUser,
  allUsers,
} from "../controllers/userControllers";
import { protect } from "../middlewares/authMiddleware";

const router = express.Router();

router.post("/register", registerUser);
router.post("/login", authUser);
router.get("/all", allUsers);

// This handles GET requests to /api/user
router.route("/").get(protect, allUsers);
export default router;

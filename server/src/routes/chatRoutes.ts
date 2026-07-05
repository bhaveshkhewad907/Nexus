import express from "express";
import { protect } from "../middlewares/authMiddleware";
import {
  accessChat,
  fetchChats,
  createGroupChat,
} from "../controllers/chatControllers";

const router = express.Router();

// Notice how 'protect' is passed before the controller logic
router.post("/", protect, accessChat);
router.get("/", protect, fetchChats);
router.post("/group", protect, createGroupChat);

export default router;

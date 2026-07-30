import express from "express";
import { protect } from "../middlewares/authMiddleware";
import {
  accessChat,
  fetchChats,
  createGroupChat,
} from "../controllers/chatControllers";
import { validateRequest } from "../middlewares/validateRequest";
import {
  accessChatBodySchema,
  createGroupChatBodySchema,
} from "../validation/requestSchemas";

const router = express.Router();

// Notice how 'protect' is passed before the controller logic
router.post(
  "/",
  protect,
  validateRequest({ body: accessChatBodySchema }),
  accessChat,
);
router.get("/", protect, fetchChats);
router.post(
  "/group",
  protect,
  validateRequest({ body: createGroupChatBodySchema }),
  createGroupChat,
);

export default router;

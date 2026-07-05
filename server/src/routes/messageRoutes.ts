import express from "express";
import { protect } from "../middlewares/authMiddleware";
import { sendMessage, allMessages } from "../controllers/messageControllers";

const router = express.Router();

router.route("/:chatId").get(protect, allMessages);
router.route("/").post(protect, sendMessage);

export default router;

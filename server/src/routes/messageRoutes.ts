import express from "express";
import { protect } from "../middlewares/authMiddleware";
import { sendMessage, allMessages } from "../controllers/messageControllers";
import { validateRequest } from "../middlewares/validateRequest";
import {
  chatIdParamsSchema,
  createMessageBodySchema,
  messagePaginationQuerySchema,
} from "../validation/requestSchemas";

const router = express.Router();

router.route("/:chatId").get(
  protect,
  validateRequest({
    params: chatIdParamsSchema,
    query: messagePaginationQuerySchema,
  }),
  allMessages,
);
router
  .route("/")
  .post(
    protect,
    validateRequest({ body: createMessageBodySchema }),
    sendMessage,
  );

export default router;

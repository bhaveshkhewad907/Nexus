import { Router } from "express";
import { protect } from "../middlewares/authMiddleware";
import { validateRequest } from "../middlewares/validateRequest";
import { attachmentIdParamsSchema, createUploadIntentBodySchema } from "../validation/requestSchemas";
import { cancelUpload, completeUpload, createUploadIntent, getAttachment, getAttachmentDownload } from "../controllers/mediaControllers";

const router = Router();
router.post("/intents", protect, validateRequest({ body: createUploadIntentBodySchema }), createUploadIntent);
router.get("/:attachmentId", protect, validateRequest({ params: attachmentIdParamsSchema }), getAttachment);
router.post("/:attachmentId/complete", protect, validateRequest({ params: attachmentIdParamsSchema }), completeUpload);
router.get("/:attachmentId/download", protect, validateRequest({ params: attachmentIdParamsSchema }), getAttachmentDownload);
router.delete("/:attachmentId", protect, validateRequest({ params: attachmentIdParamsSchema }), cancelUpload);
export default router;

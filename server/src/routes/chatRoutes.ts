import express from "express";
import { protect } from "../middlewares/authMiddleware";
import {
  accessChat,
  fetchChats,
  createGroupChat,
  addGroupMembers,
  changeGroupRole,
  getGroupDetails,
  leaveGroup,
  removeGroupMember,
  renameGroup,
  transferGroupOwnership,
  markChatRead,
} from "../controllers/chatControllers";
import { validateRequest } from "../middlewares/validateRequest";
import {
  accessChatBodySchema,
  createGroupChatBodySchema,
  addGroupMembersBodySchema,
  changeGroupRoleBodySchema,
  groupIdParamsSchema,
  groupMemberParamsSchema,
  renameGroupBodySchema,
  transferOwnershipBodySchema,
  chatIdParamsSchema,
  markChatReadBodySchema,
} from "../validation/requestSchemas";

const router = express.Router();

// Notice how 'protect' is passed before the controller logic
router.post(
  "/",
  protect,
  validateRequest({ body: accessChatBodySchema }),
  accessChat,
);
router.get("/group/:groupId", protect, validateRequest({ params: groupIdParamsSchema }), getGroupDetails);
router.patch("/group/:groupId", protect, validateRequest({ params: groupIdParamsSchema, body: renameGroupBodySchema }), renameGroup);
router.post("/group/:groupId/members", protect, validateRequest({ params: groupIdParamsSchema, body: addGroupMembersBodySchema }), addGroupMembers);
router.delete("/group/:groupId/members/:userId", protect, validateRequest({ params: groupMemberParamsSchema }), removeGroupMember);
router.post("/group/:groupId/leave", protect, validateRequest({ params: groupIdParamsSchema }), leaveGroup);
router.post("/group/:groupId/ownership", protect, validateRequest({ params: groupIdParamsSchema, body: transferOwnershipBodySchema }), transferGroupOwnership);
router.patch("/group/:groupId/members/:userId/role", protect, validateRequest({ params: groupMemberParamsSchema, body: changeGroupRoleBodySchema }), changeGroupRole);
router.get("/", protect, fetchChats);
router.post("/:chatId/read", protect, validateRequest({ params: chatIdParamsSchema, body: markChatReadBodySchema }), markChatRead);
router.post(
  "/group",
  protect,
  validateRequest({ body: createGroupChatBodySchema }),
  createGroupChat,
);

export default router;

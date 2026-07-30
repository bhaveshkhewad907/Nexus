import express from "express";
import {
  registerUser,
  authUser,
  allUsers,
} from "../controllers/userControllers";
import { protect } from "../middlewares/authMiddleware";
import { validateRequest } from "../middlewares/validateRequest";
import {
  loginBodySchema,
  registerBodySchema,
  userSearchQuerySchema,
} from "../validation/requestSchemas";

const router = express.Router();

router.post(
  "/register",
  validateRequest({ body: registerBodySchema }),
  registerUser,
);
router.post("/login", validateRequest({ body: loginBodySchema }), authUser);

// This handles GET requests to /api/user
router
  .route("/")
  .get(
    protect,
    validateRequest({ query: userSearchQuerySchema }),
    allUsers,
  );
export default router;

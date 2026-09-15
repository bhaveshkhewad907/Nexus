import express from "express";
import {
  registerUser,
  authUser,
  allUsers,
  getCurrentUser,
  logoutUser,
  refreshUserSession,
} from "../controllers/userControllers";
import { protect } from "../middlewares/authMiddleware";
import { validateRequest } from "../middlewares/validateRequest";
import {
  loginBodySchema,
  registerBodySchema,
  userSearchQuerySchema,
} from "../validation/requestSchemas";
import { issueCsrfToken } from "../middlewares/csrfMiddleware";

const router = express.Router();

router.get("/csrf", issueCsrfToken);

router.post(
  "/register",
  validateRequest({ body: registerBodySchema }),
  registerUser,
);
router.post("/login", validateRequest({ body: loginBodySchema }), authUser);
router.post("/refresh", refreshUserSession);
router.post("/logout", logoutUser);
router.get("/me", protect, getCurrentUser);

// This handles GET requests to /api/user
router
  .route("/")
  .get(
    protect,
    validateRequest({ query: userSearchQuerySchema }),
    allUsers,
  );
export default router;

import express from "express";
import {
    getMyProfile,
    updateMyProfile,
    changePassword,
    deactivateMyAccount
} from "../controllers/userController.js";

import { requireAuth } from "../middleware/authMiddleware.js";

const router = express.Router();

router.get("/me", requireAuth, getMyProfile);

router.put("/me", requireAuth, updateMyProfile);

router.put("/change-password", requireAuth, changePassword);

router.put("/deactivate", requireAuth, deactivateMyAccount);

export default router;
import express from "express";

import {
    listNotifications,
    getUnreadCount,
    markOneRead,
    markAllRead
} from "../controllers/notificationController.js";

import { requireAuth } from "../middleware/authMiddleware.js";


const router = express.Router();


// Fixed paths before :id.
router.get(
    "/",
    requireAuth,
    listNotifications
);

router.get(
    "/unread-count",
    requireAuth,
    getUnreadCount
);

router.put(
    "/read-all",
    requireAuth,
    markAllRead
);

router.put(
    "/:id/read",
    requireAuth,
    markOneRead
);


export default router;

import express from "express";

import {
    getChannelNotificationPreference,
    updateChannelNotificationPreference
} from "../controllers/channelNotificationController.js";

import {
    requireAuth
} from "../middleware/authMiddleware.js";


const router = express.Router();


// ==================================================
// GET MY CHANNEL NOTIFICATION PREFERENCE
// ==================================================

router.get(
    "/channel/:channelId",
    requireAuth,
    getChannelNotificationPreference
);


// ==================================================
// UPDATE MY CHANNEL NOTIFICATION PREFERENCE
// ==================================================

router.put(
    "/channel/:channelId",
    requireAuth,
    updateChannelNotificationPreference
);


export default router;

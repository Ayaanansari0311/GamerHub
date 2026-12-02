import express from "express";

import {
    createChannel,
    getServerChannels,
    updateChannel,
    deleteChannel
} from "../controllers/channelController.js";

import { requireAuth } from "../middleware/authMiddleware.js";

import {
    requireServerPermission
} from "../middleware/permissionMiddleware.js";

const router = express.Router();

router.post(
    "/server/:serverId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    createChannel
);

router.get(
    "/server/:serverId",
    requireAuth,
    getServerChannels
);

router.put(
    "/:channelId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    updateChannel
);

router.delete(
    "/:channelId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    deleteChannel
);

export default router;
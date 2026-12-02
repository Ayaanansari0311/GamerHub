import express from "express";

import {
    sendMessage,
    getChannelMessages,
    editMessage,
    deleteMessage,
    getPinnedMessages,
    pinMessage,
    unpinMessage,
    addMessageReaction,
    removeMessageReaction
} from "../controllers/messageController.js";

import { requireAuth } from "../middleware/authMiddleware.js";


const router = express.Router();


// Pinned messages must be registered before :messageId routes
// that could otherwise capture the word "pins".
router.get(
    "/channel/:channelId/pins",
    requireAuth,
    getPinnedMessages
);

router.post(
    "/channel/:channelId",
    requireAuth,
    sendMessage
);

router.get(
    "/channel/:channelId",
    requireAuth,
    getChannelMessages
);

router.put(
    "/:messageId",
    requireAuth,
    editMessage
);

router.delete(
    "/:messageId",
    requireAuth,
    deleteMessage
);

router.post(
    "/:messageId/pin",
    requireAuth,
    pinMessage
);

router.delete(
    "/:messageId/pin",
    requireAuth,
    unpinMessage
);

router.post(
    "/:messageId/reactions",
    requireAuth,
    addMessageReaction
);

router.delete(
    "/:messageId/reactions",
    requireAuth,
    removeMessageReaction
);


export default router;

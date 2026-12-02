import express from "express";

import {
    openDirectConversation,
    listConversations,
    getConversation,
    createGroupConversation,
    renameGroupConversation,
    addGroupParticipant,
    removeGroupParticipant,
    leaveConversation,
    getDMMessages,
    sendDMMessage,
    editDMMessage,
    deleteDMMessage
} from "../controllers/dmController.js";

import { requireAuth } from "../middleware/authMiddleware.js";


const router = express.Router();


// Message edit/delete must come before :conversationId
// so "messages" is not treated as a conversation ID.
router.put(
    "/messages/:messageId",
    requireAuth,
    editDMMessage
);

router.delete(
    "/messages/:messageId",
    requireAuth,
    deleteDMMessage
);

router.post(
    "/",
    requireAuth,
    openDirectConversation
);

router.get(
    "/",
    requireAuth,
    listConversations
);

router.post(
    "/group",
    requireAuth,
    createGroupConversation
);

router.get(
    "/:conversationId",
    requireAuth,
    getConversation
);

router.put(
    "/:conversationId",
    requireAuth,
    renameGroupConversation
);

router.post(
    "/:conversationId/participants",
    requireAuth,
    addGroupParticipant
);

router.delete(
    "/:conversationId/participants/:userId",
    requireAuth,
    removeGroupParticipant
);

router.post(
    "/:conversationId/leave",
    requireAuth,
    leaveConversation
);

router.get(
    "/:conversationId/messages",
    requireAuth,
    getDMMessages
);

router.post(
    "/:conversationId/messages",
    requireAuth,
    sendDMMessage
);


export default router;

import express from "express";

import {
    createServerInvite,
    getInviteByCode,
    joinServerByInvite
} from "../controllers/inviteController.js";

import {
    requireAuth
} from "../middleware/authMiddleware.js";

import {
    requireServerPermission
} from "../middleware/permissionMiddleware.js";


const router = express.Router();


// Create an invite for a server
router.post(
    "/server/:serverId",
    requireAuth,
    requireServerPermission("MANAGE_SERVER"),
    createServerInvite
);


// View invite information
router.get(
    "/:code",
    requireAuth,
    getInviteByCode
);


// Join a server using an invite
router.post(
    "/:code/join",
    requireAuth,
    joinServerByInvite
);


export default router;
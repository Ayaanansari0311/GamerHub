import express from "express";

import {
    getChannelRolePermissions,
    setChannelRolePermission,
    removeChannelRolePermission
} from "../controllers/channelPermissionController.js";

import { requireAuth } from "../middleware/authMiddleware.js";

import {
    requireServerPermission
} from "../middleware/permissionMiddleware.js";


const router = express.Router();


// ==================================================
// GET CHANNEL PERMISSIONS
// ==================================================

router.get(
    "/channel/:channelId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    getChannelRolePermissions
);


// ==================================================
// CREATE / UPDATE ROLE OVERRIDE
// ==================================================

router.put(
    "/channel/:channelId/role/:roleId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    setChannelRolePermission
);


// ==================================================
// REMOVE ROLE OVERRIDE
// ==================================================

router.delete(
    "/channel/:channelId/role/:roleId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    removeChannelRolePermission
);


export default router;
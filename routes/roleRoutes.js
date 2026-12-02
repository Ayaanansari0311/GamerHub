import express from "express";

import {
    createRole,
    getServerRoles,
    updateRole,
    deleteRole,
    assignRoleToMember,
    removeRoleFromMember
} from "../controllers/roleController.js";

import { requireAuth } from "../middleware/authMiddleware.js";

import {
    requireServerPermission
} from "../middleware/permissionMiddleware.js";

const router = express.Router();


// Create a role inside a server
router.post(
    "/server/:serverId",
    requireAuth,
    requireServerPermission("MANAGE_ROLES"),
    createRole
);


// Get all roles inside a server
router.get(
    "/server/:serverId",
    requireAuth,
    getServerRoles
);


// Update a role
router.put(
    "/:roleId",
    requireAuth,
    requireServerPermission("MANAGE_ROLES"),
    updateRole
);

// Delete a role
router.delete(
    "/:roleId",
    requireAuth,
    requireServerPermission("MANAGE_ROLES"),
    deleteRole
);
// Assign a role to a server member
router.post(
    "/:roleId/members/:memberId",
    requireAuth,
    requireServerPermission("MANAGE_ROLES"),
    assignRoleToMember
);
// Remove a role from a server member
router.delete(
    "/:roleId/members/:memberId",
    requireAuth,
    requireServerPermission("MANAGE_ROLES"),
    removeRoleFromMember
);

export default router;


import express from "express";

import {
    createChannelCategory,
    getServerCategories,
    updateChannelCategory,
    deleteChannelCategory
} from "../controllers/categoryController.js";

import { requireAuth } from "../middleware/authMiddleware.js";
import { requireServerPermission } from "../middleware/permissionMiddleware.js";

const router = express.Router();


// Get all categories for a server
router.get(
    "/server/:serverId",
    requireAuth,
    getServerCategories
);


// Create category
router.post(
    "/server/:serverId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    createChannelCategory
);


// Update category
router.put(
    "/server/:serverId/:categoryId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    updateChannelCategory
);


// Delete category
router.delete(
    "/server/:serverId/:categoryId",
    requireAuth,
    requireServerPermission("MANAGE_CHANNELS"),
    deleteChannelCategory
);


export default router;
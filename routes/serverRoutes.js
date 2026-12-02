import express from "express";

import {
    createServer,
    getMyServers,
    getServerById,
    updateServer,
    deleteServer,
    removeServerMember
} from "../controllers/serverController.js";

import { requireAuth } from "../middleware/authMiddleware.js";

import {
    requireServerPermission,
    requireServerOwner
} from "../middleware/permissionMiddleware.js";

const router = express.Router();


router.post(
    "/",
    requireAuth,
    createServer
);


router.get(
    "/",
    requireAuth,
    getMyServers
);


router.get(
    "/:serverId",
    requireAuth,
    getServerById
);


router.put(
    "/:serverId",
    requireAuth,
    requireServerPermission("MANAGE_SERVER"),
    updateServer
);


router.delete(
    "/:serverId/members/:memberId",
    requireAuth,
    requireServerOwner,
    removeServerMember
);


router.delete(
    "/:serverId",
    requireAuth,
    requireServerOwner,
    deleteServer
);


export default router;
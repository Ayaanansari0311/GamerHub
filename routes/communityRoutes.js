import express from "express";

import {
    createCommunity,
    searchCommunities,
    getJoinedCommunities,
    getCommunity,
    updateCommunity,
    deleteCommunity,
    joinCommunity,
    leaveCommunity,
    getCommunityMembers,
    approveCommunityMember,
    removeCommunityMember,
    updateMemberRole,
    createFlair,
    getFlairs,
    deleteFlair
} from "../controllers/communityController.js";

import {
    createPost,
    listCommunityPosts,
    getReputation
} from "../controllers/communityPostController.js";

import { requireAuth } from "../middleware/authMiddleware.js";


const router = express.Router();


// Static paths before :slug.
router.post(
    "/",
    requireAuth,
    createCommunity
);

router.get(
    "/search",
    requireAuth,
    searchCommunities
);

router.get(
    "/joined",
    requireAuth,
    getJoinedCommunities
);

router.get(
    "/users/:userId/reputation",
    requireAuth,
    getReputation
);

router.get(
    "/:slug/posts",
    requireAuth,
    listCommunityPosts
);

router.post(
    "/:slug/posts",
    requireAuth,
    createPost
);

router.get(
    "/:slug",
    requireAuth,
    getCommunity
);

router.put(
    "/:slug",
    requireAuth,
    updateCommunity
);

router.delete(
    "/:slug",
    requireAuth,
    deleteCommunity
);

router.post(
    "/:slug/join",
    requireAuth,
    joinCommunity
);

router.delete(
    "/:slug/leave",
    requireAuth,
    leaveCommunity
);

router.get(
    "/:slug/members",
    requireAuth,
    getCommunityMembers
);

router.post(
    "/:slug/members/:userId/approve",
    requireAuth,
    approveCommunityMember
);

router.delete(
    "/:slug/members/:userId",
    requireAuth,
    removeCommunityMember
);

router.put(
    "/:slug/members/:userId/role",
    requireAuth,
    updateMemberRole
);

router.post(
    "/:slug/flairs",
    requireAuth,
    createFlair
);

router.get(
    "/:slug/flairs",
    requireAuth,
    getFlairs
);

router.delete(
    "/:slug/flairs/:flairId",
    requireAuth,
    deleteFlair
);


export default router;

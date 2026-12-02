import express from "express";

import {
    sendFriendRequest,
    getIncomingRequests,
    getOutgoingRequests,
    acceptFriendRequest,
    rejectFriendRequest,
    cancelFriendRequest,
    getFriends,
    removeFriend,
    followUser,
    unfollowUser,
    getFollowers,
    getFollowing,
    blockUser,
    unblockUser,
    getBlockedUsers,
    updatePresence,
    getUserPresence,
    searchUsers
} from "../controllers/socialController.js";

import {
    getMyGames,
    addGameToProfile,
    removeGameFromProfile,
    getUserGames,
    getSocialProfile,
    getMutualServers,
    getMutualGames,
    getRecentlyMet,
    getRecentlyPlayed,
    getSuggestedFriends,
    createFriendGroup,
    getFriendGroups,
    updateFriendGroup,
    deleteFriendGroup,
    addGroupMember,
    removeGroupMember,
    getActivityFeed
} from "../controllers/socialExtraController.js";

import { requireAuth } from "../middleware/authMiddleware.js";


const router = express.Router();


// Search must come before :userId params.
router.get(
    "/users/search",
    requireAuth,
    searchUsers
);

router.post(
    "/friends/request",
    requireAuth,
    sendFriendRequest
);

router.get(
    "/friends/requests/incoming",
    requireAuth,
    getIncomingRequests
);

router.get(
    "/friends/requests/outgoing",
    requireAuth,
    getOutgoingRequests
);

router.post(
    "/friends/requests/:requestId/accept",
    requireAuth,
    acceptFriendRequest
);

router.post(
    "/friends/requests/:requestId/reject",
    requireAuth,
    rejectFriendRequest
);

router.delete(
    "/friends/requests/:requestId",
    requireAuth,
    cancelFriendRequest
);

router.get(
    "/friends",
    requireAuth,
    getFriends
);

router.delete(
    "/friends/:friendId",
    requireAuth,
    removeFriend
);

router.post(
    "/follow",
    requireAuth,
    followUser
);

router.delete(
    "/follow/:userId",
    requireAuth,
    unfollowUser
);

router.get(
    "/followers",
    requireAuth,
    getFollowers
);

router.get(
    "/following",
    requireAuth,
    getFollowing
);

router.post(
    "/blocks",
    requireAuth,
    blockUser
);

router.get(
    "/blocks",
    requireAuth,
    getBlockedUsers
);

router.delete(
    "/blocks/:userId",
    requireAuth,
    unblockUser
);

router.put(
    "/presence",
    requireAuth,
    updatePresence
);

router.get(
    "/presence/:userId",
    requireAuth,
    getUserPresence
);

router.get(
    "/games",
    requireAuth,
    getMyGames
);

router.post(
    "/games",
    requireAuth,
    addGameToProfile
);

router.delete(
    "/games/:gameId",
    requireAuth,
    removeGameFromProfile
);

router.get(
    "/users/:userId/games",
    requireAuth,
    getUserGames
);

router.get(
    "/users/:userId/profile",
    requireAuth,
    getSocialProfile
);

router.get(
    "/users/:userId/mutual-servers",
    requireAuth,
    getMutualServers
);

router.get(
    "/users/:userId/mutual-games",
    requireAuth,
    getMutualGames
);

router.get(
    "/recently-met",
    requireAuth,
    getRecentlyMet
);

router.get(
    "/recently-played",
    requireAuth,
    getRecentlyPlayed
);

router.get(
    "/suggested-friends",
    requireAuth,
    getSuggestedFriends
);

router.post(
    "/groups",
    requireAuth,
    createFriendGroup
);

router.get(
    "/groups",
    requireAuth,
    getFriendGroups
);

router.put(
    "/groups/:groupId",
    requireAuth,
    updateFriendGroup
);

router.delete(
    "/groups/:groupId",
    requireAuth,
    deleteFriendGroup
);

router.post(
    "/groups/:groupId/members",
    requireAuth,
    addGroupMember
);

router.delete(
    "/groups/:groupId/members/:userId",
    requireAuth,
    removeGroupMember
);

router.get(
    "/activity",
    requireAuth,
    getActivityFeed
);


export default router;

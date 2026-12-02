import express from "express";

import {
    getPostDetail,
    editPost,
    deletePost,
    pinPost,
    unpinPost,
    lockPost,
    unlockPost,
    approvePost,
    rejectPost,
    votePost,
    removePostVote,
    getPoll,
    addPollOptions,
    votePoll,
    listComments,
    addComment,
    editComment,
    deleteComment,
    acceptAnswer,
    clearAcceptedAnswer,
    savePost,
    unsavePost,
    getSavedPosts,
    reportContent,
    listReports,
    resolveReport
} from "../controllers/communityPostController.js";

import { requireAuth } from "../middleware/authMiddleware.js";


const router = express.Router();


// Fixed paths before :postId so words like
// "saved" and "reports" are not treated as IDs.
router.get(
    "/saved",
    requireAuth,
    getSavedPosts
);

router.post(
    "/reports",
    requireAuth,
    reportContent
);

router.get(
    "/reports",
    requireAuth,
    listReports
);

router.put(
    "/reports/:reportId",
    requireAuth,
    resolveReport
);

router.put(
    "/comments/:commentId",
    requireAuth,
    editComment
);

router.delete(
    "/comments/:commentId",
    requireAuth,
    deleteComment
);

router.post(
    "/comments/:commentId/accept",
    requireAuth,
    acceptAnswer
);

router.get(
    "/:postId",
    requireAuth,
    getPostDetail
);

router.put(
    "/:postId",
    requireAuth,
    editPost
);

router.delete(
    "/:postId",
    requireAuth,
    deletePost
);

router.post(
    "/:postId/pin",
    requireAuth,
    pinPost
);

router.delete(
    "/:postId/pin",
    requireAuth,
    unpinPost
);

router.post(
    "/:postId/lock",
    requireAuth,
    lockPost
);

router.delete(
    "/:postId/lock",
    requireAuth,
    unlockPost
);

router.post(
    "/:postId/approve",
    requireAuth,
    approvePost
);

router.post(
    "/:postId/reject",
    requireAuth,
    rejectPost
);

router.post(
    "/:postId/vote",
    requireAuth,
    votePost
);

router.delete(
    "/:postId/vote",
    requireAuth,
    removePostVote
);

router.get(
    "/:postId/poll",
    requireAuth,
    getPoll
);

router.post(
    "/:postId/poll/options",
    requireAuth,
    addPollOptions
);

router.post(
    "/:postId/poll/vote",
    requireAuth,
    votePoll
);

router.get(
    "/:postId/comments",
    requireAuth,
    listComments
);

router.post(
    "/:postId/comments",
    requireAuth,
    addComment
);

router.post(
    "/:postId/save",
    requireAuth,
    savePost
);

router.delete(
    "/:postId/save",
    requireAuth,
    unsavePost
);

router.delete(
    "/:postId/accepted-answer",
    requireAuth,
    clearAcceptedAnswer
);


export default router;

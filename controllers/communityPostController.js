import prisma from "../lib/prisma.js";
import {
    createNotification,
    resolveMentionedIds,
    truncateText
} from "../lib/notifications.js";


// ==================================================
// CONSTANTS + HELPERS
// ==================================================

const POST_TYPES = [
    "DISCUSSION",
    "QUESTION",
    "GUIDE",
    "REVIEW",
    "SCREENSHOT",
    "CLIP",
    "MEME",
    "POLL",
    "ACHIEVEMENT",
    "BUILD",
    "GAME_NEWS",
    "LFG",
    "TOURNAMENT"
];

const MEDIA_REQUIRED_TYPES = ["SCREENSHOT", "CLIP", "MEME"];

const publicUserSelect = {
    id: true,
    username: true,
    displayName: true,
    avatarUrl: true,
    presenceStatus: true,
    lastSeenAt: true
};


function slugifyTag(value) {
    return String(value || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .substring(0, 50);
}


function parsePagination(query, defLimit = 20, maxLimit = 50) {
    let page = Number(query.page || 1);
    let limit = Number(query.limit || defLimit);

    if (!Number.isInteger(page) || page < 1) {
        page = 1;
    }

    if (!Number.isInteger(limit) || limit < 1) {
        limit = defLimit;
    }

    if (limit > maxLimit) {
        limit = maxLimit;
    }

    return {
        page,
        limit,
        skip: (page - 1) * limit
    };
}


async function getMembership(communityId, userId) {
    return prisma.communityMember.findUnique({
        where: {
            communityId_userId: {
                communityId,
                userId
            }
        }
    });
}


function isOwner(community, userId) {
    return community.ownerId === userId;
}


function isModerator(community, membership, userId) {
    if (isOwner(community, userId)) {
        return true;
    }

    return Boolean(
        membership &&
        membership.status === "ACTIVE" &&
        membership.role === "MODERATOR"
    );
}


function canViewCommunity(community, membership, userId) {
    if (!community.isPrivate) {
        return true;
    }

    if (isOwner(community, userId)) {
        return true;
    }

    return Boolean(
        membership && membership.status === "ACTIVE"
    );
}


function canViewPost(post, community, membership, userId) {
    if (!canViewCommunity(community, membership, userId)) {
        return false;
    }

    if (post.status === "APPROVED") {
        return true;
    }

    // Pending/rejected visible to author + mods only.
    if (post.authorId === userId) {
        return true;
    }

    return isModerator(community, membership, userId);
}


async function logActivity(userId, type, entityType = null, entityId = null) {
    try {
        await prisma.userActivity.create({
            data: {
                userId,
                type,
                entityType,
                entityId
            }
        });
    } catch (error) {
        console.error("Post activity log failed:", error.message);
    }
}


async function ensureTags(names) {
    const clean = [...new Set(
        (names || [])
            .map(n => String(n).trim().toLowerCase())
            .filter(n => n.length >= 2 && n.length <= 50)
    )].slice(0, 5);

    const tags = [];

    for (const name of clean) {
        const slug = slugifyTag(name);

        if (!slug) {
            continue;
        }

        let tag = await prisma.tag.findUnique({
            where: {
                slug
            }
        });

        if (!tag) {
            tag = await prisma.tag.create({
                data: {
                    name,
                    slug
                }
            });
        }

        tags.push(tag);
    }

    return tags;
}


async function getVoteSummary(postId, userId = null) {
    const [upvotes, downvotes, myVote, saved] = await Promise.all([
        prisma.postVote.count({
            where: {
                postId,
                type: "UPVOTE"
            }
        }),
        prisma.postVote.count({
            where: {
                postId,
                type: "DOWNVOTE"
            }
        }),
        userId
            ? prisma.postVote.findUnique({
                where: {
                    postId_userId: {
                        postId,
                        userId
                    }
                }
            })
            : null,
        userId
            ? prisma.savedPost.findUnique({
                where: {
                    userId_postId: {
                        userId,
                        postId
                    }
                },
                select: {
                    id: true
                }
            })
            : null
    ]);

    return {
        upvotes,
        downvotes,
        score: upvotes - downvotes,
        myVote: myVote?.type || null,
        isSaved: Boolean(saved)
    };
}


const postInclude = {
    author: {
        select: publicUserSelect
    },
    flair: true,
    tags: {
        include: {
            tag: true
        }
    },
    _count: {
        select: {
            votes: true,
            comments: true
        }
    }
};


// ==================================================
// CREATE POST
// POST /api/communities/:slug/posts
// ==================================================

export async function createPost(req, res) {
    try {
        const { slug } = req.params;

        const {
            type,
            title,
            content,
            mediaUrl,
            flairId,
            tags,
            data,
            pollOptions
        } = req.body;


        const community = await prisma.community.findUnique({
            where: {
                slug
            }
        });

        if (!community) {
            return res.status(404).json({
                success: false,
                message: "Community was not found."
            });
        }

        const membership = await getMembership(community.id, req.user.id);

        if (!canViewCommunity(community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "This community is private."
            });
        }

        // Must be an active member (or owner) to post.
        const isMember = isOwner(community, req.user.id) ||
            (membership && membership.status === "ACTIVE");

        if (!isMember) {
            return res.status(403).json({
                success: false,
                message: "Join this community before posting."
            });
        }

        // Locked communities? No — posts lock comments, not posting.


        const cleanType = type ? String(type).trim().toUpperCase() : "DISCUSSION";

        if (!POST_TYPES.includes(cleanType)) {
            return res.status(400).json({
                success: false,
                message: "Invalid post type."
            });
        }

        if (!title || String(title).trim().length < 3) {
            return res.status(400).json({
                success: false,
                message: "Post title must be at least 3 characters."
            });
        }

        const cleanTitle = String(title).trim().substring(0, 300);

        if (!content || String(content).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Post content is required."
            });
        }

        const cleanContent = String(content).trim();

        if (cleanContent.length > 10000) {
            return res.status(400).json({
                success: false,
                message: "Post content cannot be longer than 10000 characters."
            });
        }

        let cleanMediaUrl = null;

        if (mediaUrl !== undefined && mediaUrl !== null && String(mediaUrl).trim() !== "") {
            cleanMediaUrl = String(mediaUrl).trim().substring(0, 2048);
        }

        if (
            MEDIA_REQUIRED_TYPES.includes(cleanType) &&
            !cleanMediaUrl
        ) {
            return res.status(400).json({
                success: false,
                message: `${cleanType} posts require a media URL.`
            });
        }

        // Flair must belong to this community.
        let cleanFlairId = null;

        if (flairId !== undefined && flairId !== null && String(flairId).trim() !== "") {
            cleanFlairId = String(flairId).trim();

            const flair = await prisma.communityFlair.findFirst({
                where: {
                    id: cleanFlairId,
                    communityId: community.id
                },
                select: {
                    id: true
                }
            });

            if (!flair) {
                return res.status(400).json({
                    success: false,
                    message: "Selected flair does not belong to this community."
                });
            }
        }

        // Type-specific data validation (light, explainable).
        let cleanData = null;

        if (data !== undefined && data !== null) {
            if (typeof data !== "object" || Array.isArray(data)) {
                return res.status(400).json({
                    success: false,
                    message: "Post data must be an object."
                });
            }

            cleanData = data;

            if (cleanType === "REVIEW" && data.rating !== undefined) {
                const rating = Number(data.rating);

                if (!Number.isFinite(rating) || rating < 1 || rating > 10) {
                    return res.status(400).json({
                        success: false,
                        message: "Review rating must be between 1 and 10."
                    });
                }
            }
        }

        // Poll options at creation (optional, max 6 here, 10 total via later adds).
        let cleanPollOptions = [];

        if (pollOptions !== undefined && pollOptions !== null) {
            if (!Array.isArray(pollOptions)) {
                return res.status(400).json({
                    success: false,
                    message: "Poll options must be an array."
                });
            }

            cleanPollOptions = pollOptions
                .map(o => String(o || "").trim())
                .filter(o => o.length > 0)
                .slice(0, 6);

            if (cleanType === "POLL" && cleanPollOptions.length < 2) {
                return res.status(400).json({
                    success: false,
                    message: "Poll posts need at least 2 options."
                });
            }

            if (cleanType !== "POLL" && cleanPollOptions.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "Only POLL posts can have poll options."
                });
            }
        } else if (cleanType === "POLL") {
            // Options can be added right after creation.
            cleanPollOptions = [];
        }

        if (!Array.isArray(tags) && tags !== undefined) {
            return res.status(400).json({
                success: false,
                message: "Tags must be an array."
            });
        }

        const tagRows = await ensureTags(tags || []);
        const status = community.requireApproval ? "PENDING" : "APPROVED";

        const post = await prisma.$transaction(async (tx) => {
            const created = await tx.communityPost.create({
                data: {
                    type: cleanType,
                    title: cleanTitle,
                    content: cleanContent,
                    mediaUrl: cleanMediaUrl,
                    data: cleanData,
                    flairId: cleanFlairId,
                    status,
                    communityId: community.id,
                    authorId: req.user.id
                }
            });

            if (tagRows.length > 0) {
                await tx.postTag.createMany({
                    data: tagRows.map(t => ({
                        postId: created.id,
                        tagId: t.id
                    })),
                    skipDuplicates: true
                });
            }

            if (cleanPollOptions.length > 0) {
                await tx.pollOption.createMany({
                    data: cleanPollOptions.map((text, idx) => ({
                        postId: created.id,
                        text: text.substring(0, 100),
                        position: idx
                    }))
                });
            }

            return created;
        });

        await logActivity(req.user.id, "CREATED_POST", "POST", post.id);

        try {
            const authorLabel = req.user.displayName || req.user.username;
            const mentionedUsers = await resolveMentionedIds(
                `${cleanTitle} ${cleanContent}`,
                req.user.id
            );

            for (const u of mentionedUsers.slice(0, 5)) {
                if (!community.isPrivate) {
                    await createNotification({
                        recipientId: u.id,
                        actorId: req.user.id,
                        type: "USER_MENTION",
                        title: `${authorLabel} mentioned you in a post`,
                        body: truncateText(cleanTitle, 140),
                        entityType: "POST",
                        entityId: post.id
                    });
                } else {
                    const mm = await getMembership(community.id, u.id);

                    if (mm && mm.status === "ACTIVE") {
                        await createNotification({
                            recipientId: u.id,
                            actorId: req.user.id,
                            type: "USER_MENTION",
                            title: `${authorLabel} mentioned you in a post`,
                            body: truncateText(cleanTitle, 140),
                            entityType: "POST",
                            entityId: post.id
                        });
                    }
                }
            }
        } catch (notifyError) {
            console.error("Post mention notify failed:", notifyError.message);
        }

        const full = await prisma.communityPost.findUnique({
            where: {
                id: post.id
            },
            include: postInclude
        });

        const votes = await getVoteSummary(post.id, req.user.id);

        return res.status(201).json({
            success: true,
            message: status === "PENDING"
                ? "Post submitted. A moderator will review it."
                : "Post created successfully.",
            post: {
                ...full,
                ...votes
            }
        });

    } catch (error) {
        console.error("Create post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while creating the post."
        });
    }
}


// ==================================================
// LIST COMMUNITY POSTS (search / filter / sort)
// GET /api/communities/:slug/posts
// ==================================================

export async function listCommunityPosts(req, res) {
    try {
        const { slug } = req.params;

        const search = String(req.query.search || "").trim();
        const typeFilter = req.query.type
            ? String(req.query.type).trim().toUpperCase()
            : null;

        const flairId = req.query.flairId
            ? String(req.query.flairId).trim()
            : null;

        const tag = req.query.tag
            ? slugifyTag(req.query.tag)
            : null;

        const sort = String(req.query.sort || "new").trim().toLowerCase();
        const { page, limit, skip } = parsePagination(req.query);


        const community = await prisma.community.findUnique({
            where: {
                slug
            }
        });

        if (!community) {
            return res.status(404).json({
                success: false,
                message: "Community was not found."
            });
        }

        const membership = await getMembership(community.id, req.user.id);

        if (!canViewCommunity(community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "This community is private."
            });
        }

        if (typeFilter && !POST_TYPES.includes(typeFilter)) {
            return res.status(400).json({
                success: false,
                message: "Invalid post type filter."
            });
        }

        if (!["new", "popular", "top"].includes(sort)) {
            return res.status(400).json({
                success: false,
                message: "Sort must be new, popular or top."
            });
        }

        const mod = isModerator(community, membership, req.user.id);

        // Non-mods see approved only. Mods see everything (for queue).
        // Authors see own pending via detail, but list stays clean unless mod.
        const statusFilter = mod
            ? (
                req.query.status
                    ? String(req.query.status).trim().toUpperCase()
                    : undefined
            )
            : "APPROVED";

        if (
            statusFilter !== undefined &&
            !["PENDING", "APPROVED", "REJECTED"].includes(statusFilter)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid status filter."
            });
        }

        const where = {
            communityId: community.id,
            ...(statusFilter && {
                status: statusFilter
            }),
            ...(!statusFilter && !mod && {
                status: "APPROVED"
            }),
            ...(typeFilter && {
                type: typeFilter
            }),
            ...(flairId && {
                flairId
            }),
            ...(tag && {
                tags: {
                    some: {
                        tag: {
                            slug: tag
                        }
                    }
                }
            }),
            ...(search && {
                OR: [
                    {
                        title: {
                            contains: search,
                            mode: "insensitive"
                        }
                    },
                    {
                        content: {
                            contains: search,
                            mode: "insensitive"
                        }
                    }
                ]
            })
        };

        const orderBy = sort === "new"
            ? [
                { isPinned: "desc" },
                { createdAt: "desc" }
            ]
            : [
                { isPinned: "desc" },
                { votes: { _count: "desc" } },
                { comments: { _count: "desc" } },
                { createdAt: "desc" }
            ];

        const [rows, total] = await Promise.all([
            prisma.communityPost.findMany({
                where,
                orderBy,
                skip,
                take: limit,
                include: postInclude
            }),
            prisma.communityPost.count({ where })
        ]);

        const enriched = await Promise.all(
            rows.map(async (post) => ({
                ...post,
                ...(await getVoteSummary(post.id, req.user.id))
            }))
        );

        return res.status(200).json({
            success: true,
            posts: enriched,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("List posts error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading posts."
        });
    }
}


// ==================================================
// POST DETAIL (increments views, shareable ID)
// GET /api/posts/:postId
// ==================================================

export async function getPostDetail(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                ...postInclude,
                community: true,
                acceptedComment: {
                    include: {
                        author: {
                            select: publicUserSelect
                        }
                    }
                }
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!canViewPost(post, post.community, membership, req.user.id)) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        // View counter for trending (1 write per detail view).
        try {
            await prisma.communityPost.update({
                where: {
                    id: post.id
                },
                data: {
                    viewCount: {
                        increment: 1
                    }
                }
            });

            post.viewCount += 1;
        } catch (viewError) {
            console.error("View count failed:", viewError.message);
        }

        const votes = await getVoteSummary(post.id, req.user.id);

        return res.status(200).json({
            success: true,
            post: {
                ...post,
                ...votes,
                shareUrl: `/api/posts/${post.id}`
            }
        });

    } catch (error) {
        console.error("Get post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading the post."
        });
    }
}


// ==================================================
// EDIT OWN POST
// PUT /api/posts/:postId
// ==================================================

export async function editPost(req, res) {
    try {
        const { postId } = req.params;

        const {
            title,
            content,
            mediaUrl,
            flairId,
            tags,
            data
        } = req.body;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        if (post.authorId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "You can only edit your own posts."
            });
        }

        if (title !== undefined && String(title).trim().length < 3) {
            return res.status(400).json({
                success: false,
                message: "Post title must be at least 3 characters."
            });
        }

        if (
            content !== undefined &&
            String(content).trim().length === 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Post content is required."
            });
        }

        if (
            content !== undefined &&
            String(content).trim().length > 10000
        ) {
            return res.status(400).json({
                success: false,
                message: "Post content cannot be longer than 10000 characters."
            });
        }

        let cleanFlairId = post.flairId;

        if (flairId !== undefined) {
            if (flairId === null || String(flairId).trim() === "") {
                cleanFlairId = null;
            } else {
                const flair = await prisma.communityFlair.findFirst({
                    where: {
                        id: String(flairId).trim(),
                        communityId: post.communityId
                    },
                    select: {
                        id: true
                    }
                });

                if (!flair) {
                    return res.status(400).json({
                        success: false,
                        message: "Selected flair does not belong to this community."
                    });
                }

                cleanFlairId = flair.id;
            }
        }

        const updated = await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                ...(title !== undefined && {
                    title: String(title).trim().substring(0, 300)
                }),
                ...(content !== undefined && {
                    content: String(content).trim()
                }),
                ...(mediaUrl !== undefined && {
                    mediaUrl:
                        mediaUrl && String(mediaUrl).trim()
                            ? String(mediaUrl).trim().substring(0, configSafeMax())
                            : null
                }),
                ...(flairId !== undefined && {
                    flairId: cleanFlairId
                }),
                ...(data !== undefined && {
                    data: data && typeof data === "object" ? data : null
                }),
                editedAt: new Date()
            },
            include: postInclude
        });

        function configSafeMax() {
            return 2048;
        }

        if (tags !== undefined) {
            if (!Array.isArray(tags)) {
                return res.status(400).json({
                    success: false,
                    message: "Tags must be an array."
                });
            }

            const tagRows = await ensureTags(tags);

            await prisma.$transaction([
                prisma.postTag.deleteMany({
                    where: {
                        postId
                    }
                }),
                ...(tagRows.length > 0
                    ? [
                        prisma.postTag.createMany({
                            data: tagRows.map(t => ({
                                postId,
                                tagId: t.id
                            })),
                            skipDuplicates: true
                        })
                    ]
                    : [])
            ]);
        }

        const votes = await getVoteSummary(postId, req.user.id);

        return res.status(200).json({
            success: true,
            message: "Post updated successfully.",
            post: {
                ...updated,
                ...votes
            }
        });

    } catch (error) {
        console.error("Edit post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while editing the post."
        });
    }
}


// ==================================================
// DELETE POST (author or mod)
// DELETE /api/posts/:postId
// ==================================================

export async function deletePost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);
        const mod = isModerator(post.community, membership, req.user.id);

        if (post.authorId !== req.user.id && !mod) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to delete this post."
            });
        }

        const deletedByMod = post.authorId !== req.user.id;

        await prisma.communityPost.delete({
            where: {
                id: postId
            }
        });

        if (deletedByMod) {
            await createNotification({
                recipientId: post.authorId,
                actorId: req.user.id,
                type: "COMMUNITY_MODERATION",
                title: "A moderator deleted your post",
                body: truncateText(post.title, 140),
                entityType: "COMMUNITY",
                entityId: post.communityId
            });
        }

        return res.status(200).json({
            success: true,
            message: "Post deleted successfully."
        });

    } catch (error) {
        console.error("Delete post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deleting the post."
        });
    }
}


// ==================================================
// PIN / UNPIN (mod)
// ==================================================

export async function pinPost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!isModerator(post.community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can pin posts."
            });
        }

        await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                isPinned: true
            }
        });

        return res.status(200).json({
            success: true,
            message: "Post pinned successfully."
        });

    } catch (error) {
        console.error("Pin post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while pinning the post."
        });
    }
}


export async function unpinPost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!isModerator(post.community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can unpin posts."
            });
        }

        await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                isPinned: false
            }
        });

        return res.status(200).json({
            success: true,
            message: "Post unpinned successfully."
        });

    } catch (error) {
        console.error("Unpin post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while unpinning the post."
        });
    }
}


// ==================================================
// LOCK / UNLOCK COMMENTS (mod)
// ==================================================

export async function lockPost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!isModerator(post.community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can lock comments."
            });
        }

        await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                isLocked: true
            }
        });

        return res.status(200).json({
            success: true,
            message: "Comments locked successfully."
        });

    } catch (error) {
        console.error("Lock post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while locking comments."
        });
    }
}


export async function unlockPost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!isModerator(post.community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can unlock comments."
            });
        }

        await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                isLocked: false
            }
        });

        return res.status(200).json({
            success: true,
            message: "Comments unlocked successfully."
        });

    } catch (error) {
        console.error("Unlock post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while unlocking comments."
        });
    }
}


// ==================================================
// APPROVE / REJECT (mod, for requireApproval)
// ==================================================

export async function approvePost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!isModerator(post.community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can approve posts."
            });
        }

        await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                status: "APPROVED"
            }
        });

        await createNotification({
            recipientId: post.authorId,
            actorId: req.user.id,
            type: "COMMUNITY_MODERATION",
            title: "Your post was approved",
            body: truncateText(post.title, 140),
            entityType: "POST",
            entityId: post.id
        });

        return res.status(200).json({
            success: true,
            message: "Post approved successfully."
        });

    } catch (error) {
        console.error("Approve post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while approving the post."
        });
    }
}


export async function rejectPost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!isModerator(post.community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can reject posts."
            });
        }

        await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                status: "REJECTED"
            }
        });

        await createNotification({
            recipientId: post.authorId,
            actorId: req.user.id,
            type: "COMMUNITY_MODERATION",
            title: "Your post was rejected",
            body: truncateText(post.title, 140),
            entityType: "POST",
            entityId: post.id
        });

        return res.status(200).json({
            success: true,
            message: "Post rejected."
        });

    } catch (error) {
        console.error("Reject post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while rejecting the post."
        });
    }
}


// ==================================================
// VOTE (one row per user, switch allowed)
// POST /api/posts/:postId/vote {type}
// DELETE /api/posts/:postId/vote
// ==================================================

export async function votePost(req, res) {
    try {
        const { postId } = req.params;
        const { type } = req.body;

        if (!type || !["UPVOTE", "DOWNVOTE"].includes(String(type).trim().toUpperCase())) {
            return res.status(400).json({
                success: false,
                message: "Vote type must be UPVOTE or DOWNVOTE."
            });
        }

        const cleanType = String(type).trim().toUpperCase();

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!canViewPost(post, post.community, membership, req.user.id)) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        if (post.authorId === req.user.id) {
            return res.status(400).json({
                success: false,
                message: "You cannot vote on your own post."
            });
        }

        const vote = await prisma.postVote.upsert({
            where: {
                postId_userId: {
                    postId,
                    userId: req.user.id
                }
            },
            update: {
                type: cleanType
            },
            create: {
                postId,
                userId: req.user.id,
                type: cleanType
            }
        });

        const summary = await getVoteSummary(postId, req.user.id);

        if (cleanType === "UPVOTE") {
            await createNotification({
                recipientId: post.authorId,
                actorId: req.user.id,
                type: "POST_UPVOTE",
                title: `${req.user.displayName || req.user.username} upvoted your post`,
                body: truncateText(post.title, 140),
                entityType: "POST",
                entityId: post.id
            });
        }

        return res.status(200).json({
            success: true,
            message: "Vote recorded successfully.",
            vote,
            ...summary
        });

    } catch (error) {
        console.error("Vote post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while voting."
        });
    }
}


export async function removePostVote(req, res) {
    try {
        const { postId } = req.params;

        const vote = await prisma.postVote.findUnique({
            where: {
                postId_userId: {
                    postId,
                    userId: req.user.id
                }
            }
        });

        if (!vote) {
            return res.status(404).json({
                success: false,
                message: "Vote was not found."
            });
        }

        await prisma.postVote.delete({
            where: {
                id: vote.id
            }
        });

        const summary = await getVoteSummary(postId, req.user.id);

        return res.status(200).json({
            success: true,
            message: "Vote removed successfully.",
            ...summary
        });

    } catch (error) {
        console.error("Remove vote error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while removing the vote."
        });
    }
}


// ==================================================
// POLL: OPTIONS + VOTE (one vote per post, change allowed)
// ==================================================

export async function getPoll(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        if (post.type !== "POLL") {
            return res.status(400).json({
                success: false,
                message: "This post is not a poll."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!canViewPost(post, post.community, membership, req.user.id)) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const options = await prisma.pollOption.findMany({
            where: {
                postId
            },
            orderBy: {
                position: "asc"
            },
            include: {
                _count: {
                    select: {
                        votes: true
                    }
                }
            }
        });

        const myVotes = await prisma.pollVote.findMany({
            where: {
                userId: req.user.id,
                option: {
                    postId
                }
            },
            select: {
                optionId: true
            }
        });

        const myOptionIds = new Set(myVotes.map(v => v.optionId));

        return res.status(200).json({
            success: true,
            options: options.map(o => ({
                ...o,
                voteCount: o._count.votes,
                myVote: myOptionIds.has(o.id)
            }))
        });

    } catch (error) {
        console.error("Get poll error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading the poll."
        });
    }
}


export async function addPollOptions(req, res) {
    try {
        const { postId } = req.params;
        const { options } = req.body;

        if (!Array.isArray(options) || options.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Poll options must be a non-empty array."
            });
        }

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        if (post.type !== "POLL") {
            return res.status(400).json({
                success: false,
                message: "Only POLL posts can have poll options."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);
        const mod = isModerator(post.community, membership, req.user.id);

        if (post.authorId !== req.user.id && !mod) {
            return res.status(403).json({
                success: false,
                message: "Only the author or moderators can add poll options."
            });
        }

        const existingCount = await prisma.pollOption.count({
            where: {
                postId
            }
        });

        const clean = options
            .map(o => String(o || "").trim())
            .filter(o => o.length > 0)
            .slice(0, Math.max(0, 10 - existingCount));

        if (clean.length === 0) {
            return res.status(400).json({
                success: false,
                message: "No valid options provided (10 maximum per poll)."
            });
        }

        await prisma.pollOption.createMany({
            data: clean.map((text, idx) => ({
                postId,
                text: text.substring(0, 100),
                position: existingCount + idx
            }))
        });

        return res.status(201).json({
            success: true,
            message: "Poll options added successfully."
        });

    } catch (error) {
        console.error("Add poll options error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while adding poll options."
        });
    }
}


export async function votePoll(req, res) {
    try {
        const { postId } = req.params;
        const { optionId } = req.body;

        if (!optionId) {
            return res.status(400).json({
                success: false,
                message: "Poll option ID is required."
            });
        }

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        if (post.type !== "POLL") {
            return res.status(400).json({
                success: false,
                message: "This post is not a poll."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!canViewPost(post, post.community, membership, req.user.id)) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const option = await prisma.pollOption.findFirst({
            where: {
                id: String(optionId).trim(),
                postId
            }
        });

        if (!option) {
            return res.status(404).json({
                success: false,
                message: "Poll option was not found."
            });
        }

        // One vote per poll: move existing vote to new option.
        const existingVotes = await prisma.pollVote.findMany({
            where: {
                userId: req.user.id,
                option: {
                    postId
                }
            },
            select: {
                id: true,
                optionId: true
            }
        });

        await prisma.$transaction([
            ...(existingVotes.length > 0
                ? [
                    prisma.pollVote.deleteMany({
                        where: {
                            id: {
                                in: existingVotes.map(v => v.id)
                            }
                        }
                    })
                ]
                : []),
            prisma.pollVote.create({
                data: {
                    optionId: option.id,
                    userId: req.user.id
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            message: "Poll vote recorded successfully."
        });

    } catch (error) {
        console.error("Vote poll error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while voting in the poll."
        });
    }
}


// ==================================================
// COMMENTS (nested, paginated)
// ==================================================

const commentInclude = {
    author: {
        select: publicUserSelect
    },
    _count: {
        select: {
            replies: true
        }
    }
};


async function getCommentDepth(commentId, maxSteps = 10) {
    let depth = 0;
    let currentId = commentId;

    for (let i = 0; i < maxSteps; i++) {
        const row = await prisma.postComment.findUnique({
            where: {
                id: currentId
            },
            select: {
                parentId: true
            }
        });

        if (!row || !row.parentId) {
            break;
        }

        depth += 1;
        currentId = row.parentId;
    }

    return depth;
}


export async function listComments(req, res) {
    try {
        const { postId } = req.params;

        const parentId = req.query.parentId
            ? String(req.query.parentId).trim()
            : null;

        const sort = String(req.query.sort || "old").trim().toLowerCase();
        const { page, limit, skip } = parsePagination(req.query);

        if (!["old", "new"].includes(sort)) {
            return res.status(400).json({
                success: false,
                message: "Sort must be old or new."
            });
        }

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!canViewPost(post, post.community, membership, req.user.id)) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const where = {
            postId,
            parentId
        };

        const [rows, total] = await Promise.all([
            prisma.postComment.findMany({
                where,
                orderBy: sort === "old"
                    ? { createdAt: "asc" }
                    : { createdAt: "desc" },
                skip,
                take: limit,
                include: commentInclude
            }),
            prisma.postComment.count({ where })
        ]);

        return res.status(200).json({
            success: true,
            comments: rows,
            acceptedCommentId: post.acceptedCommentId,
            isLocked: post.isLocked,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("List comments error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading comments."
        });
    }
}


export async function addComment(req, res) {
    try {
        const { postId } = req.params;
        const { content, parentId } = req.body;

        if (!content || String(content).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Comment content is required."
            });
        }

        const cleanContent = String(content).trim();

        if (cleanContent.length > 2000) {
            return res.status(400).json({
                success: false,
                message: "Comment cannot be longer than 2000 characters."
            });
        }

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!canViewPost(post, post.community, membership, req.user.id)) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const mod = isModerator(post.community, membership, req.user.id);

        if (post.isLocked && !mod) {
            return res.status(403).json({
                success: false,
                message: "Comments are locked on this post."
            });
        }

        let cleanParentId = null;

        if (parentId !== undefined && parentId !== null && String(parentId).trim() !== "") {
            cleanParentId = String(parentId).trim();

            const parent = await prisma.postComment.findUnique({
                where: {
                    id: cleanParentId
                },
                select: {
                    id: true,
                    postId: true
                }
            });

            if (!parent) {
                return res.status(404).json({
                    success: false,
                    message: "Parent comment was not found."
                });
            }

            if (parent.postId !== postId) {
                return res.status(400).json({
                    success: false,
                    message: "Parent comment belongs to a different post."
                });
            }

            const depth = await getCommentDepth(cleanParentId);

            if (depth >= 4) {
                return res.status(400).json({
                    success: false,
                    message: "Maximum reply depth reached."
                });
            }
        }

        const comment = await prisma.postComment.create({
            data: {
                content: cleanContent,
                postId,
                authorId: req.user.id,
                parentId: cleanParentId
            },
            include: commentInclude
        });

        try {
            const authorLabel = req.user.displayName || req.user.username;
            const alreadyNotified = new Set([req.user.id]);

            if (cleanParentId) {
                const parent = await prisma.postComment.findUnique({
                    where: {
                        id: cleanParentId
                    },
                    select: {
                        authorId: true
                    }
                });

                if (parent && parent.authorId !== req.user.id) {
                    await createNotification({
                        recipientId: parent.authorId,
                        actorId: req.user.id,
                        type: "COMMENT_REPLY",
                        title: `${authorLabel} replied to your comment`,
                        body: truncateText(cleanContent, 140),
                        entityType: "POST",
                        entityId: post.id
                    });

                    alreadyNotified.add(parent.authorId);
                }
            } else if (post.authorId !== req.user.id) {
                await createNotification({
                    recipientId: post.authorId,
                    actorId: req.user.id,
                    type: post.type === "LFG" ? "LFG_REQUEST" : "POST_REPLY",
                    title: post.type === "LFG"
                        ? `${authorLabel} responded to your LFG post`
                        : `${authorLabel} commented on your post`,
                    body: truncateText(cleanContent, 140),
                    entityType: "POST",
                    entityId: post.id
                });

                alreadyNotified.add(post.authorId);
            }

            const mentionedUsers = await resolveMentionedIds(cleanContent, req.user.id);

            for (const u of mentionedUsers.slice(0, 5)) {
                if (alreadyNotified.has(u.id)) {
                    continue;
                }

                await createNotification({
                    recipientId: u.id,
                    actorId: req.user.id,
                    type: "USER_MENTION",
                    title: `${authorLabel} mentioned you in a comment`,
                    body: truncateText(cleanContent, 140),
                    entityType: "POST",
                    entityId: post.id
                });
            }
        } catch (notifyError) {
            console.error("Comment notify failed:", notifyError.message);
        }

        return res.status(201).json({
            success: true,
            message: "Comment added successfully.",
            comment
        });

    } catch (error) {
        console.error("Add comment error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while adding the comment."
        });
    }
}


export async function editComment(req, res) {
    try {
        const { commentId } = req.params;
        const { content } = req.body;

        if (!content || String(content).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Comment content is required."
            });
        }

        const cleanContent = String(content).trim();

        if (cleanContent.length > 2000) {
            return res.status(400).json({
                success: false,
                message: "Comment cannot be longer than 2000 characters."
            });
        }

        const comment = await prisma.postComment.findUnique({
            where: {
                id: commentId
            }
        });

        if (!comment) {
            return res.status(404).json({
                success: false,
                message: "Comment was not found."
            });
        }

        if (comment.authorId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "You can only edit your own comments."
            });
        }

        const updated = await prisma.postComment.update({
            where: {
                id: commentId
            },
            data: {
                content: cleanContent,
                editedAt: new Date()
            },
            include: commentInclude
        });

        return res.status(200).json({
            success: true,
            message: "Comment updated successfully.",
            comment: updated
        });

    } catch (error) {
        console.error("Edit comment error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while editing the comment."
        });
    }
}


export async function deleteComment(req, res) {
    try {
        const { commentId } = req.params;

        const comment = await prisma.postComment.findUnique({
            where: {
                id: commentId
            },
            include: {
                post: {
                    include: {
                        community: true
                    }
                }
            }
        });

        if (!comment) {
            return res.status(404).json({
                success: false,
                message: "Comment was not found."
            });
        }

        const membership = await getMembership(
            comment.post.communityId,
            req.user.id
        );

        const mod = isModerator(
            comment.post.community,
            membership,
            req.user.id
        );

        if (comment.authorId !== req.user.id && !mod) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to delete this comment."
            });
        }

        // Clear accepted-answer link first (FK SetNull handles it,
        // but explicit clear keeps intent obvious).
        if (comment.post.acceptedCommentId === comment.id) {
            await prisma.communityPost.update({
                where: {
                    id: comment.postId
                },
                data: {
                    acceptedCommentId: null
                }
            });
        }

        const deletedByMod = comment.authorId !== req.user.id;

        await prisma.postComment.delete({
            where: {
                id: commentId
            }
        });

        if (deletedByMod) {
            await createNotification({
                recipientId: comment.authorId,
                actorId: req.user.id,
                type: "COMMUNITY_MODERATION",
                title: "A moderator deleted your comment",
                body: truncateText(comment.content, 140),
                entityType: "POST",
                entityId: comment.postId
            });
        }

        return res.status(200).json({
            success: true,
            message: "Comment deleted successfully."
        });

    } catch (error) {
        console.error("Delete comment error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deleting the comment."
        });
    }
}


// ==================================================
// ACCEPTED ANSWER (QUESTION posts, author or mod)
// POST /api/posts/comments/:commentId/accept
// DELETE /api/posts/:postId/accepted-answer
// ==================================================

export async function acceptAnswer(req, res) {
    try {
        const { commentId } = req.params;

        const comment = await prisma.postComment.findUnique({
            where: {
                id: commentId
            },
            include: {
                post: {
                    include: {
                        community: true
                    }
                }
            }
        });

        if (!comment) {
            return res.status(404).json({
                success: false,
                message: "Comment was not found."
            });
        }

        if (comment.post.type !== "QUESTION") {
            return res.status(400).json({
                success: false,
                message: "Only QUESTION posts can have an accepted answer."
            });
        }

        const membership = await getMembership(
            comment.post.communityId,
            req.user.id
        );

        const mod = isModerator(
            comment.post.community,
            membership,
            req.user.id
        );

        if (comment.post.authorId !== req.user.id && !mod) {
            return res.status(403).json({
                success: false,
                message: "Only the author or moderators can accept an answer."
            });
        }

        const replaced = Boolean(
            comment.post.acceptedCommentId &&
            comment.post.acceptedCommentId !== comment.id
        );

        await prisma.communityPost.update({
            where: {
                id: comment.postId
            },
            data: {
                acceptedCommentId: comment.id
            }
        });

        await createNotification({
            recipientId: comment.authorId,
            actorId: req.user.id,
            type: "ANSWER_ACCEPTED",
            title: "Your answer was accepted",
            body: truncateText(comment.content, 140),
            entityType: "POST",
            entityId: comment.postId
        });

        return res.status(200).json({
            success: true,
            message: replaced
                ? "Accepted answer replaced successfully."
                : "Answer marked as accepted."
        });

    } catch (error) {
        console.error("Accept answer error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while accepting the answer."
        });
    }
}


export async function clearAcceptedAnswer(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);
        const mod = isModerator(post.community, membership, req.user.id);

        if (post.authorId !== req.user.id && !mod) {
            return res.status(403).json({
                success: false,
                message: "Only the author or moderators can clear the accepted answer."
            });
        }

        if (!post.acceptedCommentId) {
            return res.status(404).json({
                success: false,
                message: "This post has no accepted answer."
            });
        }

        await prisma.communityPost.update({
            where: {
                id: postId
            },
            data: {
                acceptedCommentId: null
            }
        });

        return res.status(200).json({
            success: true,
            message: "Accepted answer cleared successfully."
        });

    } catch (error) {
        console.error("Clear accepted answer error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while clearing the accepted answer."
        });
    }
}


// ==================================================
// SAVED POSTS
// ==================================================

export async function savePost(req, res) {
    try {
        const { postId } = req.params;

        const post = await prisma.communityPost.findUnique({
            where: {
                id: postId
            },
            include: {
                community: true
            }
        });

        if (!post) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const membership = await getMembership(post.communityId, req.user.id);

        if (!canViewPost(post, post.community, membership, req.user.id)) {
            return res.status(404).json({
                success: false,
                message: "Post was not found."
            });
        }

        const existing = await prisma.savedPost.findUnique({
            where: {
                userId_postId: {
                    userId: req.user.id,
                    postId
                }
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "Post is already saved."
            });
        }

        await prisma.savedPost.create({
            data: {
                userId: req.user.id,
                postId
            }
        });

        return res.status(201).json({
            success: true,
            message: "Post saved successfully."
        });

    } catch (error) {
        console.error("Save post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while saving the post."
        });
    }
}


export async function unsavePost(req, res) {
    try {
        const { postId } = req.params;

        const saved = await prisma.savedPost.findUnique({
            where: {
                userId_postId: {
                    userId: req.user.id,
                    postId
                }
            }
        });

        if (!saved) {
            return res.status(404).json({
                success: false,
                message: "Saved post was not found."
            });
        }

        await prisma.savedPost.delete({
            where: {
                id: saved.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "Post unsaved successfully."
        });

    } catch (error) {
        console.error("Unsave post error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while unsaving the post."
        });
    }
}


export async function getSavedPosts(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.savedPost.findMany({
                where: {
                    userId: req.user.id
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    post: {
                        include: {
                            ...postInclude,
                            community: {
                                select: {
                                    id: true,
                                    name: true,
                                    slug: true,
                                    iconUrl: true
                                }
                            }
                        }
                    }
                }
            }),
            prisma.savedPost.count({
                where: {
                    userId: req.user.id
                }
            })
        ]);

        const enriched = await Promise.all(
            rows.map(async (row) => ({
                ...row,
                post: {
                    ...row.post,
                    ...(await getVoteSummary(row.post.id, req.user.id))
                }
            }))
        );

        return res.status(200).json({
            success: true,
            saved: enriched,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get saved posts error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading saved posts."
        });
    }
}


// ==================================================
// REPORTS
// ==================================================

export async function reportContent(req, res) {
    try {
        const { postId, commentId, reason } = req.body;

        if (!reason || String(reason).trim().length < 5) {
            return res.status(400).json({
                success: false,
                message: "Report reason must be at least 5 characters."
            });
        }

        const cleanReason = String(reason).trim().substring(0, 500);

        const hasPost = postId && String(postId).trim() !== "";
        const hasComment = commentId && String(commentId).trim() !== "";

        if ((hasPost && hasComment) || (!hasPost && !hasComment)) {
            return res.status(400).json({
                success: false,
                message: "Report exactly one post or one comment."
            });
        }

        let communityId = null;

        if (hasPost) {
            const post = await prisma.communityPost.findUnique({
                where: {
                    id: String(postId).trim()
                },
                include: {
                    community: true
                }
            });

            if (!post) {
                return res.status(404).json({
                    success: false,
                    message: "Post was not found."
                });
            }

            const membership = await getMembership(post.communityId, req.user.id);

            if (!canViewPost(post, post.community, membership, req.user.id)) {
                return res.status(404).json({
                    success: false,
                    message: "Post was not found."
                });
            }

            communityId = post.communityId;

            const duplicate = await prisma.report.findFirst({
                where: {
                    reporterId: req.user.id,
                    postId: post.id,
                    status: "PENDING"
                },
                select: {
                    id: true
                }
            });

            if (duplicate) {
                return res.status(409).json({
                    success: false,
                    message: "You already reported this post."
                });
            }
        }

        if (hasComment) {
            const comment = await prisma.postComment.findUnique({
                where: {
                    id: String(commentId).trim()
                },
                include: {
                    post: {
                        include: {
                            community: true
                        }
                    }
                }
            });

            if (!comment) {
                return res.status(404).json({
                    success: false,
                    message: "Comment was not found."
                });
            }

            const membership = await getMembership(
                comment.post.communityId,
                req.user.id
            );

            if (
                !canViewPost(
                    comment.post,
                    comment.post.community,
                    membership,
                    req.user.id
                )
            ) {
                return res.status(404).json({
                    success: false,
                    message: "Comment was not found."
                });
            }

            communityId = comment.post.communityId;

            const duplicate = await prisma.report.findFirst({
                where: {
                    reporterId: req.user.id,
                    commentId: comment.id,
                    status: "PENDING"
                },
                select: {
                    id: true
                }
            });

            if (duplicate) {
                return res.status(409).json({
                    success: false,
                    message: "You already reported this comment."
                });
            }
        }

        const report = await prisma.report.create({
            data: {
                reason: cleanReason,
                reporterId: req.user.id,
                ...(hasPost && {
                    postId: String(postId).trim()
                }),
                ...(hasComment && {
                    commentId: String(commentId).trim()
                })
            }
        });

        return res.status(201).json({
            success: true,
            message: "Report submitted successfully.",
            report,
            communityId
        });

    } catch (error) {
        console.error("Report content error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while submitting the report."
        });
    }
}


export async function listReports(req, res) {
    try {
        const communitySlug = req.query.communitySlug
            ? String(req.query.communitySlug).trim()
            : null;

        const statusFilter = req.query.status
            ? String(req.query.status).trim().toUpperCase()
            : null;

        if (!communitySlug) {
            return res.status(400).json({
                success: false,
                message: "communitySlug query is required."
            });
        }

        if (
            statusFilter &&
            !["PENDING", "ACTIONED", "DISMISSED"].includes(statusFilter)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid report status filter."
            });
        }

        const community = await prisma.community.findUnique({
            where: {
                slug: communitySlug
            }
        });

        if (!community) {
            return res.status(404).json({
                success: false,
                message: "Community was not found."
            });
        }

        const membership = await getMembership(community.id, req.user.id);

        if (!isModerator(community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can view reports."
            });
        }

        const { page, limit, skip } = parsePagination(req.query);

        const where = {
            ...(statusFilter && {
                status: statusFilter
            }),
            OR: [
                {
                    post: {
                        communityId: community.id
                    }
                },
                {
                    comment: {
                        post: {
                            communityId: community.id
                        }
                    }
                }
            ]
        };

        const [rows, total] = await Promise.all([
            prisma.report.findMany({
                where,
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    reporter: {
                        select: publicUserSelect
                    },
                    post: {
                        select: {
                            id: true,
                            title: true,
                            communityId: true
                        }
                    },
                    comment: {
                        select: {
                            id: true,
                            content: true,
                            postId: true
                        }
                    }
                }
            }),
            prisma.report.count({ where })
        ]);

        return res.status(200).json({
            success: true,
            reports: rows,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("List reports error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading reports."
        });
    }
}


export async function resolveReport(req, res) {
    try {
        const { reportId } = req.params;
        const { status } = req.body;

        if (!status || !["ACTIONED", "DISMISSED"].includes(String(status).trim().toUpperCase())) {
            return res.status(400).json({
                success: false,
                message: "Status must be ACTIONED or DISMISSED."
            });
        }

        const report = await prisma.report.findUnique({
            where: {
                id: reportId
            },
            include: {
                post: {
                    select: {
                        communityId: true
                    }
                },
                comment: {
                    include: {
                        post: {
                            select: {
                                communityId: true
                            }
                        }
                    }
                }
            }
        });

        if (!report) {
            return res.status(404).json({
                success: false,
                message: "Report was not found."
            });
        }

        const communityId = report.post?.communityId ||
            report.comment?.post?.communityId;

        if (!communityId) {
            return res.status(404).json({
                success: false,
                message: "Report target was not found."
            });
        }

        const community = await prisma.community.findUnique({
            where: {
                id: communityId
            }
        });

        const membership = await getMembership(communityId, req.user.id);

        if (!isModerator(community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can resolve reports."
            });
        }

        const updated = await prisma.report.update({
            where: {
                id: reportId
            },
            data: {
                status: String(status).trim().toUpperCase(),
                resolvedById: req.user.id
            }
        });

        await createNotification({
            recipientId: report.reporterId,
            actorId: req.user.id,
            type: "COMMUNITY_MODERATION",
            title: `Your report was ${String(status).trim().toLowerCase()}`,
            body: "A moderator reviewed your report.",
            entityType: "REPORT",
            entityId: report.id
        });

        return res.status(200).json({
            success: true,
            message: "Report resolved successfully.",
            report: updated
        });

    } catch (error) {
        console.error("Resolve report error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while resolving the report."
        });
    }
}


// ==================================================
// REPUTATION (deterministic, explainable)
// score = 10*accepted + 2*upvotes - downvotes + posts + comments
// ==================================================

export async function getReputation(req, res) {
    try {
        const { userId } = req.params;

        const user = await prisma.user.findUnique({
            where: {
                id: userId
            },
            select: {
                id: true,
                username: true,
                displayName: true,
                avatarUrl: true,
                accountStatus: true
            }
        });

        if (!user || user.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        const [
            posts,
            commentsCount,
            upvotesReceived,
            downvotesReceived,
            acceptedAnswers
        ] = await Promise.all([
            prisma.communityPost.count({
                where: {
                    authorId: userId,
                    status: "APPROVED"
                }
            }),
            prisma.postComment.count({
                where: {
                    authorId: userId
                }
            }),
            prisma.postVote.count({
                where: {
                    type: "UPVOTE",
                    post: {
                        authorId: userId,
                        status: "APPROVED"
                    }
                }
            }),
            prisma.postVote.count({
                where: {
                    type: "DOWNVOTE",
                    post: {
                        authorId: userId,
                        status: "APPROVED"
                    }
                }
            }),
            prisma.communityPost.count({
                where: {
                    acceptedComment: {
                        authorId: userId
                    }
                }
            })
        ]);

        const score = Math.max(
            0,
            acceptedAnswers * 10 +
            upvotesReceived * 2 -
            downvotesReceived +
            posts +
            commentsCount
        );

        return res.status(200).json({
            success: true,
            user,
            reputation: {
                score,
                posts,
                comments: commentsCount,
                upvotesReceived,
                downvotesReceived,
                acceptedAnswers,
                formula: "10*accepted + 2*upvotes - downvotes + posts + comments (min 0)"
            }
        });

    } catch (error) {
        console.error("Get reputation error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading reputation."
        });
    }
}

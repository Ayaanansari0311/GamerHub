import prisma from "../lib/prisma.js";
import { createNotification } from "../lib/notifications.js";


// ==================================================
// HELPERS
// ==================================================

const publicUserSelect = {
    id: true,
    username: true,
    displayName: true,
    avatarUrl: true,
    bio: true,
    accountStatus: true,
    presenceStatus: true,
    lastSeenAt: true,
    createdAt: true
};


function orderPair(a, b) {
    return a < b ? [a, b] : [b, a];
}


function effectivePresence(user) {
    if (!user) {
        return "OFFLINE";
    }

    if (user.presenceStatus === "AWAY") {
        return "AWAY";
    }

    if (!user.lastSeenAt) {
        return "OFFLINE";
    }

    const staleMs = Date.now() - new Date(user.lastSeenAt).getTime();

    // Offline when heartbeat is stale (> 5 minutes).
    if (staleMs > 5 * 60 * 1000) {
        return "OFFLINE";
    }

    return "ONLINE";
}


function withPresence(user) {
    if (!user) {
        return user;
    }

    return {
        ...user,
        effectiveStatus: effectivePresence(user)
    };
}


async function resolveTargetUser({ userId, username }) {
    if (userId !== undefined && userId !== null && String(userId).trim() !== "") {
        const byId = await prisma.user.findUnique({
            where: {
                id: String(userId).trim()
            },
            select: publicUserSelect
        });

        if (byId) {
            return byId;
        }
    }

    if (username !== undefined && username !== null && String(username).trim() !== "") {
        const clean = String(username).trim().toLowerCase();

        const byName = await prisma.user.findUnique({
            where: {
                username: clean
            },
            select: publicUserSelect
        });

        if (byName) {
            return byName;
        }
    }

    return null;
}


async function isBlockedEitherWay(a, b) {
    const block = await prisma.block.findFirst({
        where: {
            OR: [
                {
                    blockerId: a,
                    blockedId: b
                },
                {
                    blockerId: b,
                    blockedId: a
                }
            ]
        },
        select: {
            id: true
        }
    });

    return Boolean(block);
}


async function areFriends(a, b) {
    const [low, high] = orderPair(a, b);

    const row = await prisma.friendship.findUnique({
        where: {
            user1Id_user2Id: {
                user1Id: low,
                user2Id: high
            }
        },
        select: {
            id: true
        }
    });

    return Boolean(row);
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
        console.error("Log activity error:", error.message);
    }
}


export async function recordEncounter({
    observerId,
    metId,
    reason = "SERVER",
    serverId = null,
    conversationId = null
}) {
    if (!observerId || !metId || observerId === metId) {
        return;
    }

    try {
        await prisma.socialEncounter.upsert({
            where: {
                userId_otherUserId: {
                    userId: observerId,
                    otherUserId: metId
                }
            },
            update: {
                reason,
                serverId,
                conversationId,
                lastMetAt: new Date(),
                timesMet: {
                    increment: 1
                }
            },
            create: {
                userId: observerId,
                otherUserId: metId,
                reason,
                serverId,
                conversationId,
                timesMet: 1,
                lastMetAt: new Date()
            }
        });
    } catch (error) {
        console.error("Record encounter error:", error.message);
    }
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


// ==================================================
// SEND FRIEND REQUEST
// POST /api/social/friends/request
// ==================================================

export async function sendFriendRequest(req, res) {
    try {
        const {
            receiverId,
            userId,
            username
        } = req.body;

        const targetInput = receiverId || userId;
        const targetUsername = username;

        if (!targetInput && !targetUsername) {
            return res.status(400).json({
                success: false,
                message: "Friend username or user ID is required."
            });
        }

        const target = await resolveTargetUser({
            userId: targetInput,
            username: targetUsername
        });

        if (!target) {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (target.id === req.user.id) {
            return res.status(400).json({
                success: false,
                message: "You cannot send a friend request to yourself."
            });
        }

        if (target.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (await isBlockedEitherWay(req.user.id, target.id)) {
            return res.status(403).json({
                success: false,
                message: "You cannot send a friend request to this user."
            });
        }

        if (await areFriends(req.user.id, target.id)) {
            return res.status(409).json({
                success: false,
                message: "You are already friends with this user."
            });
        }

        // Reverse pending request exists -> ask to accept instead.
        const reversePending = await prisma.friendRequest.findFirst({
            where: {
                senderId: target.id,
                receiverId: req.user.id,
                status: "PENDING"
            },
            select: {
                id: true
            }
        });

        if (reversePending) {
            return res.status(409).json({
                success: false,
                message: "This user already sent you a friend request. Accept it instead.",
                requestId: reversePending.id
            });
        }

        const existing = await prisma.friendRequest.findUnique({
            where: {
                senderId_receiverId: {
                    senderId: req.user.id,
                    receiverId: target.id
                }
            }
        });

        if (existing) {
            if (existing.status === "PENDING") {
                return res.status(409).json({
                    success: false,
                    message: "Friend request already sent."
                });
            }

            if (existing.status === "ACCEPTED") {
                return res.status(409).json({
                    success: false,
                    message: "You are already friends with this user."
                });
            }

            // Revive rejected/cancelled requests.
            const revived = await prisma.friendRequest.update({
                where: {
                    id: existing.id
                },
                data: {
                    status: "PENDING",
                    respondedAt: null
                },
                include: {
                    receiver: {
                        select: publicUserSelect
                    }
                }
            });

            return res.status(200).json({
                success: true,
                message: "Friend request sent successfully.",
                request: revived
            });
        }

        const request = await prisma.friendRequest.create({
            data: {
                senderId: req.user.id,
                receiverId: target.id,
                status: "PENDING"
            },
            include: {
                receiver: {
                    select: publicUserSelect
                }
            }
        });

        await createNotification({
            recipientId: target.id,
            actorId: req.user.id,
            type: "FRIEND_REQUEST_RECEIVED",
            title: `${req.user.displayName || req.user.username} sent you a friend request`,
            body: "Accept it from your pending requests.",
            entityType: "FRIEND_REQUEST",
            entityId: request.id
        });

        return res.status(201).json({
            success: true,
            message: "Friend request sent successfully.",
            request
        });

    } catch (error) {
        console.error("Send friend request error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while sending the friend request."
        });
    }
}


// ==================================================
// INCOMING / OUTGOING REQUESTS
// ==================================================

export async function getIncomingRequests(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.friendRequest.findMany({
                where: {
                    receiverId: req.user.id,
                    status: "PENDING"
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    sender: {
                        select: publicUserSelect
                    }
                }
            }),
            prisma.friendRequest.count({
                where: {
                    receiverId: req.user.id,
                    status: "PENDING"
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            requests: rows,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get incoming requests error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading friend requests."
        });
    }
}


export async function getOutgoingRequests(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.friendRequest.findMany({
                where: {
                    senderId: req.user.id,
                    status: "PENDING"
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    receiver: {
                        select: publicUserSelect
                    }
                }
            }),
            prisma.friendRequest.count({
                where: {
                    senderId: req.user.id,
                    status: "PENDING"
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            requests: rows,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get outgoing requests error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading friend requests."
        });
    }
}


// ==================================================
// ACCEPT / REJECT / CANCEL
// ==================================================

export async function acceptFriendRequest(req, res) {
    try {
        const { requestId } = req.params;

        const request = await prisma.friendRequest.findUnique({
            where: {
                id: requestId
            }
        });

        if (!request) {
            return res.status(404).json({
                success: false,
                message: "Friend request was not found."
            });
        }

        if (request.receiverId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the receiver can accept this request."
            });
        }

        if (request.status !== "PENDING") {
            return res.status(409).json({
                success: false,
                message: "This friend request is no longer pending."
            });
        }

        if (await isBlockedEitherWay(request.senderId, request.receiverId)) {
            return res.status(403).json({
                success: false,
                message: "This request cannot be accepted because a block exists."
            });
        }

        const [low, high] = orderPair(request.senderId, request.receiverId);

        await prisma.$transaction([
            prisma.friendRequest.update({
                where: {
                    id: request.id
                },
                data: {
                    status: "ACCEPTED",
                    respondedAt: new Date()
                }
            }),
            prisma.friendship.upsert({
                where: {
                    user1Id_user2Id: {
                        user1Id: low,
                        user2Id: high
                    }
                },
                update: {},
                create: {
                    user1Id: low,
                    user2Id: high
                }
            })
        ]);

        await logActivity(request.senderId, "MADE_FRIEND", "USER", request.receiverId);
        await logActivity(request.receiverId, "MADE_FRIEND", "USER", request.senderId);

        await createNotification({
            recipientId: request.senderId,
            actorId: req.user.id,
            type: "FRIEND_REQUEST_ACCEPTED",
            title: `${req.user.displayName || req.user.username} accepted your friend request`,
            body: "You are now friends.",
            entityType: "FRIEND_REQUEST",
            entityId: request.id
        });

        const friendship = await prisma.friendship.findUnique({
            where: {
                user1Id_user2Id: {
                    user1Id: low,
                    user2Id: high
                }
            }
        });

        return res.status(200).json({
            success: true,
            message: "Friend request accepted.",
            friendship
        });

    } catch (error) {
        console.error("Accept friend request error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while accepting the friend request."
        });
    }
}


export async function rejectFriendRequest(req, res) {
    try {
        const { requestId } = req.params;

        const request = await prisma.friendRequest.findUnique({
            where: {
                id: requestId
            }
        });

        if (!request) {
            return res.status(404).json({
                success: false,
                message: "Friend request was not found."
            });
        }

        if (request.receiverId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the receiver can reject this request."
            });
        }

        if (request.status !== "PENDING") {
            return res.status(409).json({
                success: false,
                message: "This friend request is no longer pending."
            });
        }

        await prisma.friendRequest.update({
            where: {
                id: request.id
            },
            data: {
                status: "REJECTED",
                respondedAt: new Date()
            }
        });

        return res.status(200).json({
            success: true,
            message: "Friend request rejected."
        });

    } catch (error) {
        console.error("Reject friend request error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while rejecting the friend request."
        });
    }
}


export async function cancelFriendRequest(req, res) {
    try {
        const { requestId } = req.params;

        const request = await prisma.friendRequest.findUnique({
            where: {
                id: requestId
            }
        });

        if (!request) {
            return res.status(404).json({
                success: false,
                message: "Friend request was not found."
            });
        }

        if (request.senderId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the sender can cancel this request."
            });
        }

        if (request.status !== "PENDING") {
            return res.status(409).json({
                success: false,
                message: "This friend request is no longer pending."
            });
        }

        await prisma.friendRequest.update({
            where: {
                id: request.id
            },
            data: {
                status: "CANCELLED",
                respondedAt: new Date()
            }
        });

        return res.status(200).json({
            success: true,
            message: "Friend request cancelled."
        });

    } catch (error) {
        console.error("Cancel friend request error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while cancelling the friend request."
        });
    }
}


// ==================================================
// FRIENDS LIST + SEARCH + REMOVE
// ==================================================

export async function getFriends(req, res) {
    try {
        const search = String(req.query.search || "").trim().toLowerCase();
        const { page, limit, skip } = parsePagination(req.query);

        const friendships = await prisma.friendship.findMany({
            where: {
                OR: [
                    { user1Id: req.user.id },
                    { user2Id: req.user.id }
                ]
            },
            orderBy: {
                createdAt: "desc"
            },
            take: 500,
            include: {
                user1: {
                    select: publicUserSelect
                },
                user2: {
                    select: publicUserSelect
                }
            }
        });

        let friends = friendships.map(row =>
            row.user1Id === req.user.id ? row.user2 : row.user1
        );

        if (search) {
            friends = friends.filter(user =>
                user.username.toLowerCase().includes(search) ||
                (user.displayName || "").toLowerCase().includes(search)
            );
        }

        const total = friends.length;
        const paged = friends.slice(skip, skip + limit).map(withPresence);

        return res.status(200).json({
            success: true,
            friends: paged,
            page,
            limit,
            total,
            hasMore: skip + paged.length < total
        });

    } catch (error) {
        console.error("Get friends error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading friends."
        });
    }
}


export async function removeFriend(req, res) {
    try {
        const { friendId } = req.params;

        const [low, high] = orderPair(req.user.id, friendId);

        const friendship = await prisma.friendship.findUnique({
            where: {
                user1Id_user2Id: {
                    user1Id: low,
                    user2Id: high
                }
            }
        });

        if (!friendship) {
            return res.status(404).json({
                success: false,
                message: "Friend was not found."
            });
        }

        await prisma.$transaction([
            prisma.friendship.delete({
                where: {
                    id: friendship.id
                }
            }),
            // Clean up my close-friend groups.
            prisma.closeFriendGroupMember.deleteMany({
                where: {
                    userId: friendId,
                    group: {
                        ownerId: req.user.id
                    }
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            message: "Friend removed successfully."
        });

    } catch (error) {
        console.error("Remove friend error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while removing the friend."
        });
    }
}


// ==================================================
// FOLLOW / UNFOLLOW / LISTS
// ==================================================

export async function followUser(req, res) {
    try {
        const {
            userId,
            username
        } = req.body;

        if (!userId && !username) {
            return res.status(400).json({
                success: false,
                message: "Username or user ID is required."
            });
        }

        const target = await resolveTargetUser({ userId, username });

        if (!target) {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (target.id === req.user.id) {
            return res.status(400).json({
                success: false,
                message: "You cannot follow yourself."
            });
        }

        if (target.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (await isBlockedEitherWay(req.user.id, target.id)) {
            return res.status(403).json({
                success: false,
                message: "You cannot follow this user."
            });
        }

        const existing = await prisma.follow.findUnique({
            where: {
                followerId_followingId: {
                    followerId: req.user.id,
                    followingId: target.id
                }
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "You are already following this user."
            });
        }

        const follow = await prisma.follow.create({
            data: {
                followerId: req.user.id,
                followingId: target.id
            }
        });

        await logActivity(req.user.id, "FOLLOWED_USER", "USER", target.id);

        return res.status(201).json({
            success: true,
            message: "User followed successfully.",
            follow
        });

    } catch (error) {
        console.error("Follow user error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while following the user."
        });
    }
}


export async function unfollowUser(req, res) {
    try {
        const { userId } = req.params;

        const follow = await prisma.follow.findUnique({
            where: {
                followerId_followingId: {
                    followerId: req.user.id,
                    followingId: userId
                }
            }
        });

        if (!follow) {
            return res.status(404).json({
                success: false,
                message: "You are not following this user."
            });
        }

        await prisma.follow.delete({
            where: {
                id: follow.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "User unfollowed successfully."
        });

    } catch (error) {
        console.error("Unfollow user error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while unfollowing the user."
        });
    }
}


export async function getFollowers(req, res) {
    try {
        const targetId = req.query.userId
            ? String(req.query.userId).trim()
            : req.user.id;

        if (
            targetId !== req.user.id &&
            await isBlockedEitherWay(req.user.id, targetId)
        ) {
            return res.status(403).json({
                success: false,
                message: "You cannot view this list."
            });
        }

        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.follow.findMany({
                where: {
                    followingId: targetId
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    follower: {
                        select: publicUserSelect
                    }
                }
            }),
            prisma.follow.count({
                where: {
                    followingId: targetId
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            followers: rows.map(r => withPresence(r.follower)),
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get followers error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading followers."
        });
    }
}


export async function getFollowing(req, res) {
    try {
        const targetId = req.query.userId
            ? String(req.query.userId).trim()
            : req.user.id;

        if (
            targetId !== req.user.id &&
            await isBlockedEitherWay(req.user.id, targetId)
        ) {
            return res.status(403).json({
                success: false,
                message: "You cannot view this list."
            });
        }

        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.follow.findMany({
                where: {
                    followerId: targetId
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    following: {
                        select: publicUserSelect
                    }
                }
            }),
            prisma.follow.count({
                where: {
                    followerId: targetId
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            following: rows.map(r => withPresence(r.following)),
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get following error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading following."
        });
    }
}


// ==================================================
// BLOCK / UNBLOCK / LIST
// ==================================================

export async function blockUser(req, res) {
    try {
        const {
            userId,
            username
        } = req.body;

        if (!userId && !username) {
            return res.status(400).json({
                success: false,
                message: "Username or user ID is required."
            });
        }

        const target = await resolveTargetUser({ userId, username });

        if (!target) {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (target.id === req.user.id) {
            return res.status(400).json({
                success: false,
                message: "You cannot block yourself."
            });
        }

        const existing = await prisma.block.findUnique({
            where: {
                blockerId_blockedId: {
                    blockerId: req.user.id,
                    blockedId: target.id
                }
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "User is already blocked."
            });
        }

        const [low, high] = orderPair(req.user.id, target.id);

        await prisma.$transaction([
            prisma.block.create({
                data: {
                    blockerId: req.user.id,
                    blockedId: target.id
                }
            }),
            // Blocking ends friendship.
            prisma.friendship.deleteMany({
                where: {
                    user1Id: low,
                    user2Id: high
                }
            }),
            // Blocking removes follows both ways.
            prisma.follow.deleteMany({
                where: {
                    OR: [
                        {
                            followerId: req.user.id,
                            followingId: target.id
                        },
                        {
                            followerId: target.id,
                            followingId: req.user.id
                        }
                    ]
                }
            }),
            // Cancel pending requests both ways.
            prisma.friendRequest.updateMany({
                where: {
                    status: "PENDING",
                    OR: [
                        {
                            senderId: req.user.id,
                            receiverId: target.id
                        },
                        {
                            senderId: target.id,
                            receiverId: req.user.id
                        }
                    ]
                },
                data: {
                    status: "CANCELLED",
                    respondedAt: new Date()
                }
            }),
            // Clean close-group memberships both ways.
            prisma.closeFriendGroupMember.deleteMany({
                where: {
                    OR: [
                        {
                            userId: target.id,
                            group: {
                                ownerId: req.user.id
                            }
                        },
                        {
                            userId: req.user.id,
                            group: {
                                ownerId: target.id
                            }
                        }
                    ]
                }
            })
        ]);

        return res.status(201).json({
            success: true,
            message: "User blocked successfully."
        });

    } catch (error) {
        console.error("Block user error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while blocking the user."
        });
    }
}


export async function unblockUser(req, res) {
    try {
        const { userId } = req.params;

        const block = await prisma.block.findUnique({
            where: {
                blockerId_blockedId: {
                    blockerId: req.user.id,
                    blockedId: userId
                }
            }
        });

        if (!block) {
            return res.status(404).json({
                success: false,
                message: "Blocked user was not found."
            });
        }

        await prisma.block.delete({
            where: {
                id: block.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "User unblocked successfully."
        });

    } catch (error) {
        console.error("Unblock user error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while unblocking the user."
        });
    }
}


export async function getBlockedUsers(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.block.findMany({
                where: {
                    blockerId: req.user.id
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    blocked: {
                        select: publicUserSelect
                    }
                }
            }),
            prisma.block.count({
                where: {
                    blockerId: req.user.id
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            blocked: rows.map(r => r.blocked),
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get blocked users error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading blocked users."
        });
    }
}


// ==================================================
// PRESENCE HEARTBEAT + LOOKUP
// ==================================================

export async function updatePresence(req, res) {
    try {
        const { status } = req.body;

        const allowed = ["ONLINE", "AWAY", "OFFLINE"];

        if (!status || !allowed.includes(status)) {
            return res.status(400).json({
                success: false,
                message: "Presence status must be ONLINE, AWAY or OFFLINE."
            });
        }

        const current = await prisma.user.findUnique({
            where: {
                id: req.user.id
            },
            select: {
                presenceStatus: true,
                lastSeenAt: true
            }
        });

        // Avoid excessive writes: same status within 30s skips DB update.
        if (
            current &&
            current.presenceStatus === status &&
            current.lastSeenAt &&
            Date.now() - new Date(current.lastSeenAt).getTime() < 30 * 1000
        ) {
            return res.status(200).json({
                success: true,
                presenceStatus: current.presenceStatus,
                lastSeenAt: current.lastSeenAt,
                effectiveStatus: effectivePresence(current)
            });
        }

        const updated = await prisma.user.update({
            where: {
                id: req.user.id
            },
            data: {
                presenceStatus: status,
                lastSeenAt: new Date()
            },
            select: publicUserSelect
        });

        return res.status(200).json({
            success: true,
            message: "Presence updated successfully.",
            user: withPresence(updated)
        });

    } catch (error) {
        console.error("Update presence error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating presence."
        });
    }
}


export async function getUserPresence(req, res) {
    try {
        const { userId } = req.params;

        const user = await prisma.user.findUnique({
            where: {
                id: userId
            },
            select: publicUserSelect
        });

        if (!user || user.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (
            userId !== req.user.id &&
            await isBlockedEitherWay(req.user.id, userId)
        ) {
            return res.status(403).json({
                success: false,
                message: "You cannot view this user's presence."
            });
        }

        return res.status(200).json({
            success: true,
            user: withPresence(user)
        });

    } catch (error) {
        console.error("Get presence error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading presence."
        });
    }
}


// ==================================================
// USER SEARCH (Add Friend)
// ==================================================

export async function searchUsers(req, res) {
    try {
        const q = String(req.query.q || "").trim();

        if (q.length < 2) {
            return res.status(400).json({
                success: false,
                message: "Search needs at least 2 characters."
            });
        }

        const { page, limit, skip } = parsePagination(req.query, 10, 20);

        const users = await prisma.user.findMany({
            where: {
                accountStatus: "ACTIVE",
                NOT: {
                    id: req.user.id
                },
                OR: [
                    {
                        username: {
                            contains: q.toLowerCase(),
                            mode: "insensitive"
                        }
                    },
                    {
                        displayName: {
                            contains: q,
                            mode: "insensitive"
                        }
                    }
                ]
            },
            orderBy: {
                username: "asc"
            },
            skip,
            take: limit,
            select: publicUserSelect
        });

        const ids = users.map(u => u.id);

        const [friendships, blocks, outgoing, incoming, follows] = await Promise.all([
            prisma.friendship.findMany({
                where: {
                    OR: ids.map(id => {
                        const [low, high] = orderPair(req.user.id, id);
                        return {
                            user1Id: low,
                            user2Id: high
                        };
                    })
                },
                select: {
                    user1Id: true,
                    user2Id: true
                }
            }),
            prisma.block.findMany({
                where: {
                    OR: [
                        {
                            blockerId: req.user.id,
                            blockedId: {
                                in: ids
                            }
                        },
                        {
                            blockerId: {
                                in: ids
                            },
                            blockedId: req.user.id
                        }
                    ]
                },
                select: {
                    blockerId: true,
                    blockedId: true
                }
            }),
            prisma.friendRequest.findMany({
                where: {
                    senderId: req.user.id,
                    receiverId: {
                        in: ids
                    },
                    status: "PENDING"
                },
                select: {
                    receiverId: true
                }
            }),
            prisma.friendRequest.findMany({
                where: {
                    senderId: {
                        in: ids
                    },
                    receiverId: req.user.id,
                    status: "PENDING"
                },
                select: {
                    senderId: true
                }
            }),
            prisma.follow.findMany({
                where: {
                    followerId: req.user.id,
                    followingId: {
                        in: ids
                    }
                },
                select: {
                    followingId: true
                }
            })
        ]);

        const friendIds = new Set(
            friendships.map(f =>
                f.user1Id === req.user.id ? f.user2Id : f.user1Id
            )
        );

        const blockedIds = new Set();
        for (const b of blocks) {
            blockedIds.add(
                b.blockerId === req.user.id ? b.blockedId : b.blockerId
            );
        }

        const outgoingIds = new Set(outgoing.map(r => r.receiverId));
        const incomingIds = new Set(incoming.map(r => r.senderId));
        const followingIds = new Set(follows.map(f => f.followingId));

        const results = users.map(user => ({
            ...withPresence(user),
            isFriend: friendIds.has(user.id),
            isBlocked: blockedIds.has(user.id),
            hasPendingOutgoing: outgoingIds.has(user.id),
            hasPendingIncoming: incomingIds.has(user.id),
            isFollowing: followingIds.has(user.id)
        }));

        return res.status(200).json({
            success: true,
            users: results,
            page,
            limit,
            hasMore: users.length === limit
        });

    } catch (error) {
        console.error("Search users error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while searching users."
        });
    }
}

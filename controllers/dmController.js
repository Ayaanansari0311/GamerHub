import prisma from "../lib/prisma.js";
import { recordEncounter } from "./socialController.js";
import {
    createNotification,
    extractMentions,
    truncateText
} from "../lib/notifications.js";


// ==================================================
// HELPERS
// ==================================================

const dmUserSelect = {
    id: true,
    username: true,
    displayName: true,
    avatarUrl: true,
    presenceStatus: true,
    lastSeenAt: true
};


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

    if (Date.now() - new Date(user.lastSeenAt).getTime() > 5 * 60 * 1000) {
        return "OFFLINE";
    }

    return "ONLINE";
}


async function isBlockedEitherWay(a, b) {
    const block = await prisma.block.findFirst({
        where: {
            OR: [
                { blockerId: a, blockedId: b },
                { blockerId: b, blockedId: a }
            ]
        },
        select: {
            id: true
        }
    });

    return Boolean(block);
}


async function getMyParticipation(conversationId, userId) {
    return prisma.dMParticipant.findUnique({
        where: {
            conversationId_userId: {
                conversationId,
                userId
            }
        }
    });
}


async function loadConversationForUser(conversationId, userId) {
    const conversation = await prisma.dMConversation.findUnique({
        where: {
            id: conversationId
        },
        include: {
            participants: {
                include: {
                    user: {
                        select: dmUserSelect
                    }
                },
                orderBy: {
                    joinedAt: "asc"
                }
            }
        }
    });

    if (!conversation) {
        return {
            conversation: null,
            myParticipation: null
        };
    }

    const myParticipation = conversation.participants.find(
        p => p.userId === userId
    ) || null;

    return {
        conversation,
        myParticipation
    };
}


async function findDirectConversation(a, b) {
    const mine = await prisma.dMParticipant.findMany({
        where: {
            userId: a,
            conversation: {
                isGroup: false
            }
        },
        select: {
            conversationId: true
        },
        take: 100
    });

    if (mine.length === 0) {
        return null;
    }

    const ids = mine.map(m => m.conversationId);

    const candidates = await prisma.dMConversation.findMany({
        where: {
            id: {
                in: ids
            },
            isGroup: false
        },
        include: {
            participants: {
                select: {
                    userId: true
                }
            }
        },
        take: 100
    });

    for (const conv of candidates) {
        if (
            conv.participants.length === 2 &&
            conv.participants.some(p => p.userId === b)
        ) {
            return conv.id;
        }
    }

    return null;
}


const dmMessageInclude = {
    sender: {
        select: dmUserSelect
    }
};


// ==================================================
// OPEN / CREATE 1-1 DM
// POST /api/social/dms
// ==================================================

export async function openDirectConversation(req, res) {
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

        let target = null;

        if (userId) {
            target = await prisma.user.findUnique({
                where: {
                    id: String(userId).trim()
                },
                select: {
                    ...dmUserSelect,
                    accountStatus: true
                }
            });
        }

        if (!target && username) {
            target = await prisma.user.findUnique({
                where: {
                    username: String(username).trim().toLowerCase()
                },
                select: {
                    ...dmUserSelect,
                    accountStatus: true
                }
            });
        }

        if (!target) {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (target.id === req.user.id) {
            return res.status(400).json({
                success: false,
                message: "You cannot message yourself."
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
                message: "You cannot message this user."
            });
        }

        const existingId = await findDirectConversation(req.user.id, target.id);

        if (existingId) {
            const { conversation } = await loadConversationForUser(
                existingId,
                req.user.id
            );

            return res.status(200).json({
                success: true,
                message: "Conversation opened.",
                conversation
            });
        }

        const conversation = await prisma.$transaction(async (tx) => {
            const created = await tx.dMConversation.create({
                data: {
                    isGroup: false,
                    ownerId: req.user.id
                }
            });

            await tx.dMParticipant.createMany({
                data: [
                    {
                        conversationId: created.id,
                        userId: req.user.id,
                        lastReadAt: new Date()
                    },
                    {
                        conversationId: created.id,
                        userId: target.id
                    }
                ]
            });

            return created;
        });

        await recordEncounter({
            observerId: req.user.id,
            metId: target.id,
            reason: "DM",
            conversationId: conversation.id
        });

        await recordEncounter({
            observerId: target.id,
            metId: req.user.id,
            reason: "DM",
            conversationId: conversation.id
        });

        const { conversation: full } = await loadConversationForUser(
            conversation.id,
            req.user.id
        );

        return res.status(201).json({
            success: true,
            message: "Conversation created successfully.",
            conversation: full
        });

    } catch (error) {
        console.error("Open DM error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while opening the conversation."
        });
    }
}


// ==================================================
// LIST MY CONVERSATIONS
// GET /api/social/dms
// ==================================================

export async function listConversations(req, res) {
    try {
        let limit = Number(req.query.limit || 20);

        if (!Number.isInteger(limit) || limit < 1) {
            limit = 20;
        }

        if (limit > 50) {
            limit = 50;
        }

        const participations = await prisma.dMParticipant.findMany({
            where: {
                userId: req.user.id
            },
            orderBy: {
                conversation: {
                    updatedAt: "desc"
                }
            },
            take: limit,
            include: {
                conversation: {
                    include: {
                        participants: {
                            include: {
                                user: {
                                    select: dmUserSelect
                                }
                            },
                            orderBy: {
                                joinedAt: "asc"
                            }
                        }
                    }
                }
            }
        });

        const result = await Promise.all(
            participations.map(async (p) => {
                const conv = p.conversation;

                const lastMessage = await prisma.dMMessage.findFirst({
                    where: {
                        conversationId: conv.id
                    },
                    orderBy: {
                        createdAt: "desc"
                    },
                    include: dmMessageInclude
                });

                let unreadCount = 0;

                if (p.lastReadAt) {
                    unreadCount = await prisma.dMMessage.count({
                        where: {
                            conversationId: conv.id,
                            createdAt: {
                                gt: p.lastReadAt
                            },
                            NOT: {
                                senderId: req.user.id
                            }
                        }
                    });
                } else {
                    unreadCount = await prisma.dMMessage.count({
                        where: {
                            conversationId: conv.id,
                            NOT: {
                                senderId: req.user.id
                            }
                        }
                    });
                }

                return {
                    ...conv,
                    participants: conv.participants.map(part => ({
                        ...part,
                        user: {
                            ...part.user,
                            effectiveStatus: effectivePresence(part.user)
                        }
                    })),
                    lastMessage,
                    unreadCount,
                    myLastReadAt: p.lastReadAt
                };
            })
        );

        return res.status(200).json({
            success: true,
            conversations: result
        });

    } catch (error) {
        console.error("List DMs error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading conversations."
        });
    }
}


// ==================================================
// GET ONE CONVERSATION
// GET /api/social/dms/:conversationId
// ==================================================

export async function getConversation(req, res) {
    try {
        const { conversationId } = req.params;

        const {
            conversation,
            myParticipation
        } = await loadConversationForUser(conversationId, req.user.id);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: "Conversation was not found."
            });
        }

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        // Block enforcement for 1-1: hide conversation when blocked.
        if (!conversation.isGroup) {
            const other = conversation.participants.find(
                p => p.userId !== req.user.id
            );

            if (
                other &&
                await isBlockedEitherWay(req.user.id, other.userId)
            ) {
                return res.status(403).json({
                    success: false,
                    message: "You cannot view this conversation."
                });
            }
        }

        return res.status(200).json({
            success: true,
            conversation: {
                ...conversation,
                participants: conversation.participants.map(p => ({
                    ...p,
                    user: {
                        ...p.user,
                        effectiveStatus: effectivePresence(p.user)
                    }
                }))
            }
        });

    } catch (error) {
        console.error("Get DM error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading the conversation."
        });
    }
}


// ==================================================
// CREATE GROUP DM
// POST /api/social/dms/group
// ==================================================

export async function createGroupConversation(req, res) {
    try {
        const {
            name,
            participantIds,
            usernames
        } = req.body;

        if (!name || String(name).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Group name is required."
            });
        }

        const cleanName = String(name).trim().substring(0, 100);

        let otherIds = [];

        if (Array.isArray(participantIds)) {
            otherIds = participantIds.map(id => String(id).trim()).filter(Boolean);
        }

        if (Array.isArray(usernames) && otherIds.length === 0) {
            const found = await prisma.user.findMany({
                where: {
                    username: {
                        in: usernames.map(u => String(u).trim().toLowerCase())
                    },
                    accountStatus: "ACTIVE"
                },
                select: {
                    id: true
                }
            });

            otherIds = found.map(u => u.id);
        }

        // Dedupe + remove self.
        otherIds = [...new Set(otherIds)].filter(id => id !== req.user.id);

        if (otherIds.length < 2) {
            return res.status(400).json({
                success: false,
                message: "A group DM needs at least 2 other participants."
            });
        }

        if (otherIds.length > 9) {
            return res.status(400).json({
                success: false,
                message: "A group DM cannot have more than 10 participants in total."
            });
        }

        const targets = await prisma.user.findMany({
            where: {
                id: {
                    in: otherIds
                }
            },
            select: {
                id: true,
                accountStatus: true
            }
        });

        if (targets.length !== otherIds.length) {
            return res.status(404).json({
                success: false,
                message: "One or more users were not found."
            });
        }

        if (targets.some(u => u.accountStatus !== "ACTIVE")) {
            return res.status(404).json({
                success: false,
                message: "One or more users were not found."
            });
        }

        for (const id of otherIds) {
            if (await isBlockedEitherWay(req.user.id, id)) {
                return res.status(403).json({
                    success: false,
                    message: "You cannot add a blocked user to a group."
                });
            }
        }

        const conversation = await prisma.$transaction(async (tx) => {
            const created = await tx.dMConversation.create({
                data: {
                    isGroup: true,
                    name: cleanName,
                    ownerId: req.user.id
                }
            });

            await tx.dMParticipant.createMany({
                data: [
                    {
                        conversationId: created.id,
                        userId: req.user.id,
                        lastReadAt: new Date()
                    },
                    ...otherIds.map(id => ({
                        conversationId: created.id,
                        userId: id
                    }))
                ]
            });

            return created;
        });

        for (const id of otherIds) {
            await recordEncounter({
                observerId: req.user.id,
                metId: id,
                reason: "GROUP_DM",
                conversationId: conversation.id
            });

            await recordEncounter({
                observerId: id,
                metId: req.user.id,
                reason: "GROUP_DM",
                conversationId: conversation.id
            });
        }

        const { conversation: full } = await loadConversationForUser(
            conversation.id,
            req.user.id
        );

        return res.status(201).json({
            success: true,
            message: "Group conversation created successfully.",
            conversation: full
        });

    } catch (error) {
        console.error("Create group DM error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while creating the group."
        });
    }
}


// ==================================================
// RENAME GROUP (owner only)
// PUT /api/social/dms/:conversationId
// ==================================================

export async function renameGroupConversation(req, res) {
    try {
        const { conversationId } = req.params;
        const { name } = req.body;

        const {
            conversation,
            myParticipation
        } = await loadConversationForUser(conversationId, req.user.id);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: "Conversation was not found."
            });
        }

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        if (!conversation.isGroup) {
            return res.status(400).json({
                success: false,
                message: "Only group conversations can be renamed."
            });
        }

        if (conversation.ownerId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the group owner can rename the group."
            });
        }

        if (!name || String(name).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Group name is required."
            });
        }

        const updated = await prisma.dMConversation.update({
            where: {
                id: conversationId
            },
            data: {
                name: String(name).trim().substring(0, 100)
            }
        });

        return res.status(200).json({
            success: true,
            message: "Group renamed successfully.",
            conversation: updated
        });

    } catch (error) {
        console.error("Rename group error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while renaming the group."
        });
    }
}


// ==================================================
// ADD PARTICIPANT (group, owner only)
// POST /api/social/dms/:conversationId/participants
// ==================================================

export async function addGroupParticipant(req, res) {
    try {
        const { conversationId } = req.params;
        const { userId, username } = req.body;

        const {
            conversation,
            myParticipation
        } = await loadConversationForUser(conversationId, req.user.id);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: "Conversation was not found."
            });
        }

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        if (!conversation.isGroup) {
            return res.status(400).json({
                success: false,
                message: "Only group conversations can add participants."
            });
        }

        if (conversation.ownerId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the group owner can add participants."
            });
        }

        let targetId = userId ? String(userId).trim() : null;

        if (!targetId && username) {
            const byName = await prisma.user.findUnique({
                where: {
                    username: String(username).trim().toLowerCase()
                },
                select: {
                    id: true,
                    accountStatus: true
                }
            });

            targetId = byName?.id || null;
        }

        if (!targetId) {
            return res.status(400).json({
                success: false,
                message: "Username or user ID is required."
            });
        }

        const target = await prisma.user.findUnique({
            where: {
                id: targetId
            },
            select: {
                id: true,
                accountStatus: true
            }
        });

        if (!target || target.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (await isBlockedEitherWay(req.user.id, target.id)) {
            return res.status(403).json({
                success: false,
                message: "You cannot add a blocked user."
            });
        }

        const existing = await getMyParticipation(conversationId, target.id);

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "User is already in this group."
            });
        }

        const count = await prisma.dMParticipant.count({
            where: {
                conversationId
            }
        });

        if (count >= 10) {
            return res.status(400).json({
                success: false,
                message: "This group is full (10 participants maximum)."
            });
        }

        const participant = await prisma.dMParticipant.create({
            data: {
                conversationId,
                userId: target.id
            },
            include: {
                user: {
                    select: dmUserSelect
                }
            }
        });

        return res.status(201).json({
            success: true,
            message: "Participant added successfully.",
            participant
        });

    } catch (error) {
        console.error("Add group participant error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while adding the participant."
        });
    }
}


// ==================================================
// REMOVE PARTICIPANT (group, owner only, not self)
// DELETE /api/social/dms/:conversationId/participants/:userId
// ==================================================

export async function removeGroupParticipant(req, res) {
    try {
        const { conversationId, userId } = req.params;

        const {
            conversation,
            myParticipation
        } = await loadConversationForUser(conversationId, req.user.id);

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: "Conversation was not found."
            });
        }

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        if (!conversation.isGroup) {
            return res.status(400).json({
                success: false,
                message: "Only group conversations can remove participants."
            });
        }

        if (conversation.ownerId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the group owner can remove participants."
            });
        }

        if (userId === req.user.id) {
            return res.status(400).json({
                success: false,
                message: "Use leave instead of removing yourself."
            });
        }

        const participant = await getMyParticipation(conversationId, userId);

        if (!participant) {
            return res.status(404).json({
                success: false,
                message: "Participant was not found."
            });
        }

        await prisma.dMParticipant.delete({
            where: {
                id: participant.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "Participant removed successfully."
        });

    } catch (error) {
        console.error("Remove group participant error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while removing the participant."
        });
    }
}


// ==================================================
// LEAVE CONVERSATION
// POST /api/social/dms/:conversationId/leave
// ==================================================

export async function leaveConversation(req, res) {
    try {
        const { conversationId } = req.params;

        const myParticipation = await getMyParticipation(
            conversationId,
            req.user.id
        );

        if (!myParticipation) {
            return res.status(404).json({
                success: false,
                message: "Conversation was not found."
            });
        }

        const conversation = await prisma.dMConversation.findUnique({
            where: {
                id: conversationId
            },
            select: {
                id: true,
                isGroup: true,
                ownerId: true
            }
        });

        await prisma.dMParticipant.delete({
            where: {
                id: myParticipation.id
            }
        });

        const remaining = await prisma.dMParticipant.findMany({
            where: {
                conversationId
            },
            orderBy: {
                joinedAt: "asc"
            },
            select: {
                userId: true
            }
        });

        if (remaining.length === 0) {
            await prisma.dMConversation.delete({
                where: {
                    id: conversationId
                }
            });

            return res.status(200).json({
                success: true,
                message: "You left the conversation. Empty conversation deleted."
            });
        }

        // Transfer group ownership when owner leaves.
        if (conversation.ownerId === req.user.id) {
            await prisma.dMConversation.update({
                where: {
                    id: conversationId
                },
                data: {
                    ownerId: remaining[0].userId
                }
            });
        }

        return res.status(200).json({
            success: true,
            message: "You left the conversation successfully."
        });

    } catch (error) {
        console.error("Leave conversation error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while leaving the conversation."
        });
    }
}


// ==================================================
// GET DM MESSAGES (marks read)
// GET /api/social/dms/:conversationId/messages
// ==================================================

export async function getDMMessages(req, res) {
    try {
        const { conversationId } = req.params;

        let limit = Number(req.query.limit || 50);

        if (!Number.isInteger(limit) || limit < 1) {
            limit = 50;
        }

        if (limit > 100) {
            limit = 100;
        }

        const beforeId = req.query.beforeId
            ? String(req.query.beforeId).trim()
            : null;

        const afterId = req.query.afterId
            ? String(req.query.afterId).trim()
            : null;


        const myParticipation = await getMyParticipation(
            conversationId,
            req.user.id
        );

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        const conversation = await prisma.dMConversation.findUnique({
            where: {
                id: conversationId
            },
            select: {
                id: true,
                isGroup: true
            }
        });

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: "Conversation was not found."
            });
        }

        // Block enforcement for 1-1 history.
        if (!conversation.isGroup) {
            const others = await prisma.dMParticipant.findMany({
                where: {
                    conversationId,
                    NOT: {
                        userId: req.user.id
                    }
                },
                select: {
                    userId: true
                },
                take: 5
            });

            for (const o of others) {
                if (await isBlockedEitherWay(req.user.id, o.userId)) {
                    return res.status(403).json({
                        success: false,
                        message: "You cannot view this conversation."
                    });
                }
            }
        }


        let where = {
            conversationId
        };

        if (beforeId) {
            const before = await prisma.dMMessage.findUnique({
                where: {
                    id: beforeId
                },
                select: {
                    id: true,
                    conversationId: true,
                    createdAt: true
                }
            });

            if (!before || before.conversationId !== conversationId) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid message cursor."
                });
            }

            where = {
                ...where,
                OR: [
                    {
                        createdAt: {
                            lt: before.createdAt
                        }
                    },
                    {
                        createdAt: before.createdAt,
                        id: {
                            lt: before.id
                        }
                    }
                ]
            };
        }

        if (afterId) {
            const after = await prisma.dMMessage.findUnique({
                where: {
                    id: afterId
                },
                select: {
                    id: true,
                    conversationId: true,
                    createdAt: true
                }
            });

            if (!after || after.conversationId !== conversationId) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid message cursor."
                });
            }

            where = {
                conversationId,
                OR: [
                    {
                        createdAt: {
                            gt: after.createdAt
                        }
                    },
                    {
                        createdAt: after.createdAt,
                        id: {
                            gt: after.id
                        }
                    }
                ]
            };
        }

        const useAscending = Boolean(afterId);

        const messages = await prisma.dMMessage.findMany({
            where,
            orderBy: useAscending
                ? [
                    { createdAt: "asc" },
                    { id: "asc" }
                ]
                : [
                    { createdAt: "desc" },
                    { id: "desc" }
                ],
            take: limit,
            include: dmMessageInclude
        });

        const ordered = useAscending ? messages : [...messages].reverse();

        // Mark read when loading history (not lightweight polls).
        if (!afterId && ordered.length > 0) {
            try {
                await prisma.dMParticipant.update({
                    where: {
                        id: myParticipation.id
                    },
                    data: {
                        lastReadAt: new Date()
                    }
                });
            } catch (readError) {
                console.error("DM mark-read failed:", readError.message);
            }
        }

        // Also mark read on polls when new messages arrived.
        if (afterId && ordered.length > 0) {
            try {
                await prisma.dMParticipant.update({
                    where: {
                        id: myParticipation.id
                    },
                    data: {
                        lastReadAt: new Date()
                    }
                });
            } catch (readError) {
                console.error("DM poll mark-read failed:", readError.message);
            }
        }

        let hasMore = false;

        if (!afterId && ordered.length === limit) {
            const oldest = ordered[0];

            const olderCount = await prisma.dMMessage.count({
                where: {
                    conversationId,
                    OR: [
                        {
                            createdAt: {
                                lt: oldest.createdAt
                            }
                        },
                        {
                            createdAt: oldest.createdAt,
                            id: {
                                lt: oldest.id
                            }
                        }
                    ]
                }
            });

            hasMore = olderCount > 0;
        }

        return res.status(200).json({
            success: true,
            messages: ordered,
            hasMore
        });

    } catch (error) {
        console.error("Get DM messages error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading messages."
        });
    }
}


// ==================================================
// SEND DM MESSAGE
// POST /api/social/dms/:conversationId/messages
// ==================================================

export async function sendDMMessage(req, res) {
    try {
        const { conversationId } = req.params;
        const { content } = req.body;

        if (
            content === undefined ||
            String(content).trim().length === 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Message content is required."
            });
        }

        const cleanContent = String(content).trim();

        if (cleanContent.length > 2000) {
            return res.status(400).json({
                success: false,
                message: "Message cannot be longer than 2000 characters."
            });
        }

        const myParticipation = await getMyParticipation(
            conversationId,
            req.user.id
        );

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        const conversation = await prisma.dMConversation.findUnique({
            where: {
                id: conversationId
            },
            select: {
                id: true,
                isGroup: true
            }
        });

        if (!conversation) {
            return res.status(404).json({
                success: false,
                message: "Conversation was not found."
            });
        }

        // Block enforcement for 1-1 sends.
        if (!conversation.isGroup) {
            const others = await prisma.dMParticipant.findMany({
                where: {
                    conversationId,
                    NOT: {
                        userId: req.user.id
                    }
                },
                select: {
                    userId: true
                },
                take: 5
            });

            for (const o of others) {
                if (await isBlockedEitherWay(req.user.id, o.userId)) {
                    return res.status(403).json({
                        success: false,
                        message: "You cannot message this user."
                    });
                }
            }
        }

        const message = await prisma.$transaction(async (tx) => {
            const created = await tx.dMMessage.create({
                data: {
                    content: cleanContent,
                    conversationId,
                    senderId: req.user.id
                },
                include: dmMessageInclude
            });

            await tx.dMConversation.update({
                where: {
                    id: conversationId
                },
                data: {
                    updatedAt: new Date()
                }
            });

            await tx.dMParticipant.update({
                where: {
                    id: myParticipation.id
                },
                data: {
                    lastReadAt: new Date()
                }
            });

            return created;
        });

        // Notify other participants (polling clients pick these up).
        try {
            const others = await prisma.dMParticipant.findMany({
                where: {
                    conversationId,
                    NOT: {
                        userId: req.user.id
                    }
                },
                select: {
                    userId: true
                },
                take: 10
            });

            const senderLabel = req.user.displayName || req.user.username;

            for (const other of others) {
                await createNotification({
                    recipientId: other.userId,
                    actorId: req.user.id,
                    type: conversation.isGroup ? "NEW_GROUP_DM" : "NEW_DM",
                    title: conversation.isGroup
                        ? `${senderLabel} sent a message in a group`
                        : `${senderLabel} sent you a message`,
                    body: truncateText(cleanContent, 140),
                    entityType: "DM_CONVERSATION",
                    entityId: conversationId
                });
            }

            // @mentions inside DMs.
            const mentioned = extractMentions(cleanContent).slice(0, 5);

            if (mentioned.length > 0) {
                const mentionedUsers = await prisma.user.findMany({
                    where: {
                        username: {
                            in: mentioned
                        },
                        accountStatus: "ACTIVE"
                    },
                    select: {
                        id: true
                    },
                    take: 5
                });

                for (const u of mentionedUsers) {
                    if (u.id === req.user.id) {
                        continue;
                    }

                    await createNotification({
                        recipientId: u.id,
                        actorId: req.user.id,
                        type: "USER_MENTION",
                        title: `${senderLabel} mentioned you in a DM`,
                        body: truncateText(cleanContent, 140),
                        entityType: "DM_CONVERSATION",
                        entityId: conversationId
                    });
                }
            }
        } catch (notifyError) {
            console.error("DM notify failed:", notifyError.message);
        }

        return res.status(201).json({
            success: true,
            message: "Message sent successfully.",
            messageData: message
        });

    } catch (error) {
        console.error("Send DM error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while sending the message."
        });
    }
}


// ==================================================
// EDIT OWN DM MESSAGE
// PUT /api/social/dms/messages/:messageId
// ==================================================

export async function editDMMessage(req, res) {
    try {
        const { messageId } = req.params;
        const { content } = req.body;

        if (
            content === undefined ||
            String(content).trim().length === 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Message content is required."
            });
        }

        const cleanContent = String(content).trim();

        if (cleanContent.length > 2000) {
            return res.status(400).json({
                success: false,
                message: "Message cannot be longer than 2000 characters."
            });
        }

        const existing = await prisma.dMMessage.findUnique({
            where: {
                id: messageId
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }

        if (existing.senderId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "You can only edit your own messages."
            });
        }

        const myParticipation = await getMyParticipation(
            existing.conversationId,
            req.user.id
        );

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        const updated = await prisma.dMMessage.update({
            where: {
                id: messageId
            },
            data: {
                content: cleanContent,
                editedAt: new Date()
            },
            include: dmMessageInclude
        });

        return res.status(200).json({
            success: true,
            message: "Message updated successfully.",
            messageData: updated
        });

    } catch (error) {
        console.error("Edit DM error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while editing the message."
        });
    }
}


// ==================================================
// DELETE DM MESSAGE (own, or group owner any)
// DELETE /api/social/dms/messages/:messageId
// ==================================================

export async function deleteDMMessage(req, res) {
    try {
        const { messageId } = req.params;

        const existing = await prisma.dMMessage.findUnique({
            where: {
                id: messageId
            },
            select: {
                id: true,
                senderId: true,
                conversationId: true
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }

        const myParticipation = await getMyParticipation(
            existing.conversationId,
            req.user.id
        );

        if (!myParticipation) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant of this conversation."
            });
        }

        if (existing.senderId !== req.user.id) {
            const conversation = await prisma.dMConversation.findUnique({
                where: {
                    id: existing.conversationId
                },
                select: {
                    isGroup: true,
                    ownerId: true
                }
            });

            const isGroupOwner =
                conversation?.isGroup === true &&
                conversation.ownerId === req.user.id;

            if (!isGroupOwner) {
                return res.status(403).json({
                    success: false,
                    message: "You do not have permission to delete this message."
                });
            }
        }

        await prisma.dMMessage.delete({
            where: {
                id: messageId
            }
        });

        return res.status(200).json({
            success: true,
            message: "Message deleted successfully."
        });

    } catch (error) {
        console.error("Delete DM error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deleting the message."
        });
    }
}

import prisma from "../lib/prisma.js";
import {
    createNotification,
    resolveMentionedIds,
    notifyChannelMessage,
    truncateText
} from "../lib/notifications.js";


// ==================================================
// HELPERS (mirrors existing channel visibility logic)
// ==================================================

async function getMembershipWithRoles(serverId, userId) {
    return prisma.serverMember.findUnique({
        where: {
            serverId_userId: {
                serverId,
                userId
            }
        },
        include: {
            roleAssignments: {
                include: {
                    role: {
                        select: {
                            id: true,
                            permissions: true
                        }
                    }
                }
            }
        }
    });
}


function collectPermissions(membership) {
    const permissions = new Set();

    for (
        const assignment
        of membership?.roleAssignments || []
    ) {
        for (
            const permission
            of assignment.role?.permissions || []
        ) {
            permissions.add(permission);
        }
    }

    return permissions;
}


function memberHasAdministrator(membership) {
    return collectPermissions(membership).has("ADMINISTRATOR");
}


function memberCanViewChannel({
    channel,
    membership,
    serverOwnerId,
    userId
}) {
    if (serverOwnerId === userId) {
        return true;
    }

    if (memberHasAdministrator(membership)) {
        return true;
    }

    const memberRoleIds = new Set(
        (membership.roleAssignments || []).map(
            assignment => assignment.role.id
        )
    );

    const applicableOverrides = (channel.rolePermissions || []).filter(
        permission => memberRoleIds.has(permission.roleId)
    );

    if (applicableOverrides.length === 0) {
        return true;
    }

    if (
        applicableOverrides.some(
            permission => permission.canView === true
        )
    ) {
        return true;
    }

    if (
        applicableOverrides.some(
            permission => permission.canView === false
        )
    ) {
        return false;
    }

    return true;
}


function memberCanSendInChannel({
    channel,
    membership,
    serverOwnerId,
    userId
}) {
    // Owner + admin bypass restricted / announcement rules.
    if (serverOwnerId === userId) {
        return true;
    }

    const permissions = collectPermissions(membership);

    if (permissions.has("ADMINISTRATOR")) {
        return true;
    }

    const isLocked =
        channel.isRestricted === true ||
        channel.type === "ANNOUNCEMENT";

    if (!isLocked) {
        return true;
    }

    // Restricted + announcement channels require moderation power.
    return (
        permissions.has("MANAGE_CHANNELS") ||
        permissions.has("MANAGE_SERVER") ||
        permissions.has("MANAGE_MESSAGES") ||
        permissions.has("PIN_MESSAGES")
    );
}


function memberCanModerateMessages({
    membership,
    serverOwnerId,
    userId
}) {
    if (serverOwnerId === userId) {
        return true;
    }

    const permissions = collectPermissions(membership);

    return (
        permissions.has("ADMINISTRATOR") ||
        permissions.has("MANAGE_MESSAGES") ||
        permissions.has("MANAGE_CHANNELS") ||
        permissions.has("MANAGE_SERVER")
    );
}


function memberCanPinMessages({
    membership,
    serverOwnerId,
    userId
}) {
    if (serverOwnerId === userId) {
        return true;
    }

    const permissions = collectPermissions(membership);

    return (
        permissions.has("ADMINISTRATOR") ||
        permissions.has("PIN_MESSAGES") ||
        permissions.has("MANAGE_MESSAGES") ||
        permissions.has("MANAGE_CHANNELS") ||
        permissions.has("MANAGE_SERVER")
    );
}


async function loadChannelWithAccess(channelId, userId) {
    const channel = await prisma.channel.findUnique({
        where: {
            id: channelId
        },
        include: {
            server: {
                select: {
                    id: true,
                    ownerId: true
                }
            },
            rolePermissions: {
                select: {
                    roleId: true,
                    canView: true
                }
            }
        }
    });

    if (!channel) {
        return {
            channel: null,
            membership: null
        };
    }

    const membership = await getMembershipWithRoles(
        channel.serverId,
        userId
    );

    return {
        channel,
        membership
    };
}


const messageInclude = {
    author: {
        select: {
            id: true,
            username: true,
            displayName: true,
            avatarUrl: true
        }
    },
    replyTo: {
        include: {
            author: {
                select: {
                    id: true,
                    username: true,
                    displayName: true,
                    avatarUrl: true
                }
            }
        }
    },
    pin: {
        include: {
            pinnedBy: {
                select: {
                    id: true,
                    username: true,
                    displayName: true
                }
            }
        }
    },
    reactions: {
        select: {
            id: true,
            emoji: true,
            userId: true
        },
        take: 50
    },
    _count: {
        select: {
            reactions: true,
            replies: true
        }
    }
};


// ==================================================
// SEND MESSAGE
// POST /api/messages/channel/:channelId
// ==================================================

export async function sendMessage(req, res) {
    try {
        const { channelId } = req.params;

        const {
            content,
            replyToId
        } = req.body;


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


        const {
            channel,
            membership
        } = await loadChannelWithAccess(channelId, req.user.id);


        if (!channel) {
            return res.status(404).json({
                success: false,
                message: "Channel was not found."
            });
        }

        if (!membership) {
            return res.status(403).json({
                success: false,
                message: "You are not a member of this server."
            });
        }

        const canView = memberCanViewChannel({
            channel,
            membership,
            serverOwnerId: channel.server.ownerId,
            userId: req.user.id
        });

        if (!canView) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }

        const canSend = memberCanSendInChannel({
            channel,
            membership,
            serverOwnerId: channel.server.ownerId,
            userId: req.user.id
        });

        if (!canSend) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can send messages in this channel."
            });
        }


        // ------------------------------------------
        // REPLY VALIDATION
        // ------------------------------------------

        let cleanReplyToId = null;

        if (
            replyToId !== undefined &&
            replyToId !== null &&
            String(replyToId).trim() !== ""
        ) {
            cleanReplyToId = String(replyToId).trim();

            const replyTarget = await prisma.message.findUnique({
                where: {
                    id: cleanReplyToId
                },
                select: {
                    id: true,
                    channelId: true
                }
            });

            if (!replyTarget) {
                return res.status(404).json({
                    success: false,
                    message: "The message you are replying to was not found."
                });
            }

            if (replyTarget.channelId !== channel.id) {
                return res.status(400).json({
                    success: false,
                    message: "Replies must belong to the same channel."
                });
            }
        }


        // ------------------------------------------
        // SLOWMODE ENFORCEMENT (backend, never trust frontend)
        // ------------------------------------------

        const isOwner = channel.server.ownerId === req.user.id;
        const isAdmin = memberHasAdministrator(membership);

        if (
            channel.slowmodeSeconds > 0 &&
            !isOwner &&
            !isAdmin
        ) {
            const lastMessage = await prisma.message.findFirst({
                where: {
                    channelId: channel.id,
                    authorId: req.user.id
                },
                orderBy: {
                    createdAt: "desc"
                },
                select: {
                    createdAt: true
                }
            });

            if (lastMessage) {
                const elapsedSeconds =
                    (Date.now() - new Date(lastMessage.createdAt).getTime()) / 1000;

                if (elapsedSeconds < channel.slowmodeSeconds) {
                    const retryAfterSeconds = Math.ceil(
                        channel.slowmodeSeconds - elapsedSeconds
                    );

                    return res.status(429).json({
                        success: false,
                        message: `Slowmode is on. Wait ${retryAfterSeconds} more second(s).`,
                        retryAfterSeconds
                    });
                }
            }
        }


        const message = await prisma.message.create({
            data: {
                content: cleanContent,
                authorId: req.user.id,
                channelId: channel.id,
                replyToId: cleanReplyToId
            },
            include: messageInclude
        });


        // ------------------------------------------
        // NOTIFICATIONS (Module 6, prefs-aware)
        // ------------------------------------------

        try {
            const senderLabel = req.user.displayName || req.user.username;
            const alreadyNotified = new Set();

            // Reply -> notify original author.
            if (cleanReplyToId && message.replyTo && message.replyTo.authorId !== req.user.id) {
                const replyTarget = await prisma.serverMember.findUnique({
                    where: {
                        serverId_userId: {
                            serverId: channel.serverId,
                            userId: message.replyTo.authorId
                        }
                    },
                    select: {
                        id: true
                    }
                });

                if (replyTarget) {
                    await createNotification({
                        recipientId: message.replyTo.authorId,
                        actorId: req.user.id,
                        type: "MESSAGE_REPLY",
                        title: `${senderLabel} replied to you in #${channel.name}`,
                        body: truncateText(cleanContent, 140),
                        entityType: "CHANNEL",
                        entityId: channel.id
                    });

                    alreadyNotified.add(message.replyTo.authorId);
                }
            }

            // @mentions (only members who can view).
            const mentionedUsers = await resolveMentionedIds(cleanContent, req.user.id);

            if (mentionedUsers.length > 0) {
                const mentionedMemberships = await prisma.serverMember.findMany({
                    where: {
                        serverId: channel.serverId,
                        userId: {
                            in: mentionedUsers.map(u => u.id)
                        }
                    },
                    select: {
                        userId: true,
                        roleAssignments: {
                            select: {
                                role: {
                                    select: {
                                        id: true,
                                        permissions: true
                                    }
                                }
                            }
                        }
                    },
                    take: 10
                });

                for (const mm of mentionedMemberships) {
                    if (alreadyNotified.has(mm.userId)) {
                        continue;
                    }

                    await createNotification({
                        recipientId: mm.userId,
                        actorId: req.user.id,
                        type: "USER_MENTION",
                        title: `${senderLabel} mentioned you in #${channel.name}`,
                        body: truncateText(cleanContent, 140),
                        entityType: "CHANNEL",
                        entityId: channel.id
                    });

                    alreadyNotified.add(mm.userId);
                }
            }

            // Broadcast to ALL_MESSAGES members (batched, capped).
            const serverMembers = await prisma.serverMember.findMany({
                where: {
                    serverId: channel.serverId
                },
                select: {
                    id: true,
                    userId: true,
                    user: {
                        select: {
                            accountStatus: true
                        }
                    }
                },
                take: 100
            });

            const preferences = new Map();

            if (serverMembers.length > 0) {
                const prefs = await prisma.channelNotificationPreference.findMany({
                    where: {
                        channelId: channel.id,
                        memberId: {
                            in: serverMembers.map(m => m.id)
                        }
                    },
                    select: {
                        memberId: true,
                        level: true
                    }
                });

                for (const p of prefs) {
                    preferences.set(p.memberId, p.level);
                }
            }

            await notifyChannelMessage({
                channel,
                serverMembers,
                preferences,
                sender: req.user,
                message,
                alreadyNotified
            });
        } catch (notifyError) {
            console.error("Channel message notify failed:", notifyError.message);
        }


        return res.status(201).json({
            success: true,
            message: "Message sent successfully.",
            messageData: message
        });

    } catch (error) {
        console.error("Send message error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while sending the message."
        });
    }
}


// ==================================================
// GET CHANNEL MESSAGES
// GET /api/messages/channel/:channelId?limit=&beforeId=&afterId=
// ==================================================

export async function getChannelMessages(req, res) {
    try {
        const { channelId } = req.params;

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


        const {
            channel,
            membership
        } = await loadChannelWithAccess(channelId, req.user.id);


        if (!channel) {
            return res.status(404).json({
                success: false,
                message: "Channel was not found."
            });
        }

        if (!membership) {
            return res.status(403).json({
                success: false,
                message: "You are not a member of this server."
            });
        }

        const canView = memberCanViewChannel({
            channel,
            membership,
            serverOwnerId: channel.server.ownerId,
            userId: req.user.id
        });

        if (!canView) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }


        // ------------------------------------------
        // CURSOR FILTERS (stable: createdAt + id)
        // ------------------------------------------

        let where = {
            channelId: channel.id
        };

        if (beforeId) {
            const beforeMessage = await prisma.message.findUnique({
                where: {
                    id: beforeId
                },
                select: {
                    id: true,
                    channelId: true,
                    createdAt: true
                }
            });

            if (!beforeMessage || beforeMessage.channelId !== channel.id) {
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
                            lt: beforeMessage.createdAt
                        }
                    },
                    {
                        createdAt: beforeMessage.createdAt,
                        id: {
                            lt: beforeMessage.id
                        }
                    }
                ]
            };
        }

        if (afterId) {
            const afterMessage = await prisma.message.findUnique({
                where: {
                    id: afterId
                },
                select: {
                    id: true,
                    channelId: true,
                    createdAt: true
                }
            });

            if (!afterMessage || afterMessage.channelId !== channel.id) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid message cursor."
                });
            }

            where = {
                channelId: channel.id,
                OR: [
                    {
                        createdAt: {
                            gt: afterMessage.createdAt
                        }
                    },
                    {
                        createdAt: afterMessage.createdAt,
                        id: {
                            gt: afterMessage.id
                        }
                    }
                ]
            };
        }


        // New messages poll in ascending order.
        // History loads newest-first then reverses for display.
        const useAscending = Boolean(afterId);

        const messages = await prisma.message.findMany({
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
            include: messageInclude
        });

        const ordered = useAscending ? messages : [...messages].reverse();

        // hasMore only applies to history (before) loads.
        let hasMore = false;

        if (!afterId && ordered.length === limit) {
            const oldest = ordered[0];

            const olderCount = await prisma.message.count({
                where: {
                    channelId: channel.id,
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
        console.error("Get channel messages error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading messages."
        });
    }
}


// ==================================================
// EDIT OWN MESSAGE
// PUT /api/messages/:messageId
// ==================================================

export async function editMessage(req, res) {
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


        const existing = await prisma.message.findUnique({
            where: {
                id: messageId
            },
            include: {
                channel: {
                    select: {
                        id: true,
                        serverId: true
                    }
                }
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }

        // Only the author can edit. Moderators delete, they do not rewrite.
        if (existing.authorId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "You can only edit your own messages."
            });
        }

        const {
            channel,
            membership
        } = await loadChannelWithAccess(existing.channelId, req.user.id);

        if (!channel || !membership) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }


        const updated = await prisma.message.update({
            where: {
                id: messageId
            },
            data: {
                content: cleanContent,
                editedAt: new Date()
            },
            include: messageInclude
        });


        return res.status(200).json({
            success: true,
            message: "Message updated successfully.",
            messageData: updated
        });

    } catch (error) {
        console.error("Edit message error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while editing the message."
        });
    }
}


// ==================================================
// DELETE MESSAGE
// DELETE /api/messages/:messageId
// ==================================================

export async function deleteMessage(req, res) {
    try {
        const { messageId } = req.params;


        const existing = await prisma.message.findUnique({
            where: {
                id: messageId
            },
            select: {
                id: true,
                authorId: true,
                channelId: true
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }


        const {
            channel,
            membership
        } = await loadChannelWithAccess(existing.channelId, req.user.id);

        if (!channel) {
            return res.status(404).json({
                success: false,
                message: "Channel was not found."
            });
        }

        if (!membership) {
            return res.status(403).json({
                success: false,
                message: "You are not a member of this server."
            });
        }

        const isAuthor = existing.authorId === req.user.id;

        if (!isAuthor) {
            const canModerate = memberCanModerateMessages({
                membership,
                serverOwnerId: channel.server.ownerId,
                userId: req.user.id
            });

            if (!canModerate) {
                return res.status(403).json({
                    success: false,
                    message: "You do not have permission to delete this message."
                });
            }
        }


        await prisma.message.delete({
            where: {
                id: messageId
            }
        });


        if (!isAuthor) {
            await createNotification({
                recipientId: existing.authorId,
                actorId: req.user.id,
                type: "MODERATION_ACTION",
                title: "A moderator deleted your message",
                body: `Your message in #${channel.name} was removed by a moderator.`,
                entityType: "CHANNEL",
                entityId: channel.id
            });
        }


        return res.status(200).json({
            success: true,
            message: "Message deleted successfully."
        });

    } catch (error) {
        console.error("Delete message error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deleting the message."
        });
    }
}


// ==================================================
// GET PINNED MESSAGES
// GET /api/messages/channel/:channelId/pins
// ==================================================

export async function getPinnedMessages(req, res) {
    try {
        const { channelId } = req.params;


        const {
            channel,
            membership
        } = await loadChannelWithAccess(channelId, req.user.id);

        if (!channel) {
            return res.status(404).json({
                success: false,
                message: "Channel was not found."
            });
        }

        if (!membership) {
            return res.status(403).json({
                success: false,
                message: "You are not a member of this server."
            });
        }

        const canView = memberCanViewChannel({
            channel,
            membership,
            serverOwnerId: channel.server.ownerId,
            userId: req.user.id
        });

        if (!canView) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }


        const pins = await prisma.messagePin.findMany({
            where: {
                message: {
                    channelId: channel.id
                }
            },
            orderBy: {
                createdAt: "desc"
            },
            include: {
                message: {
                    include: messageInclude
                },
                pinnedBy: {
                    select: {
                        id: true,
                        username: true,
                        displayName: true
                    }
                }
            }
        });


        return res.status(200).json({
            success: true,
            pins
        });

    } catch (error) {
        console.error("Get pinned messages error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading pinned messages."
        });
    }
}


// ==================================================
// PIN MESSAGE
// POST /api/messages/:messageId/pin
// ==================================================

export async function pinMessage(req, res) {
    try {
        const { messageId } = req.params;


        const existing = await prisma.message.findUnique({
            where: {
                id: messageId
            },
            select: {
                id: true,
                channelId: true
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }


        const {
            channel,
            membership
        } = await loadChannelWithAccess(existing.channelId, req.user.id);

        if (!channel || !membership) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }

        const canPin = memberCanPinMessages({
            membership,
            serverOwnerId: channel.server.ownerId,
            userId: req.user.id
        });

        if (!canPin) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to pin messages."
            });
        }


        const alreadyPinned = await prisma.messagePin.findUnique({
            where: {
                messageId
            }
        });

        if (alreadyPinned) {
            return res.status(409).json({
                success: false,
                message: "This message is already pinned."
            });
        }


        const pin = await prisma.messagePin.create({
            data: {
                messageId,
                pinnedById: req.user.id
            },
            include: {
                message: {
                    include: messageInclude
                }
            }
        });


        return res.status(201).json({
            success: true,
            message: "Message pinned successfully.",
            pin
        });

    } catch (error) {
        console.error("Pin message error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while pinning the message."
        });
    }
}


// ==================================================
// UNPIN MESSAGE
// DELETE /api/messages/:messageId/pin
// ==================================================

export async function unpinMessage(req, res) {
    try {
        const { messageId } = req.params;


        const existing = await prisma.message.findUnique({
            where: {
                id: messageId
            },
            select: {
                id: true,
                channelId: true
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }


        const {
            channel,
            membership
        } = await loadChannelWithAccess(existing.channelId, req.user.id);

        if (!channel || !membership) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }

        const canPin = memberCanPinMessages({
            membership,
            serverOwnerId: channel.server.ownerId,
            userId: req.user.id
        });

        if (!canPin) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission to unpin messages."
            });
        }


        const pin = await prisma.messagePin.findUnique({
            where: {
                messageId
            }
        });

        if (!pin) {
            return res.status(404).json({
                success: false,
                message: "This message is not pinned."
            });
        }


        await prisma.messagePin.delete({
            where: {
                id: pin.id
            }
        });


        return res.status(200).json({
            success: true,
            message: "Message unpinned successfully."
        });

    } catch (error) {
        console.error("Unpin message error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while unpinning the message."
        });
    }
}


// ==================================================
// TOGGLE REACTION
// POST /api/messages/:messageId/reactions
// DELETE /api/messages/:messageId/reactions
// ==================================================

export async function addMessageReaction(req, res) {
    try {
        const { messageId } = req.params;

        const { emoji } = req.body;


        if (
            emoji === undefined ||
            String(emoji).trim().length === 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Reaction emoji is required."
            });
        }

        const cleanEmoji = String(emoji).trim();

        if (cleanEmoji.length > 50) {
            return res.status(400).json({
                success: false,
                message: "Reaction emoji is too long."
            });
        }


        const existing = await prisma.message.findUnique({
            where: {
                id: messageId
            },
            select: {
                id: true,
                channelId: true
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }


        const {
            channel,
            membership
        } = await loadChannelWithAccess(existing.channelId, req.user.id);

        if (!channel || !membership) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }

        const canView = memberCanViewChannel({
            channel,
            membership,
            serverOwnerId: channel.server.ownerId,
            userId: req.user.id
        });

        if (!canView) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }


        const duplicate = await prisma.messageReaction.findUnique({
            where: {
                messageId_userId_emoji: {
                    messageId,
                    userId: req.user.id,
                    emoji: cleanEmoji
                }
            }
        });

        if (duplicate) {
            return res.status(409).json({
                success: false,
                message: "You already reacted with this emoji."
            });
        }


        const reaction = await prisma.messageReaction.create({
            data: {
                emoji: cleanEmoji,
                messageId,
                userId: req.user.id
            }
        });


        return res.status(201).json({
            success: true,
            message: "Reaction added successfully.",
            reaction
        });

    } catch (error) {
        console.error("Add reaction error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while adding the reaction."
        });
    }
}


export async function removeMessageReaction(req, res) {
    try {
        const { messageId } = req.params;

        const emoji = req.body?.emoji || req.query?.emoji;


        if (
            emoji === undefined ||
            String(emoji).trim().length === 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Reaction emoji is required."
            });
        }

        const cleanEmoji = String(emoji).trim();


        const existing = await prisma.message.findUnique({
            where: {
                id: messageId
            },
            select: {
                id: true,
                channelId: true
            }
        });

        if (!existing) {
            return res.status(404).json({
                success: false,
                message: "Message was not found."
            });
        }


        const {
            channel,
            membership
        } = await loadChannelWithAccess(existing.channelId, req.user.id);

        if (!channel || !membership) {
            return res.status(403).json({
                success: false,
                message: "You do not have access to this channel."
            });
        }


        const reaction = await prisma.messageReaction.findUnique({
            where: {
                messageId_userId_emoji: {
                    messageId,
                    userId: req.user.id,
                    emoji: cleanEmoji
                }
            }
        });

        if (!reaction) {
            return res.status(404).json({
                success: false,
                message: "Reaction was not found."
            });
        }


        await prisma.messageReaction.delete({
            where: {
                id: reaction.id
            }
        });


        return res.status(200).json({
            success: true,
            message: "Reaction removed successfully."
        });

    } catch (error) {
        console.error("Remove reaction error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while removing the reaction."
        });
    }
}

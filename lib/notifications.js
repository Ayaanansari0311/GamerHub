import prisma from "./prisma.js";


// ==================================================
// SHARED NOTIFICATION HELPERS (Module 6)
// Notifications must NEVER break the main action.
// Every helper catches its own errors and returns null/0.
// ==================================================

const PEER_TYPES_NEED_BLOCK_CHECK = new Set([
    "FRIEND_REQUEST_RECEIVED",
    "FRIEND_REQUEST_ACCEPTED",
    "USER_MENTION",
    "MESSAGE_REPLY",
    "POST_REPLY",
    "COMMENT_REPLY",
    "ANSWER_ACCEPTED",
    "POST_UPVOTE",
    "LFG_REQUEST",
    "NEW_DM",
    "NEW_GROUP_DM"
]);


export function extractMentions(text) {
    if (!text) {
        return [];
    }

    const found = new Set();
    const pattern = /@([a-z0-9_]{3,30})/g;

    let match = pattern.exec(String(text).toLowerCase());

    while (match !== null) {
        found.add(match[1]);
        match = pattern.exec(String(text).toLowerCase());
    }

    return [...found];
}


export function truncateText(text, max = 140) {
    const clean = String(text || "").trim().replace(/\s+/g, " ");

    if (clean.length <= max) {
        return clean;
    }

    return clean.substring(0, max - 1) + "…";
}


// Single notification with safety guards.
// Returns the created row or null (skipped/failed).
export async function createNotification({
    recipientId,
    actorId = null,
    type,
    title,
    body = null,
    entityType = null,
    entityId = null
}) {
    try {
        if (!recipientId) {
            return null;
        }

        // Never notify yourself.
        if (actorId && recipientId === actorId) {
            return null;
        }

        const recipient = await prisma.user.findUnique({
            where: {
                id: recipientId
            },
            select: {
                id: true,
                accountStatus: true
            }
        });

        if (!recipient || recipient.accountStatus !== "ACTIVE") {
            return null;
        }

        // Peer interactions respect blocks.
        if (
            actorId &&
            PEER_TYPES_NEED_BLOCK_CHECK.has(type)
        ) {
            const block = await prisma.block.findFirst({
                where: {
                    OR: [
                        {
                            blockerId: recipientId,
                            blockedId: actorId
                        },
                        {
                            blockerId: actorId,
                            blockedId: recipientId
                        }
                    ]
                },
                select: {
                    id: true
                }
            });

            if (block) {
                return null;
            }
        }

        return await prisma.notification.create({
            data: {
                recipientId,
                actorId,
                type,
                title: String(title).substring(0, 200),
                body: body ? String(body).substring(0, 1000) : null,
                entityType,
                entityId
            }
        });

    } catch (error) {
        console.error("Create notification failed:", error.message);

        return null;
    }
}


// Resolve @usernames to ACTIVE user IDs (excludes sender).
export async function resolveMentionedIds(text, senderId) {
    const names = extractMentions(text);

    if (names.length === 0) {
        return [];
    }

    const users = await prisma.user.findMany({
        where: {
            username: {
                in: names.slice(0, 10)
            },
            accountStatus: "ACTIVE",
            NOT: {
                id: senderId
            }
        },
        select: {
            id: true,
            username: true
        },
        take: 10
    });

    return users;
}


// Channel broadcast respecting per-user preferences.
// SERVER_DEFAULT behaves as MENTIONS_ONLY (sane default, no spam).
// alreadyNotified = user IDs that got a reply/mention notification.
export async function notifyChannelMessage({
    channel,
    serverMembers,
    preferences,
    sender,
    message,
    alreadyNotified = new Set()
}) {
    try {
        const channelLabel = `#${channel.name}`;
        const senderLabel = sender.displayName || sender.username;

        const recipients = [];

        for (const member of serverMembers) {
            if (member.userId === sender.id) {
                continue;
            }

            if (alreadyNotified.has(member.userId)) {
                continue;
            }

            if (member.user?.accountStatus !== "ACTIVE") {
                continue;
            }

            const pref = preferences.get(member.id) || "SERVER_DEFAULT";

            if (pref === "NOTHING") {
                continue;
            }

            if (pref !== "ALL_MESSAGES") {
                continue;
            }

            recipients.push({
                recipientId: member.userId,
                actorId: sender.id,
                type: "CHANNEL_MESSAGE",
                title: `${senderLabel} in ${channelLabel}`,
                body: truncateText(message.content, 140),
                entityType: "CHANNEL",
                entityId: channel.id
            });
        }

        if (recipients.length === 0) {
            return 0;
        }

        // One batched write instead of N round-trips.
        await prisma.notification.createMany({
            data: recipients
        });

        return recipients.length;

    } catch (error) {
        console.error("Channel broadcast failed:", error.message);

        return 0;
    }
}

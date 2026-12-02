import prisma from "../lib/prisma.js";


// ==================================================
// ENTITY NAVIGATION MAP (Phase 7 frontend bell)
// CHANNEL (reply / mention / broadcast) -> open that channel
// DM_CONVERSATION                       -> DM panel (open conversation)
// POST (reply / vote / moderation)      -> community post detail
// FRIEND_REQUEST                        -> friends pending tab
// ROLE / SERVER / MODERATION_ACTION     -> servers view
// COMMUNITY / REPORT                    -> communities view
// ==================================================

const actorSelect = {
    id: true,
    username: true,
    displayName: true,
    avatarUrl: true
};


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
// LIST MY NOTIFICATIONS (newest first, polling-based)
// GET /api/notifications?unreadOnly=true&page=&limit=
// ==================================================

export async function listNotifications(req, res) {
    try {
        const unreadOnly = String(req.query.unreadOnly || "").toLowerCase() === "true";
        const { page, limit, skip } = parsePagination(req.query);

        const where = {
            recipientId: req.user.id,
            ...(unreadOnly && {
                isRead: false
            })
        };

        const [rows, total, unreadCount] = await Promise.all([
            prisma.notification.findMany({
                where,
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    actor: {
                        select: actorSelect
                    }
                }
            }),
            prisma.notification.count({ where }),
            prisma.notification.count({
                where: {
                    recipientId: req.user.id,
                    isRead: false
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            notifications: rows,
            unreadCount,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("List notifications error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading notifications."
        });
    }
}


// ==================================================
// UNREAD BADGE COUNT
// GET /api/notifications/unread-count
// ==================================================

export async function getUnreadCount(req, res) {
    try {
        const count = await prisma.notification.count({
            where: {
                recipientId: req.user.id,
                isRead: false
            }
        });

        return res.status(200).json({
            success: true,
            unreadCount: count
        });

    } catch (error) {
        console.error("Unread count error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading the unread count."
        });
    }
}


// ==================================================
// MARK ONE AS READ (IDOR-safe: 404 when not mine)
// PUT /api/notifications/:id/read
// ==================================================

export async function markOneRead(req, res) {
    try {
        const { id } = req.params;

        const notification = await prisma.notification.findFirst({
            where: {
                id,
                recipientId: req.user.id
            }
        });

        if (!notification) {
            return res.status(404).json({
                success: false,
                message: "Notification was not found."
            });
        }

        if (notification.isRead) {
            return res.status(200).json({
                success: true,
                message: "Notification already read.",
                notification
            });
        }

        const updated = await prisma.notification.update({
            where: {
                id: notification.id
            },
            data: {
                isRead: true,
                readAt: new Date()
            },
            include: {
                actor: {
                    select: actorSelect
                }
            }
        });

        return res.status(200).json({
            success: true,
            message: "Notification marked as read.",
            notification: updated
        });

    } catch (error) {
        console.error("Mark read error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating the notification."
        });
    }
}


// ==================================================
// MARK ALL AS READ
// PUT /api/notifications/read-all
// ==================================================

export async function markAllRead(req, res) {
    try {
        const result = await prisma.notification.updateMany({
            where: {
                recipientId: req.user.id,
                isRead: false
            },
            data: {
                isRead: true,
                readAt: new Date()
            }
        });

        return res.status(200).json({
            success: true,
            message: "All notifications marked as read.",
            updatedCount: result.count
        });

    } catch (error) {
        console.error("Mark all read error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating notifications."
        });
    }
}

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
    presenceStatus: true,
    lastSeenAt: true
};


function slugify(value) {
    return String(value || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .substring(0, 100);
}


function isValidSlug(value) {
    return /^[a-z0-9-]{2,100}$/.test(value);
}


function cleanUrl(value) {
    if (value === undefined || value === null) {
        return undefined;
    }

    const trimmed = String(value).trim();

    if (trimmed === "") {
        return null;
    }

    return trimmed.substring(0, 2048);
}


async function getCommunityBySlug(slug) {
    return prisma.community.findUnique({
        where: {
            slug
        },
        include: {
            owner: {
                select: publicUserSelect
            },
            _count: {
                select: {
                    members: {
                        where: {
                            status: "ACTIVE"
                        }
                    },
                    posts: {
                        where: {
                            status: "APPROVED"
                        }
                    }
                }
            }
        }
    });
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
        console.error("Community activity log failed:", error.message);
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
// CREATE COMMUNITY
// POST /api/communities
// ==================================================

export async function createCommunity(req, res) {
    try {
        const {
            name,
            slug,
            description,
            iconUrl,
            bannerUrl,
            rules,
            isPrivate,
            requireApproval
        } = req.body;


        if (!name || String(name).trim().length < 2) {
            return res.status(400).json({
                success: false,
                message: "Community name must be at least 2 characters."
            });
        }

        const cleanName = String(name).trim().substring(0, 100);

        let cleanSlug = slug && String(slug).trim()
            ? slugify(slug)
            : slugify(cleanName);

        if (!isValidSlug(cleanSlug)) {
            return res.status(400).json({
                success: false,
                message: "Community slug must be 2-100 characters (letters, numbers, dashes)."
            });
        }

        const existing = await prisma.community.findUnique({
            where: {
                slug: cleanSlug
            },
            select: {
                id: true
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "A community with this slug already exists."
            });
        }

        if (
            description !== undefined &&
            description !== null &&
            String(description).trim().length > 1000
        ) {
            return res.status(400).json({
                success: false,
                message: "Description cannot be longer than 1000 characters."
            });
        }

        if (
            rules !== undefined &&
            rules !== null &&
            String(rules).length > 2000
        ) {
            return res.status(400).json({
                success: false,
                message: "Rules cannot be longer than 2000 characters."
            });
        }

        if (
            isPrivate !== undefined &&
            typeof isPrivate !== "boolean"
        ) {
            return res.status(400).json({
                success: false,
                message: "isPrivate must be true or false."
            });
        }

        if (
            requireApproval !== undefined &&
            typeof requireApproval !== "boolean"
        ) {
            return res.status(400).json({
                success: false,
                message: "requireApproval must be true or false."
            });
        }


        const community = await prisma.$transaction(async (tx) => {
            const created = await tx.community.create({
                data: {
                    name: cleanName,
                    slug: cleanSlug,
                    description:
                        description && String(description).trim()
                            ? String(description).trim().substring(0, 1000)
                            : null,
                    iconUrl: cleanUrl(iconUrl) ?? null,
                    bannerUrl: cleanUrl(bannerUrl) ?? null,
                    rules:
                        rules && String(rules).trim()
                            ? String(rules).trim().substring(0, 2000)
                            : null,
                    isPrivate: isPrivate === true,
                    requireApproval: requireApproval === true,
                    ownerId: req.user.id
                }
            });

            await tx.communityMember.create({
                data: {
                    communityId: created.id,
                    userId: req.user.id,
                    role: "MODERATOR",
                    status: "ACTIVE"
                }
            });

            return created;
        });

        await logActivity(req.user.id, "JOINED_COMMUNITY", "COMMUNITY", community.id);

        const full = await getCommunityBySlug(cleanSlug);

        return res.status(201).json({
            success: true,
            message: "Community created successfully.",
            community: full
        });

    } catch (error) {
        console.error("Create community error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while creating the community."
        });
    }
}


// ==================================================
// SEARCH COMMUNITIES
// GET /api/communities/search?q=&page=&limit=
// ==================================================

export async function searchCommunities(req, res) {
    try {
        const q = String(req.query.q || "").trim();
        const { page, limit, skip } = parsePagination(req.query);

        const where = q
            ? {
                OR: [
                    {
                        name: {
                            contains: q,
                            mode: "insensitive"
                        }
                    },
                    {
                        slug: {
                            contains: q.toLowerCase(),
                            mode: "insensitive"
                        }
                    },
                    {
                        description: {
                            contains: q,
                            mode: "insensitive"
                        }
                    }
                ]
            }
            : {};

        const [rows, total] = await Promise.all([
            prisma.community.findMany({
                where,
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    owner: {
                        select: publicUserSelect
                    },
                    _count: {
                        select: {
                            members: {
                                where: {
                                    status: "ACTIVE"
                                }
                            },
                            posts: {
                                where: {
                                    status: "APPROVED"
                                }
                            }
                        }
                    }
                }
            }),
            prisma.community.count({ where })
        ]);

        // isMember flag for discovery UI.
        const ids = rows.map(c => c.id);

        const mine = ids.length > 0
            ? await prisma.communityMember.findMany({
                where: {
                    communityId: {
                        in: ids
                    },
                    userId: req.user.id,
                    status: "ACTIVE"
                },
                select: {
                    communityId: true
                }
            })
            : [];

        const mineSet = new Set(mine.map(m => m.communityId));

        return res.status(200).json({
            success: true,
            communities: rows.map(c => ({
                ...c,
                memberCount: c._count.members,
                postCount: c._count.posts,
                isMember: mineSet.has(c.id)
            })),
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Search communities error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while searching communities."
        });
    }
}


// ==================================================
// MY JOINED COMMUNITIES
// GET /api/communities/joined
// ==================================================

export async function getJoinedCommunities(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.communityMember.findMany({
                where: {
                    userId: req.user.id,
                    status: "ACTIVE"
                },
                orderBy: {
                    joinedAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    community: {
                        include: {
                            owner: {
                                select: publicUserSelect
                            },
                            _count: {
                                select: {
                                    members: {
                                        where: {
                                            status: "ACTIVE"
                                        }
                                    },
                                    posts: {
                                        where: {
                                            status: "APPROVED"
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }),
            prisma.communityMember.count({
                where: {
                    userId: req.user.id,
                    status: "ACTIVE"
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            communities: rows.map(r => ({
                ...r.community,
                memberCount: r.community._count.members,
                postCount: r.community._count.posts,
                myRole: r.role,
                joinedAt: r.joinedAt
            })),
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get joined communities error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading your communities."
        });
    }
}


// ==================================================
// GET COMMUNITY BY SLUG
// GET /api/communities/:slug
// ==================================================

export async function getCommunity(req, res) {
    try {
        const { slug } = req.params;

        const community = await getCommunityBySlug(slug);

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

        const moderators = await prisma.communityMember.findMany({
            where: {
                communityId: community.id,
                status: "ACTIVE",
                role: "MODERATOR"
            },
            include: {
                user: {
                    select: publicUserSelect
                }
            },
            orderBy: {
                joinedAt: "asc"
            },
            take: 50
        });

        return res.status(200).json({
            success: true,
            community: {
                ...community,
                memberCount: community._count.members,
                postCount: community._count.posts,
                myMembership: membership,
                isOwner: isOwner(community, req.user.id),
                isModerator: isModerator(community, membership, req.user.id),
                moderators: moderators.map(m => m.user)
            }
        });

    } catch (error) {
        console.error("Get community error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading the community."
        });
    }
}


// ==================================================
// UPDATE COMMUNITY
// PUT /api/communities/:slug
// ==================================================

export async function updateCommunity(req, res) {
    try {
        const { slug } = req.params;

        const {
            name,
            description,
            iconUrl,
            bannerUrl,
            rules,
            isPrivate,
            requireApproval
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

        if (!isModerator(community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can edit this community."
            });
        }

        const ownerOnlyFields =
            name !== undefined ||
            isPrivate !== undefined ||
            requireApproval !== undefined;

        if (ownerOnlyFields && !isOwner(community, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only the community owner can change the name, privacy or approval settings."
            });
        }

        if (
            name !== undefined &&
            (String(name).trim().length < 2 || String(name).trim().length > 100)
        ) {
            return res.status(400).json({
                success: false,
                message: "Community name must be between 2 and 100 characters."
            });
        }

        if (
            description !== undefined &&
            description !== null &&
            String(description).trim().length > 1000
        ) {
            return res.status(400).json({
                success: false,
                message: "Description cannot be longer than 1000 characters."
            });
        }

        if (
            rules !== undefined &&
            rules !== null &&
            String(rules).length > 2000
        ) {
            return res.status(400).json({
                success: false,
                message: "Rules cannot be longer than 2000 characters."
            });
        }

        if (
            isPrivate !== undefined &&
            typeof isPrivate !== "boolean"
        ) {
            return res.status(400).json({
                success: false,
                message: "isPrivate must be true or false."
            });
        }

        if (
            requireApproval !== undefined &&
            typeof requireApproval !== "boolean"
        ) {
            return res.status(400).json({
                success: false,
                message: "requireApproval must be true or false."
            });
        }

        const updated = await prisma.community.update({
            where: {
                id: community.id
            },
            data: {
                ...(name !== undefined && {
                    name: String(name).trim().substring(0, 100)
                }),
                ...(description !== undefined && {
                    description:
                        description && String(description).trim()
                            ? String(description).trim().substring(0, 1000)
                            : null
                }),
                ...(iconUrl !== undefined && {
                    iconUrl: cleanUrl(iconUrl)
                }),
                ...(bannerUrl !== undefined && {
                    bannerUrl: cleanUrl(bannerUrl)
                }),
                ...(rules !== undefined && {
                    rules:
                        rules && String(rules).trim()
                            ? String(rules).trim().substring(0, 2000)
                            : null
                }),
                ...(isPrivate !== undefined && {
                    isPrivate
                }),
                ...(requireApproval !== undefined && {
                    requireApproval
                })
            }
        });

        return res.status(200).json({
            success: true,
            message: "Community updated successfully.",
            community: updated
        });

    } catch (error) {
        console.error("Update community error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating the community."
        });
    }
}


// ==================================================
// DELETE COMMUNITY (owner only)
// DELETE /api/communities/:slug
// ==================================================

export async function deleteCommunity(req, res) {
    try {
        const { slug } = req.params;

        const community = await prisma.community.findUnique({
            where: {
                slug
            },
            select: {
                id: true,
                ownerId: true
            }
        });

        if (!community) {
            return res.status(404).json({
                success: false,
                message: "Community was not found."
            });
        }

        if (community.ownerId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the community owner can delete it."
            });
        }

        await prisma.community.delete({
            where: {
                id: community.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "Community deleted successfully."
        });

    } catch (error) {
        console.error("Delete community error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deleting the community."
        });
    }
}


// ==================================================
// JOIN COMMUNITY
// POST /api/communities/:slug/join
// ==================================================

export async function joinCommunity(req, res) {
    try {
        const { slug } = req.params;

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

        const existing = await getMembership(community.id, req.user.id);

        if (existing) {
            if (existing.status === "ACTIVE") {
                return res.status(409).json({
                    success: false,
                    message: "You are already a member of this community."
                });
            }

            return res.status(409).json({
                success: false,
                message: "Your join request is already pending approval."
            });
        }

        const status = community.isPrivate ? "PENDING" : "ACTIVE";

        const membership = await prisma.communityMember.create({
            data: {
                communityId: community.id,
                userId: req.user.id,
                role: "MEMBER",
                status
            }
        });

        if (status === "ACTIVE") {
            await logActivity(req.user.id, "JOINED_COMMUNITY", "COMMUNITY", community.id);
        }

        return res.status(201).json({
            success: true,
            message: status === "ACTIVE"
                ? "You joined the community successfully."
                : "Join request sent. A moderator will review it.",
            membership
        });

    } catch (error) {
        console.error("Join community error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while joining the community."
        });
    }
}


// ==================================================
// LEAVE COMMUNITY
// DELETE /api/communities/:slug/leave
// ==================================================

export async function leaveCommunity(req, res) {
    try {
        const { slug } = req.params;

        const community = await prisma.community.findUnique({
            where: {
                slug
            },
            select: {
                id: true,
                ownerId: true
            }
        });

        if (!community) {
            return res.status(404).json({
                success: false,
                message: "Community was not found."
            });
        }

        if (community.ownerId === req.user.id) {
            return res.status(400).json({
                success: false,
                message: "The community owner cannot leave the community."
            });
        }

        const membership = await getMembership(community.id, req.user.id);

        if (!membership) {
            return res.status(404).json({
                success: false,
                message: "You are not a member of this community."
            });
        }

        await prisma.communityMember.delete({
            where: {
                id: membership.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "You left the community successfully."
        });

    } catch (error) {
        console.error("Leave community error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while leaving the community."
        });
    }
}


// ==================================================
// LIST MEMBERS
// GET /api/communities/:slug/members?status=&search=
// ==================================================

export async function getCommunityMembers(req, res) {
    try {
        const { slug } = req.params;
        const search = String(req.query.search || "").trim().toLowerCase();
        const statusFilter = req.query.status
            ? String(req.query.status).trim().toUpperCase()
            : "ACTIVE";

        if (!["ACTIVE", "PENDING"].includes(statusFilter)) {
            return res.status(400).json({
                success: false,
                message: "Invalid member status filter."
            });
        }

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

        // Pending queue is moderator-only.
        if (
            statusFilter === "PENDING" &&
            !isModerator(community, membership, req.user.id)
        ) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can view pending requests."
            });
        }

        const { page, limit, skip } = parsePagination(req.query);

        const where = {
            communityId: community.id,
            status: statusFilter,
            ...(search && {
                user: {
                    OR: [
                        {
                            username: {
                                contains: search,
                                mode: "insensitive"
                            }
                        },
                        {
                            displayName: {
                                contains: search,
                                mode: "insensitive"
                            }
                        }
                    ]
                }
            })
        };

        const [rows, total] = await Promise.all([
            prisma.communityMember.findMany({
                where,
                orderBy: {
                    joinedAt: "asc"
                },
                skip,
                take: limit,
                include: {
                    user: {
                        select: publicUserSelect
                    }
                }
            }),
            prisma.communityMember.count({ where })
        ]);

        return res.status(200).json({
            success: true,
            members: rows,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get community members error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading members."
        });
    }
}


// ==================================================
// APPROVE PENDING MEMBER
// POST /api/communities/:slug/members/:userId/approve
// ==================================================

export async function approveCommunityMember(req, res) {
    try {
        const { slug, userId } = req.params;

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

        const actor = await getMembership(community.id, req.user.id);

        if (!isModerator(community, actor, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can approve members."
            });
        }

        const target = await getMembership(community.id, userId);

        if (!target) {
            return res.status(404).json({
                success: false,
                message: "Join request was not found."
            });
        }

        if (target.status === "ACTIVE") {
            return res.status(409).json({
                success: false,
                message: "This user is already an active member."
            });
        }

        const updated = await prisma.communityMember.update({
            where: {
                id: target.id
            },
            data: {
                status: "ACTIVE"
            }
        });

        await logActivity(userId, "JOINED_COMMUNITY", "COMMUNITY", community.id);

        await createNotification({
            recipientId: userId,
            actorId: req.user.id,
            type: "COMMUNITY_MODERATION",
            title: `Your request to join ${community.name} was approved`,
            body: "You are now a member.",
            entityType: "COMMUNITY",
            entityId: community.id
        });

        return res.status(200).json({
            success: true,
            message: "Member approved successfully.",
            membership: updated
        });

    } catch (error) {
        console.error("Approve member error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while approving the member."
        });
    }
}


// ==================================================
// REMOVE MEMBER (or reject pending)
// DELETE /api/communities/:slug/members/:userId
// ==================================================

export async function removeCommunityMember(req, res) {
    try {
        const { slug, userId } = req.params;

        const community = await prisma.community.findUnique({
            where: {
                slug
            },
            select: {
                id: true,
                ownerId: true
            }
        });

        if (!community) {
            return res.status(404).json({
                success: false,
                message: "Community was not found."
            });
        }

        const actor = await getMembership(community.id, req.user.id);
        const mod = isModerator(community, actor, req.user.id);

        if (!mod) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can remove members."
            });
        }

        if (userId === community.ownerId) {
            return res.status(400).json({
                success: false,
                message: "The community owner cannot be removed."
            });
        }

        const target = await getMembership(community.id, userId);

        if (!target) {
            return res.status(404).json({
                success: false,
                message: "Member was not found."
            });
        }

        // Moderators cannot remove fellow moderators (owner only).
        if (
            target.role === "MODERATOR" &&
            community.ownerId !== req.user.id
        ) {
            return res.status(403).json({
                success: false,
                message: "Only the owner can remove a moderator."
            });
        }

        await prisma.communityMember.delete({
            where: {
                id: target.id
            }
        });

        await createNotification({
            recipientId: userId,
            actorId: req.user.id,
            type: "COMMUNITY_MODERATION",
            title: "You were removed from a community",
            body: "A moderator removed you from the community.",
            entityType: "COMMUNITY",
            entityId: community.id
        });

        return res.status(200).json({
            success: true,
            message: "Member removed successfully."
        });

    } catch (error) {
        console.error("Remove community member error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while removing the member."
        });
    }
}


// ==================================================
// PROMOTE / DEMOTE MODERATOR (owner only)
// PUT /api/communities/:slug/members/:userId/role
// ==================================================

export async function updateMemberRole(req, res) {
    try {
        const { slug, userId } = req.params;
        const { role } = req.body;

        if (!role || !["MODERATOR", "MEMBER"].includes(role)) {
            return res.status(400).json({
                success: false,
                message: "Role must be MODERATOR or MEMBER."
            });
        }

        const community = await prisma.community.findUnique({
            where: {
                slug
            },
            select: {
                id: true,
                ownerId: true
            }
        });

        if (!community) {
            return res.status(404).json({
                success: false,
                message: "Community was not found."
            });
        }

        if (community.ownerId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the community owner can manage moderator roles."
            });
        }

        if (userId === community.ownerId) {
            return res.status(400).json({
                success: false,
                message: "The owner role cannot be changed."
            });
        }

        const target = await getMembership(community.id, userId);

        if (!target) {
            return res.status(404).json({
                success: false,
                message: "Member was not found."
            });
        }

        if (target.status !== "ACTIVE") {
            return res.status(400).json({
                success: false,
                message: "Approve this member before changing their role."
            });
        }

        const updated = await prisma.communityMember.update({
            where: {
                id: target.id
            },
            data: {
                role
            }
        });

        return res.status(200).json({
            success: true,
            message: "Member role updated successfully.",
            membership: updated
        });

    } catch (error) {
        console.error("Update member role error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating the role."
        });
    }
}


// ==================================================
// FLAIR: CREATE / LIST / DELETE
// ==================================================

export async function createFlair(req, res) {
    try {
        const { slug } = req.params;
        const { name, color } = req.body;

        if (!name || String(name).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Flair name is required."
            });
        }

        const cleanName = String(name).trim().substring(0, 50);

        if (
            color !== undefined &&
            color !== null &&
            String(color).trim() !== "" &&
            !/^#[0-9a-fA-F]{6}$/.test(String(color).trim())
        ) {
            return res.status(400).json({
                success: false,
                message: "Flair color must be a hex code like #7c5cff."
            });
        }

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

        if (!isModerator(community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can create flair."
            });
        }

        const existing = await prisma.communityFlair.findUnique({
            where: {
                communityId_name: {
                    communityId: community.id,
                    name: cleanName
                }
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "Flair with this name already exists."
            });
        }

        const flair = await prisma.communityFlair.create({
            data: {
                name: cleanName,
                color:
                    color && String(color).trim()
                        ? String(color).trim()
                        : null,
                communityId: community.id
            }
        });

        return res.status(201).json({
            success: true,
            message: "Flair created successfully.",
            flair
        });

    } catch (error) {
        console.error("Create flair error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while creating flair."
        });
    }
}


export async function getFlairs(req, res) {
    try {
        const { slug } = req.params;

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

        const flairs = await prisma.communityFlair.findMany({
            where: {
                communityId: community.id
            },
            orderBy: {
                name: "asc"
            }
        });

        return res.status(200).json({
            success: true,
            flairs
        });

    } catch (error) {
        console.error("Get flairs error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading flair."
        });
    }
}


export async function deleteFlair(req, res) {
    try {
        const { slug, flairId } = req.params;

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

        if (!isModerator(community, membership, req.user.id)) {
            return res.status(403).json({
                success: false,
                message: "Only moderators can delete flair."
            });
        }

        const flair = await prisma.communityFlair.findFirst({
            where: {
                id: flairId,
                communityId: community.id
            }
        });

        if (!flair) {
            return res.status(404).json({
                success: false,
                message: "Flair was not found."
            });
        }

        await prisma.communityFlair.delete({
            where: {
                id: flair.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "Flair deleted successfully."
        });

    } catch (error) {
        console.error("Delete flair error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deleting flair."
        });
    }
}

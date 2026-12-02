import prisma from "../lib/prisma.js";


// ==================================================
// FIND WHICH SERVER THE REQUEST BELONGS TO
// ==================================================

const getServerIdFromRequest = async (req) => {

    // Routes such as:
    // /api/roles/server/:serverId
    // /api/servers/:serverId
    if (req.params.serverId) {
        return req.params.serverId;
    }


    // Routes such as:
    // /api/roles/:roleId
    if (req.params.roleId) {

        const role = await prisma.role.findUnique({
            where: {
                id: req.params.roleId
            },

            select: {
                serverId: true
            }
        });

        return role?.serverId || null;
    }


    // Routes such as:
    // /api/channels/:channelId
    if (req.params.channelId) {

        const channel = await prisma.channel.findUnique({
            where: {
                id: req.params.channelId
            },

            select: {
                serverId: true
            }
        });

        return channel?.serverId || null;
    }


    // Routes involving a server member
    if (req.params.memberId) {

        const member =
            await prisma.serverMember.findUnique({
                where: {
                    id: req.params.memberId
                },

                select: {
                    serverId: true
                }
            });

        return member?.serverId || null;
    }


    return null;
};


// ==================================================
// REQUIRE SERVER PERMISSION
// ==================================================

export const requireServerPermission = (permission) => {

    return async (req, res, next) => {

        try {

            const serverId =
                await getServerIdFromRequest(req);


            if (!serverId) {
                return res.status(404).json({
                    success: false,
                    message:
                        "Server could not be identified."
                });
            }


            // --------------------------------------
            // Find server
            // --------------------------------------

            const server =
                await prisma.server.findUnique({
                    where: {
                        id: serverId
                    },

                    select: {
                        id: true,
                        ownerId: true
                    }
                });


            if (!server) {
                return res.status(404).json({
                    success: false,
                    message: "Server not found."
                });
            }


            // --------------------------------------
            // Server owner always has permission
            // --------------------------------------

            if (server.ownerId === req.user.id) {

                req.serverId = serverId;

                return next();
            }


            // --------------------------------------
            // Find user's server membership + roles
            // --------------------------------------

            const membership =
                await prisma.serverMember.findUnique({
                    where: {
                        serverId_userId: {
                            serverId: serverId,
                            userId: req.user.id
                        }
                    },

                    include: {
                        roleAssignments: {
                            include: {
                                role: true
                            }
                        }
                    }
                });


            if (!membership) {
                return res.status(403).json({
                    success: false,
                    message:
                        "You are not a member of this server."
                });
            }


            // --------------------------------------
            // Collect permissions from all roles
            // --------------------------------------

            const permissions = new Set();

            for (
                const assignment
                of membership.roleAssignments
            ) {

                for (
                    const rolePermission
                    of assignment.role.permissions
                ) {
                    permissions.add(rolePermission);
                }
            }


            // --------------------------------------
            // ADMINISTRATOR bypasses all permissions
            // --------------------------------------

            if (
                permissions.has("ADMINISTRATOR") ||
                permissions.has(permission)
            ) {

                req.serverId = serverId;

                req.serverMembership = membership;

                return next();
            }


            // --------------------------------------
            // Permission denied
            // --------------------------------------

            return res.status(403).json({
                success: false,
                message:
                    `You do not have the ${permission} permission.`
            });

        } catch (error) {

            console.error(
                "SERVER PERMISSION ERROR:",
                error
            );

            return res.status(500).json({
                success: false,
                message:
                    "Something went wrong while checking server permissions."
            });
        }
    };
};


export const requireServerOwner = async (req, res, next) => {
    try {
        const serverId = await getServerIdFromRequest(req);

        if (!serverId) {
            return res.status(404).json({
                success: false,
                message: "Server could not be identified."
            });
        }

        const server = await prisma.server.findUnique({
            where: {
                id: serverId
            },
            select: {
                id: true,
                ownerId: true
            }
        });

        if (!server) {
            return res.status(404).json({
                success: false,
                message: "Server not found."
            });
        }

        if (server.ownerId !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: "Only the server owner can perform this action."
            });
        }

        req.serverId = serverId;
        return next();

    } catch (error) {
        console.error("SERVER OWNER CHECK ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while checking server ownership."
        });
    }
};
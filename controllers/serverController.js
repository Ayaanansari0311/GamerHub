import prisma from "../lib/prisma.js";
import { createNotification } from "../lib/notifications.js";


// ==================================================
// HELPERS
// ==================================================

function cleanOptionalText(value) {
    if (value === undefined) {
        return undefined;
    }

    const cleaned = value.trim();

    return cleaned === ""
        ? null
        : cleaned;
}


// ==================================================
// CHECK WHETHER MEMBER HAS ADMINISTRATOR
// ==================================================

function memberHasAdministrator(membership) {
    if (
        !membership ||
        !Array.isArray(membership.roleAssignments)
    ) {
        return false;
    }

    return membership.roleAssignments.some(
        assignment =>
            Array.isArray(
                assignment.role?.permissions
            ) &&
            assignment.role.permissions.includes(
                "ADMINISTRATOR"
            )
    );
}


// ==================================================
// CHECK WHETHER MEMBER CAN VIEW CHANNEL
// ==================================================

function memberCanViewChannel({
    channel,
    membership,
    serverOwnerId,
    userId
}) {

    // ----------------------------------------------
    // SERVER OWNER ALWAYS HAS ACCESS
    // ----------------------------------------------

    if (serverOwnerId === userId) {
        return true;
    }


    // ----------------------------------------------
    // ADMINISTRATOR ALWAYS HAS ACCESS
    // ----------------------------------------------

    if (
        memberHasAdministrator(
            membership
        )
    ) {
        return true;
    }


    // ----------------------------------------------
    // COLLECT MEMBER ROLE IDS
    // ----------------------------------------------

    const memberRoleIds =
        new Set(
            (
                membership.roleAssignments ||
                []
            ).map(
                assignment =>
                    assignment.role.id
            )
        );


    // ----------------------------------------------
    // FIND OVERRIDES THAT APPLY TO THIS MEMBER
    // ----------------------------------------------

    const applicableOverrides =
        (
            channel.rolePermissions ||
            []
        ).filter(
            permission =>
                memberRoleIds.has(
                    permission.roleId
                )
        );


    // ----------------------------------------------
    // NO OVERRIDE = CHANNEL IS VISIBLE
    // ----------------------------------------------

    if (
        applicableOverrides.length === 0
    ) {
        return true;
    }


    // ----------------------------------------------
    // EXPLICIT ALLOW WINS
    //
    // Example:
    // Member       = Cannot View
    // Moderator    = Can View
    //
    // A Moderator also has Member role, so the
    // Moderator's explicit allow must give access.
    // ----------------------------------------------

    const hasExplicitAllow =
        applicableOverrides.some(
            permission =>
                permission.canView === true
        );


    if (hasExplicitAllow) {
        return true;
    }


    // ----------------------------------------------
    // OTHERWISE AN EXPLICIT DENY HIDES CHANNEL
    // ----------------------------------------------

    const hasExplicitDeny =
        applicableOverrides.some(
            permission =>
                permission.canView === false
        );


    if (hasExplicitDeny) {
        return false;
    }


    return true;
}


// ==================================================
// REMOVE INTERNAL CHANNEL PERMISSION DATA
// ==================================================

function cleanChannelForResponse(channel) {

    const {
        rolePermissions,
        ...cleanChannel
    } = channel;

    return cleanChannel;
}


// ==================================================
// CREATE SERVER
// ==================================================

export async function createServer(req, res) {
    try {

        const {
            name,
            description,
            iconUrl
        } = req.body;


        if (
            !name ||
            !name.trim()
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Server name is required."
            });
        }


        const cleanName =
            name.trim();


        if (
            cleanName.length < 2 ||
            cleanName.length > 100
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Server name must be between 2 and 100 characters."
            });
        }


        if (
            description !== undefined &&
            description.trim().length > 500
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Server description cannot be longer than 500 characters."
            });
        }


        if (
            iconUrl !== undefined &&
            iconUrl.trim().length > 2048
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Server icon URL is too long."
            });
        }


        const server =
            await prisma.$transaction(
                async (tx) => {

                    // ----------------------------------
                    // CREATE SERVER
                    // ----------------------------------

                    const createdServer =
                        await tx.server.create({
                            data: {
                                name:
                                    cleanName,

                                description:
                                    cleanOptionalText(
                                        description
                                    ),

                                iconUrl:
                                    cleanOptionalText(
                                        iconUrl
                                    ),

                                ownerId:
                                    req.user.id
                            }
                        });


                    // ----------------------------------
                    // OWNER MEMBERSHIP
                    // ----------------------------------

                    const ownerMembership =
                        await tx.serverMember.create({
                            data: {
                                serverId:
                                    createdServer.id,

                                userId:
                                    req.user.id
                            }
                        });


                    // ----------------------------------
                    // DEFAULT MEMBER ROLE
                    // ----------------------------------

                    const defaultMemberRole =
                        await tx.role.create({
                            data: {
                                name:
                                    "Member",

                                permissions:
                                    [],

                                position:
                                    0,

                                isDefault:
                                    true,

                                serverId:
                                    createdServer.id
                            }
                        });


                    // ----------------------------------
                    // GIVE OWNER DEFAULT MEMBER ROLE
                    // ----------------------------------

                    await tx.serverMemberRole.create({
                        data: {
                            memberId:
                                ownerMembership.id,

                            roleId:
                                defaultMemberRole.id
                        }
                    });


                    // ----------------------------------
                    // CREATE DEFAULT GENERAL CHANNEL
                    // ----------------------------------

                    await tx.channel.create({
                        data: {
                            name:
                                "general",

                            type:
                                "TEXT",

                            position:
                                0,

                            serverId:
                                createdServer.id
                        }
                    });


                    return createdServer;
                }
            );


        try {
            await prisma.userActivity.create({
                data: {
                    userId: req.user.id,
                    type: "JOINED_SERVER",
                    entityType: "SERVER",
                    entityId: server.id
                }
            });
        } catch (activityError) {
            console.error(
                "Server create activity log failed:",
                activityError.message
            );
        }


        const completeServer =
            await prisma.server.findUnique({
                where: {
                    id:
                        server.id
                },

                include: {
                    owner: {
                        select: {
                            id:
                                true,

                            username:
                                true,

                            displayName:
                                true,

                            avatarUrl:
                                true
                        }
                    },

                    channels: {
                        orderBy: {
                            position:
                                "asc"
                        }
                    },

                    _count: {
                        select: {
                            members:
                                true
                        }
                    }
                }
            });


        return res.status(201).json({
            success: true,
            message:
                "Server created successfully.",
            server:
                completeServer
        });


    } catch (error) {

        console.error(
            "Create server error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while creating the server."
        });
    }
}


// ==================================================
// GET MY SERVERS
// ==================================================

export async function getMyServers(req, res) {
    try {

        const memberships =
            await prisma.serverMember.findMany({
                where: {
                    userId:
                        req.user.id
                },

                orderBy: {
                    joinedAt:
                        "asc"
                },

                include: {

                    // ----------------------------------
                    // CURRENT USER'S ROLES
                    // ----------------------------------

                    roleAssignments: {
                        include: {
                            role: {
                                select: {
                                    id:
                                        true,

                                    permissions:
                                        true
                                }
                            }
                        }
                    },

                    server: {
                        include: {
                            owner: {
                                select: {
                                    id:
                                        true,

                                    username:
                                        true,

                                    displayName:
                                        true,

                                    avatarUrl:
                                        true
                                }
                            },

                            channels: {
                                orderBy: [
                                    {
                                        position:
                                            "asc"
                                    },
                                    {
                                        createdAt:
                                            "asc"
                                    }
                                ],

                                include: {

                                    // ------------------
                                    // CHANNEL OVERRIDES
                                    // ------------------

                                    rolePermissions: {
                                        select: {
                                            roleId:
                                                true,

                                            canView:
                                                true
                                        }
                                    }
                                }
                            },

                            _count: {
                                select: {
                                    members:
                                        true
                                }
                            }
                        }
                    }
                }
            });


        const servers =
            memberships.map(
                membership => {

                    const visibleChannels =
                        membership.server.channels
                            .filter(
                                channel =>
                                    memberCanViewChannel({
                                        channel,

                                        membership,

                                        serverOwnerId:
                                            membership
                                                .server
                                                .ownerId,

                                        userId:
                                            req.user.id
                                    })
                            )
                            .map(
                                cleanChannelForResponse
                            );


                    return {
                        ...membership.server,

                        channels:
                            visibleChannels,

                        membership: {
                            joinedAt:
                                membership.joinedAt,

                            nickname:
                                membership.nickname
                        },

                        isOwner:
                            membership.server
                                .ownerId ===
                            req.user.id
                    };
                }
            );


        return res.status(200).json({
            success: true,
            servers
        });


    } catch (error) {

        console.error(
            "Get my servers error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while loading your servers."
        });
    }
}


// ==================================================
// GET SERVER BY ID
// ==================================================

export async function getServerById(req, res) {
    try {

        const {
            serverId
        } = req.params;


        // ------------------------------------------
        // GET CURRENT MEMBER + ROLES
        // ------------------------------------------

        const membership =
            await prisma.serverMember.findUnique({
                where: {
                    serverId_userId: {
                        serverId,

                        userId:
                            req.user.id
                    }
                },

                include: {
                    roleAssignments: {
                        include: {
                            role: {
                                select: {
                                    id:
                                        true,

                                    permissions:
                                        true
                                }
                            }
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


        // ------------------------------------------
        // LOAD SERVER
        // ------------------------------------------

        const server =
            await prisma.server.findUnique({
                where: {
                    id:
                        serverId
                },

                include: {
                    owner: {
                        select: {
                            id:
                                true,

                            username:
                                true,

                            displayName:
                                true,

                            avatarUrl:
                                true
                        }
                    },


                    members: {
                        orderBy: {
                            joinedAt:
                                "asc"
                        },

                        include: {
                            user: {
                                select: {
                                    id:
                                        true,

                                    username:
                                        true,

                                    displayName:
                                        true,

                                    avatarUrl:
                                        true
                                }
                            },

                            roleAssignments: {
                                include: {
                                    role:
                                        true
                                }
                            }
                        }
                    },


                    channels: {
                        orderBy: [
                            {
                                position:
                                    "asc"
                            },
                            {
                                createdAt:
                                    "asc"
                            }
                        ],

                        include: {

                            // --------------------------
                            // CHANNEL ROLE OVERRIDES
                            // --------------------------

                            rolePermissions: {
                                select: {
                                    roleId:
                                        true,

                                    canView:
                                        true
                                }
                            }
                        }
                    }
                }
            });


        if (!server) {
            return res.status(404).json({
                success: false,
                message:
                    "Server was not found."
            });
        }


        // ------------------------------------------
        // FILTER CHANNELS FOR CURRENT USER
        // ------------------------------------------

        const visibleChannels =
            server.channels
                .filter(
                    channel =>
                        memberCanViewChannel({
                            channel,

                            membership,

                            serverOwnerId:
                                server.ownerId,

                            userId:
                                req.user.id
                        })
                )
                .map(
                    cleanChannelForResponse
                );


        // ------------------------------------------
        // RESPONSE
        // ------------------------------------------

        return res.status(200).json({
            success: true,

            server: {
                ...server,

                channels:
                    visibleChannels,

                isOwner:
                    server.ownerId ===
                    req.user.id
            }
        });


    } catch (error) {

        console.error(
            "Get server error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while loading the server."
        });
    }
}


// ==================================================
// UPDATE SERVER
// ==================================================

export async function updateServer(req, res) {
    try {

        const {
            serverId
        } = req.params;


        const {
            name,
            description,
            iconUrl
        } = req.body;


        const existingServer =
            await prisma.server.findUnique({
                where: {
                    id:
                        serverId
                }
            });


        if (!existingServer) {
            return res.status(404).json({
                success: false,
                message:
                    "Server was not found."
            });
        }


        // ------------------------------------------
        // SERVER NAME
        // ------------------------------------------

        if (name !== undefined) {

            const cleanName =
                name.trim();


            if (
                cleanName.length < 2 ||
                cleanName.length > 100
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Server name must be between 2 and 100 characters."
                });
            }
        }


        // ------------------------------------------
        // DESCRIPTION
        // ------------------------------------------

        if (
            description !== undefined &&
            description.trim().length > 500
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Server description cannot be longer than 500 characters."
            });
        }


        // ------------------------------------------
        // ICON URL
        // ------------------------------------------

        if (
            iconUrl !== undefined &&
            iconUrl.trim().length > 2048
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Server icon URL is too long."
            });
        }


        // ------------------------------------------
        // UPDATE SERVER
        // ------------------------------------------

        const updatedServer =
            await prisma.server.update({
                where: {
                    id:
                        serverId
                },

                data: {
                    ...(name !== undefined && {
                        name:
                            name.trim()
                    }),

                    ...(description !== undefined && {
                        description:
                            cleanOptionalText(
                                description
                            )
                    }),

                    ...(iconUrl !== undefined && {
                        iconUrl:
                            cleanOptionalText(
                                iconUrl
                            )
                    })
                }
            });


        return res.status(200).json({
            success: true,
            message:
                "Server updated successfully.",
            server:
                updatedServer
        });


    } catch (error) {

        console.error(
            "Update server error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while updating the server."
        });
    }
}


// ==================================================
// DELETE SERVER
// ==================================================

export async function deleteServer(req, res) {
    try {

        const {
            serverId
        } = req.params;


        const server =
            await prisma.server.findUnique({
                where: {
                    id:
                        serverId
                }
            });


        if (!server) {
            return res.status(404).json({
                success: false,
                message:
                    "Server was not found."
            });
        }


        await prisma.server.delete({
            where: {
                id:
                    serverId
            }
        });


        return res.status(200).json({
            success: true,
            message:
                "Server deleted successfully."
        });


    } catch (error) {

        console.error(
            "Delete server error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while deleting the server."
        });
    }
}


// ==================================================
// REMOVE SERVER MEMBER
// ==================================================

export async function removeServerMember(req, res) {
    try {

        const {
            serverId,
            memberId
        } = req.params;


        const server =
            await prisma.server.findUnique({
                where: {
                    id:
                        serverId
                },

                select: {
                    id:
                        true,

                    ownerId:
                        true
                }
            });


        if (!server) {
            return res.status(404).json({
                success: false,
                message:
                    "Server was not found."
            });
        }


        const member =
            await prisma.serverMember.findFirst({
                where: {
                    id:
                        memberId,

                    serverId
                },

                select: {
                    id:
                        true,

                    userId:
                        true
                }
            });


        if (!member) {
            return res.status(404).json({
                success: false,
                message:
                    "The selected member was not found in this server."
            });
        }


        if (
            member.userId ===
            server.ownerId
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "The server owner cannot be removed from the server."
            });
        }


        await prisma.serverMember.delete({
            where: {
                id:
                    member.id
            }
        });


        await createNotification({
            recipientId: member.userId,
            actorId: req.user.id,
            type: "MODERATION_ACTION",
            title: "You were removed from a server",
            body: "A server owner removed you from the server.",
            entityType: "SERVER",
            entityId: server.id
        });


        return res.status(200).json({
            success: true,
            message:
                "Member removed from the server successfully."
        });


    } catch (error) {

        console.error(
            "Remove server member error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while removing the member."
        });
    }
}
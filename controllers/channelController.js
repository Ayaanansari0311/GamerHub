import prisma from "../lib/prisma.js";


// ==================================================
// HELPER
// GET SERVER MEMBERSHIP + ROLES
// ==================================================

async function getServerMembership(serverId, userId) {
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


// ==================================================
// HELPER
// CHECK ADMINISTRATOR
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
// HELPER
// CHECK CHANNEL VISIBILITY
// ==================================================

function memberCanViewChannel({
    channel,
    membership,
    serverOwnerId,
    userId
}) {

    // Owner always has access
    if (serverOwnerId === userId) {
        return true;
    }


    // Administrator always has access
    if (
        memberHasAdministrator(
            membership
        )
    ) {
        return true;
    }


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


    // No override = visible
    if (
        applicableOverrides.length === 0
    ) {
        return true;
    }


    // Explicit allow wins
    if (
        applicableOverrides.some(
            permission =>
                permission.canView === true
        )
    ) {
        return true;
    }


    // Explicit deny
    if (
        applicableOverrides.some(
            permission =>
                permission.canView === false
        )
    ) {
        return false;
    }


    return true;
}


// ==================================================
// HELPER
// REMOVE INTERNAL PERMISSION DATA
// ==================================================

function cleanChannelForResponse(channel) {
    const {
        rolePermissions,
        ...cleanChannel
    } = channel;

    return cleanChannel;
}


// ==================================================
// CREATE CHANNEL
// ==================================================

export async function createChannel(req, res) {
    try {
        const { serverId } = req.params;

        const {
            name,
            topic,
            type,
            categoryId,
            isRestricted,
            slowmodeSeconds
        } = req.body;


        // ------------------------------------------
        // CHANNEL NAME VALIDATION
        // ------------------------------------------

        if (!name || !name.trim()) {
            return res.status(400).json({
                success: false,
                message:
                    "Channel name is required."
            });
        }


        const cleanName =
            name
                .trim()
                .toLowerCase()
                .replace(/\s+/g, "-");


        if (
            cleanName.length < 1 ||
            cleanName.length > 100
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Channel name must be between 1 and 100 characters."
            });
        }


        // ------------------------------------------
        // TOPIC VALIDATION
        // ------------------------------------------

        if (
            topic !== undefined &&
            topic.trim().length > 500
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Channel topic cannot be longer than 500 characters."
            });
        }


        // ------------------------------------------
        // CHANNEL TYPE VALIDATION
        // ------------------------------------------

        const allowedTypes = [
            "TEXT",
            "ANNOUNCEMENT"
        ];


        const cleanType =
            type === undefined
                ? "TEXT"
                : type
                    .trim()
                    .toUpperCase();


        if (
            !allowedTypes.includes(
                cleanType
            )
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Invalid channel type."
            });
        }


        // ------------------------------------------
        // RESTRICTED CHANNEL VALIDATION
        // ------------------------------------------

        if (
            isRestricted !== undefined &&
            typeof isRestricted !== "boolean"
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Restricted channel setting must be true or false."
            });
        }


        // ------------------------------------------
        // SLOWMODE VALIDATION
        // ------------------------------------------

        if (
            slowmodeSeconds !== undefined &&
            (
                !Number.isInteger(
                    slowmodeSeconds
                ) ||
                slowmodeSeconds < 0 ||
                slowmodeSeconds > 21600
            )
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Slowmode must be between 0 and 21600 seconds."
            });
        }


        // ------------------------------------------
        // CHECK SERVER
        // ------------------------------------------

        const server =
            await prisma.server.findUnique({
                where: {
                    id: serverId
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
        // CATEGORY VALIDATION
        // ------------------------------------------

        let cleanCategoryId = null;


        if (
            categoryId !== undefined &&
            categoryId !== null &&
            String(categoryId).trim() !== ""
        ) {
            cleanCategoryId =
                String(
                    categoryId
                ).trim();


            const category =
                await prisma.channelCategory.findFirst({
                    where: {
                        id:
                            cleanCategoryId,

                        serverId
                    }
                });


            if (!category) {
                return res.status(400).json({
                    success: false,
                    message:
                        "The selected category does not belong to this server."
                });
            }
        }


        // ------------------------------------------
        // DUPLICATE CHANNEL CHECK
        // ------------------------------------------

        const existingChannel =
            await prisma.channel.findUnique({
                where: {
                    serverId_name: {
                        serverId,
                        name:
                            cleanName
                    }
                }
            });


        if (existingChannel) {
            return res.status(409).json({
                success: false,
                message:
                    "A channel with this name already exists in the server."
            });
        }


        // ------------------------------------------
        // GET NEXT POSITION
        // ------------------------------------------

        const lastChannel =
            await prisma.channel.findFirst({
                where: {
                    serverId
                },

                orderBy: {
                    position:
                        "desc"
                }
            });


        const nextPosition =
            lastChannel
                ? lastChannel.position + 1
                : 0;


        // ------------------------------------------
        // CREATE CHANNEL
        // ------------------------------------------

        const channel =
            await prisma.channel.create({
                data: {
                    name:
                        cleanName,

                    topic:
                        topic === undefined ||
                        topic.trim() === ""
                            ? null
                            : topic.trim(),

                    type:
                        cleanType,

                    position:
                        nextPosition,

                    isRestricted:
                        isRestricted === true,

                    slowmodeSeconds:
                        slowmodeSeconds === undefined
                            ? 0
                            : slowmodeSeconds,

                    serverId,

                    categoryId:
                        cleanCategoryId
                },

                include: {
                    category:
                        true
                }
            });


        return res.status(201).json({
            success: true,
            message:
                "Channel created successfully.",
            channel
        });


    } catch (error) {

        console.error(
            "Create channel error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while creating the channel."
        });
    }
}


// ==================================================
// GET SERVER CHANNELS
// ==================================================

export async function getServerChannels(req, res) {
    try {

        const {
            serverId
        } = req.params;


        // ------------------------------------------
        // MEMBER + ROLES
        // ------------------------------------------

        const membership =
            await getServerMembership(
                serverId,
                req.user.id
            );


        if (!membership) {
            return res.status(403).json({
                success: false,
                message:
                    "You are not a member of this server."
            });
        }


        // ------------------------------------------
        // GET SERVER OWNER
        // ------------------------------------------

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


        // ------------------------------------------
        // LOAD CHANNELS + OVERRIDES
        // ------------------------------------------

        const channels =
            await prisma.channel.findMany({
                where: {
                    serverId
                },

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
                    category:
                        true,

                    rolePermissions: {
                        select: {
                            roleId:
                                true,

                            canView:
                                true
                        }
                    }
                }
            });


        // ------------------------------------------
        // FILTER CHANNELS
        // ------------------------------------------

        const visibleChannels =
            channels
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


        return res.status(200).json({
            success: true,
            channels:
                visibleChannels
        });


    } catch (error) {

        console.error(
            "Get channels error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while loading channels."
        });
    }
}


// ==================================================
// UPDATE CHANNEL
// ==================================================

export async function updateChannel(req, res) {
    try {

        const {
            channelId
        } = req.params;


        const {
            name,
            topic,
            type,
            categoryId,
            isRestricted,
            slowmodeSeconds
        } = req.body;


        const channel =
            await prisma.channel.findUnique({
                where: {
                    id:
                        channelId
                },

                include: {
                    server:
                        true
                }
            });


        if (!channel) {
            return res.status(404).json({
                success: false,
                message:
                    "Channel was not found."
            });
        }


        // ------------------------------------------
        // CHANNEL NAME
        // ------------------------------------------

        let cleanName;


        if (name !== undefined) {

            cleanName =
                name
                    .trim()
                    .toLowerCase()
                    .replace(
                        /\s+/g,
                        "-"
                    );


            if (
                cleanName.length < 1 ||
                cleanName.length > 100
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Channel name must be between 1 and 100 characters."
                });
            }


            const duplicateChannel =
                await prisma.channel.findFirst({
                    where: {
                        serverId:
                            channel.serverId,

                        name:
                            cleanName,

                        NOT: {
                            id:
                                channel.id
                        }
                    }
                });


            if (duplicateChannel) {
                return res.status(409).json({
                    success: false,
                    message:
                        "A channel with this name already exists in the server."
                });
            }
        }


        // ------------------------------------------
        // TOPIC
        // ------------------------------------------

        if (
            topic !== undefined &&
            topic.trim().length > 500
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Channel topic cannot be longer than 500 characters."
            });
        }


        // ------------------------------------------
        // CHANNEL TYPE
        // ------------------------------------------

        let cleanType;


        if (type !== undefined) {

            cleanType =
                type
                    .trim()
                    .toUpperCase();


            if (
                ![
                    "TEXT",
                    "ANNOUNCEMENT"
                ].includes(
                    cleanType
                )
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid channel type."
                });
            }
        }


        // ------------------------------------------
        // CATEGORY
        // ------------------------------------------

        let cleanCategoryId;


        if (
            categoryId !== undefined
        ) {

            if (
                categoryId === null ||
                String(
                    categoryId
                ).trim() === ""
            ) {
                cleanCategoryId =
                    null;

            } else {

                cleanCategoryId =
                    String(
                        categoryId
                    ).trim();


                const category =
                    await prisma.channelCategory.findFirst({
                        where: {
                            id:
                                cleanCategoryId,

                            serverId:
                                channel.serverId
                        }
                    });


                if (!category) {
                    return res.status(400).json({
                        success: false,
                        message:
                            "The selected category does not belong to this server."
                    });
                }
            }
        }


        // ------------------------------------------
        // RESTRICTED CHANNEL VALIDATION
        // ------------------------------------------

        if (
            isRestricted !== undefined &&
            typeof isRestricted !== "boolean"
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Restricted channel setting must be true or false."
            });
        }


        // ------------------------------------------
        // SLOWMODE VALIDATION
        // ------------------------------------------

        if (
            slowmodeSeconds !== undefined &&
            (
                !Number.isInteger(
                    slowmodeSeconds
                ) ||
                slowmodeSeconds < 0 ||
                slowmodeSeconds > 21600
            )
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Slowmode must be between 0 and 21600 seconds."
            });
        }


        // ------------------------------------------
        // UPDATE CHANNEL
        // ------------------------------------------

        const updatedChannel =
            await prisma.channel.update({
                where: {
                    id:
                        channelId
                },

                data: {

                    ...(name !== undefined && {
                        name:
                            cleanName
                    }),

                    ...(topic !== undefined && {
                        topic:
                            topic.trim() === ""
                                ? null
                                : topic.trim()
                    }),

                    ...(type !== undefined && {
                        type:
                            cleanType
                    }),

                    ...(categoryId !== undefined && {
                        categoryId:
                            cleanCategoryId
                    }),

                    ...(isRestricted !== undefined && {
                        isRestricted
                    }),

                    ...(slowmodeSeconds !== undefined && {
                        slowmodeSeconds
                    })
                },

                include: {
                    category:
                        true
                }
            });


        return res.status(200).json({
            success: true,
            message:
                "Channel updated successfully.",

            channel:
                updatedChannel
        });


    } catch (error) {

        console.error(
            "Update channel error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while updating the channel."
        });
    }
}


// ==================================================
// DELETE CHANNEL
// ==================================================

export async function deleteChannel(req, res) {
    try {

        const {
            channelId
        } = req.params;


        const channel =
            await prisma.channel.findUnique({
                where: {
                    id:
                        channelId
                },

                include: {
                    server:
                        true
                }
            });


        if (!channel) {
            return res.status(404).json({
                success: false,
                message:
                    "Channel was not found."
            });
        }


        // ------------------------------------------
        // KEEP AT LEAST ONE CHANNEL
        // ------------------------------------------

        const channelCount =
            await prisma.channel.count({
                where: {
                    serverId:
                        channel.serverId
                }
            });


        if (
            channelCount <= 1
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "A server must have at least one channel."
            });
        }


        await prisma.channel.delete({
            where: {
                id:
                    channelId
            }
        });


        return res.status(200).json({
            success: true,
            message:
                "Channel deleted successfully."
        });


    } catch (error) {

        console.error(
            "Delete channel error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while deleting the channel."
        });
    }
}
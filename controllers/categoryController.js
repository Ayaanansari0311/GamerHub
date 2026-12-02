import prisma from "../lib/prisma.js";


// ==================================================
// HELPERS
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


function cleanChannelForResponse(channel) {
    const {
        rolePermissions,
        ...cleanChannel
    } = channel;

    return cleanChannel;
}


// ==================================================
// CREATE CATEGORY
// ==================================================

export async function createChannelCategory(req, res) {
    try {

        const {
            serverId
        } = req.params;

        const {
            name
        } = req.body;


        if (
            !name ||
            !name.trim()
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Category name is required."
            });
        }


        const cleanName =
            name.trim();


        if (
            cleanName.length > 100
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Category name cannot be longer than 100 characters."
            });
        }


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


        const duplicate =
            await prisma.channelCategory.findFirst({
                where: {
                    serverId,

                    name: {
                        equals:
                            cleanName,

                        mode:
                            "insensitive"
                    }
                }
            });


        if (duplicate) {
            return res.status(409).json({
                success: false,
                message:
                    "A category with this name already exists in the server."
            });
        }


        const positionResult =
            await prisma.channelCategory.aggregate({
                where: {
                    serverId
                },

                _max: {
                    position:
                        true
                }
            });


        const nextPosition =
            positionResult._max.position === null
                ? 0
                : positionResult._max.position + 1;


        const category =
            await prisma.channelCategory.create({
                data: {
                    name:
                        cleanName,

                    position:
                        nextPosition,

                    serverId
                }
            });


        return res.status(201).json({
            success: true,
            message:
                "Category created successfully.",
            category
        });


    } catch (error) {

        console.error(
            "Create channel category error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while creating the category."
        });
    }
}


// ==================================================
// GET SERVER CATEGORIES
// ==================================================

export async function getServerCategories(req, res) {
    try {

        const {
            serverId
        } = req.params;


        // ------------------------------------------
        // CHECK MEMBERSHIP + GET USER ROLES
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
        // LOAD CATEGORIES + CHANNEL PERMISSIONS
        // ------------------------------------------

        const categories =
            await prisma.channelCategory.findMany({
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


        // ------------------------------------------
        // FILTER HIDDEN CHANNELS
        // ------------------------------------------

        const visibleCategories =
            categories.map(
                category => ({
                    ...category,

                    channels:
                        category.channels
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
                            )
                })
            );


        return res.status(200).json({
            success: true,
            categories:
                visibleCategories
        });


    } catch (error) {

        console.error(
            "Get server categories error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while loading categories."
        });
    }
}


// ==================================================
// UPDATE CATEGORY
// ==================================================

export async function updateChannelCategory(req, res) {
    try {

        const {
            serverId,
            categoryId
        } = req.params;

        const {
            name
        } = req.body;


        const category =
            await prisma.channelCategory.findFirst({
                where: {
                    id:
                        categoryId,

                    serverId
                }
            });


        if (!category) {
            return res.status(404).json({
                success: false,
                message:
                    "Category was not found in this server."
            });
        }


        if (
            !name ||
            !name.trim()
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Category name is required."
            });
        }


        const cleanName =
            name.trim();


        if (
            cleanName.length > 100
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Category name cannot be longer than 100 characters."
            });
        }


        const duplicate =
            await prisma.channelCategory.findFirst({
                where: {
                    serverId,

                    name: {
                        equals:
                            cleanName,

                        mode:
                            "insensitive"
                    },

                    NOT: {
                        id:
                            categoryId
                    }
                }
            });


        if (duplicate) {
            return res.status(409).json({
                success: false,
                message:
                    "A category with this name already exists in the server."
            });
        }


        const updatedCategory =
            await prisma.channelCategory.update({
                where: {
                    id:
                        categoryId
                },

                data: {
                    name:
                        cleanName
                }
            });


        return res.status(200).json({
            success: true,
            message:
                "Category updated successfully.",
            category:
                updatedCategory
        });


    } catch (error) {

        console.error(
            "Update channel category error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while updating the category."
        });
    }
}


// ==================================================
// DELETE CATEGORY
// ==================================================

export async function deleteChannelCategory(req, res) {
    try {

        const {
            serverId,
            categoryId
        } = req.params;


        const category =
            await prisma.channelCategory.findFirst({
                where: {
                    id:
                        categoryId,

                    serverId
                }
            });


        if (!category) {
            return res.status(404).json({
                success: false,
                message:
                    "Category was not found in this server."
            });
        }


        await prisma.channelCategory.delete({
            where: {
                id:
                    categoryId
            }
        });


        return res.status(200).json({
            success: true,
            message:
                "Category deleted successfully."
        });


    } catch (error) {

        console.error(
            "Delete channel category error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while deleting the category."
        });
    }
}
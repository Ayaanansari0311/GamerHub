import prisma from "../lib/prisma.js";


// ==================================================
// GET CHANNEL ROLE PERMISSIONS
// ==================================================

export async function getChannelRolePermissions(req, res) {
    try {
        const { channelId } = req.params;

        const channel =
            await prisma.channel.findUnique({
                where: {
                    id: channelId
                },
                select: {
                    id: true,
                    serverId: true
                }
            });


        if (!channel) {
            return res.status(404).json({
                success: false,
                message:
                    "Channel was not found."
            });
        }


        const membership =
            await prisma.serverMember.findUnique({
                where: {
                    serverId_userId: {
                        serverId:
                            channel.serverId,
                        userId:
                            req.user.id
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


        const roles =
            await prisma.role.findMany({
                where: {
                    serverId:
                        channel.serverId
                },

                orderBy: [
                    {
                        position: "desc"
                    },
                    {
                        createdAt: "asc"
                    }
                ],

                select: {
                    id: true,
                    name: true,
                    permissions: true,
                    isDefault: true
                }
            });


        const savedPermissions =
            await prisma.channelRolePermission.findMany({
                where: {
                    channelId
                }
            });


        const permissionMap =
            new Map(
                savedPermissions.map(
                    permission => [
                        permission.roleId,
                        permission
                    ]
                )
            );


        const rolePermissions =
            roles.map(
                role => {

                    const saved =
                        permissionMap.get(
                            role.id
                        );

                    return {
                        roleId:
                            role.id,

                        roleName:
                            role.name,

                        permissions:
                            role.permissions,

                        isDefault:
                            role.isDefault,

                        canView:
                            saved
                                ? saved.canView
                                : true,

                        hasOverride:
                            Boolean(saved)
                    };

                }
            );


        return res.status(200).json({
            success: true,
            channelId,
            rolePermissions
        });


    } catch (error) {

        console.error(
            "Get channel role permissions error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while loading channel permissions."
        });
    }
}


// ==================================================
// SET CHANNEL ROLE PERMISSION
// ==================================================

export async function setChannelRolePermission(req, res) {
    try {
        const {
            channelId,
            roleId
        } = req.params;

        const {
            canView
        } = req.body;


        if (typeof canView !== "boolean") {
            return res.status(400).json({
                success: false,
                message:
                    "canView must be true or false."
            });
        }


        const channel =
            await prisma.channel.findUnique({
                where: {
                    id: channelId
                },
                select: {
                    id: true,
                    serverId: true
                }
            });


        if (!channel) {
            return res.status(404).json({
                success: false,
                message:
                    "Channel was not found."
            });
        }


        const role =
            await prisma.role.findUnique({
                where: {
                    id: roleId
                },
                select: {
                    id: true,
                    serverId: true,
                    name: true,
                    permissions: true
                }
            });


        if (!role) {
            return res.status(404).json({
                success: false,
                message:
                    "Role was not found."
            });
        }


        if (
            role.serverId !==
            channel.serverId
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "The selected role does not belong to this channel's server."
            });
        }


        if (
            role.permissions.includes(
                "ADMINISTRATOR"
            ) &&
            canView === false
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Administrator roles cannot be denied access to a channel."
            });
        }


        const permission =
            await prisma.channelRolePermission.upsert({
                where: {
                    channelId_roleId: {
                        channelId,
                        roleId
                    }
                },

                update: {
                    canView
                },

                create: {
                    channelId,
                    roleId,
                    canView
                }
            });


        return res.status(200).json({
            success: true,
            message:
                "Channel permission updated successfully.",
            permission
        });


    } catch (error) {

        console.error(
            "Set channel role permission error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while updating channel permissions."
        });
    }
}


// ==================================================
// REMOVE CHANNEL ROLE OVERRIDE
// ==================================================

export async function removeChannelRolePermission(req, res) {
    try {
        const {
            channelId,
            roleId
        } = req.params;


        const permission =
            await prisma.channelRolePermission.findUnique({
                where: {
                    channelId_roleId: {
                        channelId,
                        roleId
                    }
                }
            });


        if (!permission) {
            return res.status(404).json({
                success: false,
                message:
                    "Channel permission override was not found."
            });
        }


        await prisma.channelRolePermission.delete({
            where: {
                id:
                    permission.id
            }
        });


        return res.status(200).json({
            success: true,
            message:
                "Channel permission override removed successfully."
        });


    } catch (error) {

        console.error(
            "Remove channel role permission error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while removing the channel permission."
        });
    }
}
import prisma from "../lib/prisma.js";


// ==================================================
// ALLOWED NOTIFICATION LEVELS
// ==================================================

const ALLOWED_NOTIFICATION_LEVELS = [
    "SERVER_DEFAULT",
    "ALL_MESSAGES",
    "MENTIONS_ONLY",
    "NOTHING"
];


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
// CHECK WHETHER MEMBER CAN VIEW CHANNEL
// ==================================================

function memberCanViewChannel({
    channel,
    membership,
    serverOwnerId,
    userId
}) {

    // Server owner always has access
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


    // Explicit Can View wins
    if (
        applicableOverrides.some(
            permission =>
                permission.canView === true
        )
    ) {
        return true;
    }


    // Otherwise explicit deny hides channel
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
// LOAD CHANNEL + CURRENT MEMBER
// ==================================================

async function getChannelAccessData(
    channelId,
    userId
) {

    const channel =
        await prisma.channel.findUnique({
            where: {
                id:
                    channelId
            },

            include: {
                server: {
                    select: {
                        id:
                            true,

                        ownerId:
                            true
                    }
                },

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


    if (!channel) {
        return {
            channel:
                null,

            membership:
                null
        };
    }


    const membership =
        await prisma.serverMember.findUnique({
            where: {
                serverId_userId: {
                    serverId:
                        channel.serverId,

                    userId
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


    return {
        channel,
        membership
    };
}


// ==================================================
// GET MY CHANNEL NOTIFICATION PREFERENCE
// ==================================================

export async function getChannelNotificationPreference(
    req,
    res
) {

    try {

        const {
            channelId
        } = req.params;


        // ------------------------------------------
        // LOAD CHANNEL + MEMBERSHIP
        // ------------------------------------------

        const {
            channel,
            membership
        } =
            await getChannelAccessData(
                channelId,
                req.user.id
            );


        if (!channel) {
            return res.status(404).json({
                success: false,
                message:
                    "Channel was not found."
            });
        }


        if (!membership) {
            return res.status(403).json({
                success: false,
                message:
                    "You are not a member of this server."
            });
        }


        // ------------------------------------------
        // CHECK CHANNEL VISIBILITY
        // ------------------------------------------

        const canView =
            memberCanViewChannel({
                channel,

                membership,

                serverOwnerId:
                    channel.server.ownerId,

                userId:
                    req.user.id
            });


        if (!canView) {
            return res.status(403).json({
                success: false,
                message:
                    "You do not have access to this channel."
            });
        }


        // ------------------------------------------
        // LOAD SAVED PREFERENCE
        // ------------------------------------------

        const preference =
            await prisma
                .channelNotificationPreference
                .findUnique({
                    where: {
                        memberId_channelId: {
                            memberId:
                                membership.id,

                            channelId:
                                channel.id
                        }
                    }
                });


        // ------------------------------------------
        // NO RECORD = SERVER DEFAULT
        // ------------------------------------------

        return res.status(200).json({
            success: true,

            preference: {
                channelId:
                    channel.id,

                memberId:
                    membership.id,

                level:
                    preference?.level ||
                    "SERVER_DEFAULT",

                hasOverride:
                    Boolean(preference)
            }
        });


    } catch (error) {

        console.error(
            "Get channel notification preference error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while loading the channel notification preference."
        });
    }
}


// ==================================================
// UPDATE MY CHANNEL NOTIFICATION PREFERENCE
// ==================================================

export async function updateChannelNotificationPreference(
    req,
    res
) {

    try {

        const {
            channelId
        } = req.params;


        const {
            level
        } = req.body;


        // ------------------------------------------
        // VALIDATE LEVEL
        // ------------------------------------------

        if (
            !level ||
            !ALLOWED_NOTIFICATION_LEVELS.includes(
                level
            )
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Invalid channel notification level."
            });
        }


        // ------------------------------------------
        // LOAD CHANNEL + MEMBERSHIP
        // ------------------------------------------

        const {
            channel,
            membership
        } =
            await getChannelAccessData(
                channelId,
                req.user.id
            );


        if (!channel) {
            return res.status(404).json({
                success: false,
                message:
                    "Channel was not found."
            });
        }


        if (!membership) {
            return res.status(403).json({
                success: false,
                message:
                    "You are not a member of this server."
            });
        }


        // ------------------------------------------
        // CHECK CHANNEL VISIBILITY
        // ------------------------------------------

        const canView =
            memberCanViewChannel({
                channel,

                membership,

                serverOwnerId:
                    channel.server.ownerId,

                userId:
                    req.user.id
            });


        if (!canView) {
            return res.status(403).json({
                success: false,
                message:
                    "You do not have access to this channel."
            });
        }


        // ------------------------------------------
        // SERVER DEFAULT
        //
        // We delete the custom row because
        // SERVER_DEFAULT means there is no override.
        // ------------------------------------------

        if (
            level ===
            "SERVER_DEFAULT"
        ) {

            await prisma
                .channelNotificationPreference
                .deleteMany({
                    where: {
                        memberId:
                            membership.id,

                        channelId:
                            channel.id
                    }
                });


            return res.status(200).json({
                success: true,
                message:
                    "Channel notification preference reset to server default.",

                preference: {
                    channelId:
                        channel.id,

                    memberId:
                        membership.id,

                    level:
                        "SERVER_DEFAULT",

                    hasOverride:
                        false
                }
            });
        }


        // ------------------------------------------
        // CREATE OR UPDATE CUSTOM PREFERENCE
        // ------------------------------------------

        const preference =
            await prisma
                .channelNotificationPreference
                .upsert({
                    where: {
                        memberId_channelId: {
                            memberId:
                                membership.id,

                            channelId:
                                channel.id
                        }
                    },

                    update: {
                        level
                    },

                    create: {
                        memberId:
                            membership.id,

                        channelId:
                            channel.id,

                        level
                    }
                });


        return res.status(200).json({
            success: true,
            message:
                "Channel notification preference updated successfully.",

            preference: {
                channelId:
                    preference.channelId,

                memberId:
                    preference.memberId,

                level:
                    preference.level,

                hasOverride:
                    true
            }
        });


    } catch (error) {

        console.error(
            "Update channel notification preference error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while updating the channel notification preference."
        });
    }
}
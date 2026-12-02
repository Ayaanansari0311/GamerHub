import crypto from "crypto";
import prisma from "../lib/prisma.js";
import { recordEncounter } from "./socialController.js";
import { createNotification } from "../lib/notifications.js";


function generateInviteCode() {

    const characters =
        "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    const bytes =
        crypto.randomBytes(10);

    let code = "";

    for (let i = 0; i < 10; i++) {

        code +=
            characters[
                bytes[i] %
                characters.length
            ];

    }

    return code;
}


// ==================================================
// CREATE SERVER INVITE
// ==================================================

export async function createServerInvite(req, res) {

    try {

        const { serverId } =
            req.params;


        const server =
            await prisma.server.findUnique({

                where: {
                    id: serverId
                },

                select: {
                    id: true,
                    name: true
                }

            });


        if (!server) {

            return res.status(404).json({

                success: false,
                message:
                    "Server was not found."

            });

        }


        let code = null;


        for (
            let attempt = 0;
            attempt < 5;
            attempt++
        ) {

            const generatedCode =
                generateInviteCode();


            const existingInvite =
                await prisma.serverInvite.findUnique({

                    where: {
                        code: generatedCode
                    }

                });


            if (!existingInvite) {

                code =
                    generatedCode;

                break;

            }

        }


        if (!code) {

            return res.status(500).json({

                success: false,
                message:
                    "Could not generate an invite code."

            });

        }


        const invite =
            await prisma.serverInvite.create({

                data: {

                    code,

                    serverId,

                    createdById:
                        req.user.id

                }

            });


        return res.status(201).json({

            success: true,

            message:
                "Server invite created successfully.",

            invite: {

                id:
                    invite.id,

                code:
                    invite.code,

                serverId:
                    server.id,

                serverName:
                    server.name,

                createdAt:
                    invite.createdAt

            }

        });


    } catch (error) {

        console.error(
            "Create server invite error:",
            error
        );


        return res.status(500).json({

            success: false,

            message:
                "Something went wrong while creating the invite."

        });

    }

}


// ==================================================
// GET INVITE DETAILS
// ==================================================

export async function getInviteByCode(req, res) {

    try {

        const code =
            String(
                req.params.code || ""
            )
                .trim()
                .toUpperCase();


        const invite =
            await prisma.serverInvite.findUnique({

                where: {
                    code
                },

                include: {

                    server: {

                        select: {

                            id: true,
                            name: true,
                            description: true,
                            iconUrl: true,

                            _count: {

                                select: {
                                    members: true
                                }

                            }

                        }

                    }

                }

            });


        if (!invite) {

            return res.status(404).json({

                success: false,
                message:
                    "This invite is invalid."

            });

        }


        const existingMembership =
            await prisma.serverMember.findUnique({

                where: {

                    serverId_userId: {

                        serverId:
                            invite.serverId,

                        userId:
                            req.user.id

                    }

                }

            });


        return res.status(200).json({

            success: true,

            invite: {

                code:
                    invite.code,

                createdAt:
                    invite.createdAt,

                server:
                    invite.server,

                alreadyMember:
                    Boolean(
                        existingMembership
                    )

            }

        });


    } catch (error) {

        console.error(
            "Get invite error:",
            error
        );


        return res.status(500).json({

            success: false,

            message:
                "Something went wrong while loading the invite."

        });

    }

}


// ==================================================
// JOIN SERVER USING INVITE
// ==================================================

export async function joinServerByInvite(req, res) {

    try {

        const code =
            String(
                req.params.code || ""
            )
                .trim()
                .toUpperCase();


        const invite =
            await prisma.serverInvite.findUnique({

                where: {
                    code
                },

                include: {

                    server: {

                        select: {

                            id: true,
                            name: true

                        }

                    }

                }

            });


        if (!invite) {

            return res.status(404).json({

                success: false,

                message:
                    "This invite is invalid."

            });

        }


        const existingMembership =
            await prisma.serverMember.findUnique({

                where: {

                    serverId_userId: {

                        serverId:
                            invite.serverId,

                        userId:
                            req.user.id

                    }

                }

            });


        if (existingMembership) {

            return res.status(409).json({

                success: false,

                message:
                    "You are already a member of this server."

            });

        }


        const defaultRole =
            await prisma.role.findFirst({

                where: {

                    serverId:
                        invite.serverId,

                    isDefault:
                        true

                }

            });


        if (!defaultRole) {

            return res.status(500).json({

                success: false,

                message:
                    "This server does not have a default Member role."

            });

        }


        await prisma.$transaction(

            async (tx) => {

                const membership =
                    await tx.serverMember.create({

                        data: {

                            serverId:
                                invite.serverId,

                            userId:
                                req.user.id

                        }

                    });


                await tx.serverMemberRole.create({

                    data: {

                        memberId:
                            membership.id,

                        roleId:
                            defaultRole.id

                    }

                });

            }

        );


        try {
            await prisma.userActivity.create({
                data: {
                    userId: req.user.id,
                    type: "JOINED_SERVER",
                    entityType: "SERVER",
                    entityId: invite.serverId
                }
            });
        } catch (activityError) {
            console.error("Join activity log failed:", activityError.message);
        }

        if (invite.createdById && invite.createdById !== req.user.id) {
            await createNotification({
                recipientId: invite.createdById,
                actorId: req.user.id,
                type: "SERVER_INVITE_USED",
                title: `${req.user.displayName || req.user.username} joined ${invite.server.name} via your invite`,
                body: `Invite code ${invite.code} was used.`,
                entityType: "SERVER",
                entityId: invite.serverId
            });
        }

        try {
            const existingMembers = await prisma.serverMember.findMany({
                where: {
                    serverId: invite.serverId,
                    NOT: {
                        userId: req.user.id
                    }
                },
                select: {
                    userId: true
                },
                take: 50
            });

            for (const member of existingMembers) {
                await recordEncounter({
                    observerId: req.user.id,
                    metId: member.userId,
                    reason: "SERVER",
                    serverId: invite.serverId
                });

                await recordEncounter({
                    observerId: member.userId,
                    metId: req.user.id,
                    reason: "SERVER",
                    serverId: invite.serverId
                });
            }
        } catch (encounterError) {
            console.error("Join encounter log failed:", encounterError.message);
        }


        return res.status(200).json({

            success: true,

            message:
                "You joined the server successfully.",

            server: {

                id:
                    invite.server.id,

                name:
                    invite.server.name

            }

        });


    } catch (error) {

        console.error(
            "Join server invite error:",
            error
        );


        return res.status(500).json({

            success: false,

            message:
                "Something went wrong while joining the server."

        });

    }

}
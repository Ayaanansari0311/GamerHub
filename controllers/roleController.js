import prisma from "../lib/prisma.js";
import { createNotification } from "../lib/notifications.js";


// ==================================================
// ALLOWED MODULE 3 PERMISSIONS
// ==================================================

const ALLOWED_PERMISSIONS = [
    "ADMINISTRATOR",
    "MANAGE_SERVER",
    "MANAGE_CHANNELS",
    "MANAGE_ROLES",
    "MANAGE_MESSAGES",
    "PIN_MESSAGES"
];


// ==================================================
// CREATE ROLE
// POST /api/roles/server/:serverId
// ==================================================

export const createRole = async (req, res) => {
    try {
        const { serverId } = req.params;

        const {
            name,
            permissions = []
        } = req.body;


        // ------------------------------------------
        // Validate role name
        // ------------------------------------------

        if (
            !name ||
            typeof name !== "string" ||
            name.trim().length < 1 ||
            name.trim().length > 50
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Role name must be between 1 and 50 characters."
            });
        }


        // ------------------------------------------
        // Validate permissions
        // ------------------------------------------

        if (!Array.isArray(permissions)) {
            return res.status(400).json({
                success: false,
                message:
                    "Permissions must be an array."
            });
        }

        const uniquePermissions = [
            ...new Set(permissions)
        ];

        const invalidPermissions =
            uniquePermissions.filter(
                (permission) =>
                    !ALLOWED_PERMISSIONS.includes(permission)
            );

        if (invalidPermissions.length > 0) {
            return res.status(400).json({
                success: false,
                message:
                    "One or more permissions are invalid."
            });
        }


        // ------------------------------------------
        // Check server
        // ------------------------------------------

        const server = await prisma.server.findUnique({
            where: {
                id: serverId
            }
        });

        if (!server) {
            return res.status(404).json({
                success: false,
                message: "Server not found."
            });
        }


        // ------------------------------------------
        // Prevent permission escalation
        // ------------------------------------------

        if (server.ownerId !== req.user.id) {

            const actorPermissions = new Set();

            for (
                const assignment
                of req.serverMembership?.roleAssignments || []
            ) {
                for (
                    const permission
                    of assignment.role.permissions
                ) {
                    actorPermissions.add(permission);
                }
            }


            // Only the server owner can create
            // an Administrator role
            if (
                uniquePermissions.includes(
                    "ADMINISTRATOR"
                )
            ) {
                return res.status(403).json({
                    success: false,
                    message:
                        "Only the server owner can create an Administrator role."
                });
            }


            // A member cannot give a permission
            // that they do not already have
            if (
                !actorPermissions.has(
                    "ADMINISTRATOR"
                )
            ) {

                const permissionsUserCannotGrant =
                    uniquePermissions.filter(
                        (permission) =>
                            !actorPermissions.has(
                                permission
                            )
                    );

                if (
                    permissionsUserCannotGrant.length > 0
                ) {
                    return res.status(403).json({
                        success: false,
                        message:
                            "You cannot grant permissions that you do not have."
                    });
                }
            }
        }


        // ------------------------------------------
        // Prevent duplicate role names
        // ------------------------------------------

        const existingRole =
            await prisma.role.findUnique({
                where: {
                    serverId_name: {
                        serverId: serverId,
                        name: name.trim()
                    }
                }
            });

        if (existingRole) {
            return res.status(409).json({
                success: false,
                message:
                    "A role with this name already exists."
            });
        }


        // ------------------------------------------
        // Calculate role position
        // ------------------------------------------

        const highestRole =
            await prisma.role.findFirst({
                where: {
                    serverId: serverId
                },

                orderBy: {
                    position: "desc"
                }
            });

        const nextPosition =
            highestRole
                ? highestRole.position + 1
                : 0;


        // ------------------------------------------
        // Create role
        // ------------------------------------------

        const role = await prisma.role.create({
            data: {
                name: name.trim(),

                permissions:
                    uniquePermissions,

                position:
                    nextPosition,

                serverId:
                    serverId
            }
        });


        return res.status(201).json({
            success: true,
            message:
                "Role created successfully.",
            role: role
        });

    } catch (error) {

        console.error(
            "CREATE ROLE ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while creating the role."
        });
    }
};


// ==================================================
// GET SERVER ROLES
// GET /api/roles/server/:serverId
// ==================================================

export const getServerRoles = async (req, res) => {
    try {
        const { serverId } = req.params;


        // ------------------------------------------
        // User must be a member of the server
        // ------------------------------------------

        const membership =
            await prisma.serverMember.findUnique({
                where: {
                    serverId_userId: {
                        serverId: serverId,
                        userId: req.user.id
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
        // Get roles
        // ------------------------------------------

        const roles =
            await prisma.role.findMany({
                where: {
                    serverId: serverId
                },

                orderBy: [
                    {
                        position: "desc"
                    },
                    {
                        createdAt: "asc"
                    }
                ],

                include: {
                    _count: {
                        select: {
                            memberAssignments: true
                        }
                    }
                }
            });


        return res.json({
            success: true,
            roles: roles
        });

    } catch (error) {

        console.error(
            "GET SERVER ROLES ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while loading server roles."
        });
    }
};

// ==================================================
// UPDATE ROLE
// PUT /api/roles/:roleId
// ==================================================

export const updateRole = async (req, res) => {
    try {
        const { roleId } = req.params;

        const {
            name,
            permissions
        } = req.body;


        // ------------------------------------------
        // Find role and its server
        // ------------------------------------------

        const role = await prisma.role.findUnique({
            where: {
                id: roleId
            },

            include: {
                server: true
            }
        });

        if (!role) {
            return res.status(404).json({
                success: false,
                message: "Role not found."
            });
        }

        if (
    role.isDefault &&
    role.server.ownerId !== req.user.id
) {

    return res.status(403).json({
        success: false,
        message:
            "Only the server owner can edit the default Member role."
    });

}

        // ------------------------------------------
// Protect Administrator role
// ------------------------------------------

if (
    role.server.ownerId !== req.user.id &&
    role.permissions.includes("ADMINISTRATOR")
) {
    return res.status(403).json({
        success: false,
        message:
            "Only the server owner can edit an Administrator role."
    });
}

        const updateData = {};


        // ------------------------------------------
        // Validate role name
        // ------------------------------------------

        if (name !== undefined) {

            if (
                typeof name !== "string" ||
                name.trim().length < 1 ||
                name.trim().length > 50
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Role name must be between 1 and 50 characters."
                });
            }


            // Prevent duplicate role name

            const duplicateRole =
                await prisma.role.findFirst({
                    where: {
                        serverId: role.serverId,

                        name: name.trim(),

                        id: {
                            not: roleId
                        }
                    }
                });

            if (duplicateRole) {
                return res.status(409).json({
                    success: false,
                    message:
                        "A role with this name already exists."
                });
            }

            updateData.name = name.trim();
        }


        // ------------------------------------------
        // Validate permissions
        // ------------------------------------------

        if (permissions !== undefined) {

            if (!Array.isArray(permissions)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Permissions must be an array."
                });
            }

            const uniquePermissions = [
                ...new Set(permissions)
            ];

            const invalidPermissions =
                uniquePermissions.filter(
                    (permission) =>
                        !ALLOWED_PERMISSIONS.includes(
                            permission
                        )
                );

            if (invalidPermissions.length > 0) {
                return res.status(400).json({
                    success: false,
                    message:
                        "One or more permissions are invalid."
                });
            }


            // ------------------------------------------
            // Prevent permission escalation
            // ------------------------------------------

            if (
                role.server.ownerId !==
                req.user.id
            ) {

                const actorPermissions =
                    new Set();

                for (
                    const assignment
                    of req.serverMembership
                        ?.roleAssignments || []
                ) {
                    for (
                        const permission
                        of assignment.role.permissions
                    ) {
                        actorPermissions.add(
                            permission
                        );
                    }
                }


                // Only the server owner can add
                // ADMINISTRATOR to a role

                if (
                    uniquePermissions.includes(
                        "ADMINISTRATOR"
                    )
                ) {
                    return res.status(403).json({
                        success: false,
                        message:
                            "Only the server owner can add Administrator permission to a role."
                    });
                }


                // Non-owner cannot grant permissions
                // they do not already possess

                if (
                    !actorPermissions.has(
                        "ADMINISTRATOR"
                    )
                ) {

                    const
                        permissionsUserCannotGrant =
                            uniquePermissions.filter(
                                (permission) =>
                                    !actorPermissions.has(
                                        permission
                                    )
                            );

                    if (
                        permissionsUserCannotGrant
                            .length > 0
                    ) {
                        return res.status(403).json({
                            success: false,
                            message:
                                "You cannot grant permissions that you do not have."
                        });
                    }
                }
            }


            updateData.permissions =
                uniquePermissions;
        }


        // ------------------------------------------
        // Require something to update
        // ------------------------------------------

        if (
            Object.keys(updateData).length === 0
        ) {
            return res.status(400).json({
                success: false,
                message:
                    "Provide a role name or permissions to update."
            });
        }


        // ------------------------------------------
        // Update role
        // ------------------------------------------

        const updatedRole =
            await prisma.role.update({
                where: {
                    id: roleId
                },

                data: updateData
            });


        return res.json({
            success: true,
            message:
                "Role updated successfully.",
            role: updatedRole
        });

    } catch (error) {

        console.error(
            "UPDATE ROLE ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while updating the role."
        });
    }
};

// ==================================================
// DELETE ROLE
// DELETE /api/roles/:roleId
// ==================================================

export const deleteRole = async (req, res) => {
    try {
        const { roleId } = req.params;


        // ------------------------------------------
        // Find role and its server
        // ------------------------------------------

        const role = await prisma.role.findUnique({
            where: {
                id: roleId
            },

            include: {
                server: true
            }
        });

        if (!role) {
            return res.status(404).json({
                success: false,
                message: "Role not found."
            });
        }


        // ------------------------------------------
        // Protect default role
        // ------------------------------------------

        if (role.isDefault) {
            return res.status(400).json({
                success: false,
                message:
                    "Default server roles cannot be deleted."
            });
        }


        // ------------------------------------------
        // Prevent unauthorized powerful-role deletion
        // ------------------------------------------

        if (
            role.server.ownerId !==
            req.user.id
        ) {

            const actorPermissions =
                new Set();

            for (
                const assignment
                of req.serverMembership
                    ?.roleAssignments || []
            ) {
                for (
                    const permission
                    of assignment.role.permissions
                ) {
                    actorPermissions.add(
                        permission
                    );
                }
            }


            // Only server owner can delete
            // a role containing ADMINISTRATOR

            if (
                role.permissions.includes(
                    "ADMINISTRATOR"
                )
            ) {
                return res.status(403).json({
                    success: false,
                    message:
                        "Only the server owner can delete an Administrator role."
                });
            }


            // Non-owner cannot delete a role
            // containing permissions they do not have

            if (
                !actorPermissions.has(
                    "ADMINISTRATOR"
                )
            ) {

                const permissionsUserCannotManage =
                    role.permissions.filter(
                        (permission) =>
                            !actorPermissions.has(
                                permission
                            )
                    );

                if (
                    permissionsUserCannotManage.length > 0
                ) {
                    return res.status(403).json({
                        success: false,
                        message:
                            "You cannot delete a role containing permissions that you do not have."
                    });
                }
            }
        }


        // ------------------------------------------
        // Delete role
        // ------------------------------------------

        await prisma.role.delete({
            where: {
                id: roleId
            }
        });


        return res.json({
            success: true,
            message: "Role deleted successfully."
        });

    } catch (error) {

        console.error(
            "DELETE ROLE ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while deleting the role."
        });
    }
};

// ==================================================
// ASSIGN ROLE TO SERVER MEMBER
// POST /api/roles/:roleId/members/:memberId
// ==================================================

export const assignRoleToMember = async (req, res) => {
    try {
        const { roleId, memberId } = req.params;


        // ------------------------------------------
        // Find role and its server
        // ------------------------------------------

        const role = await prisma.role.findUnique({
            where: {
                id: roleId
            },

            include: {
                server: true
            }
        });

        if (!role) {
            return res.status(404).json({
                success: false,
                message: "Role not found."
            });
        }


        // ------------------------------------------
        // Find server member
        // ------------------------------------------

        const member =
            await prisma.serverMember.findUnique({
                where: {
                    id: memberId
                }
            });

        if (!member) {
            return res.status(404).json({
                success: false,
                message: "Server member not found."
            });
        }


        // ------------------------------------------
        // Role and member must belong
        // to the same server
        // ------------------------------------------

        if (member.serverId !== role.serverId) {
            return res.status(400).json({
                success: false,
                message:
                    "This role and member belong to different servers."
            });
        }


        // ------------------------------------------
        // Prevent permission escalation
        // ------------------------------------------

        if (
            role.server.ownerId !==
            req.user.id
        ) {

            const actorPermissions =
                new Set();

            for (
                const assignment
                of req.serverMembership
                    ?.roleAssignments || []
            ) {
                for (
                    const permission
                    of assignment.role.permissions
                ) {
                    actorPermissions.add(
                        permission
                    );
                }
            }


            // Only server owner can assign
            // a role containing ADMINISTRATOR

            if (
                role.permissions.includes(
                    "ADMINISTRATOR"
                )
            ) {
                return res.status(403).json({
                    success: false,
                    message:
                        "Only the server owner can assign an Administrator role."
                });
            }


            // A non-owner cannot assign a role
            // containing permissions they do not have

            if (
                !actorPermissions.has(
                    "ADMINISTRATOR"
                )
            ) {

                const
                    permissionsUserCannotGrant =
                        role.permissions.filter(
                            (permission) =>
                                !actorPermissions.has(
                                    permission
                                )
                        );

                if (
                    permissionsUserCannotGrant
                        .length > 0
                ) {
                    return res.status(403).json({
                        success: false,
                        message:
                            "You cannot assign a role containing permissions that you do not have."
                    });
                }
            }
        }


        // ------------------------------------------
        // Prevent duplicate role assignment
        // ------------------------------------------

        const existingAssignment =
            await prisma.serverMemberRole.findUnique({
                where: {
                    memberId_roleId: {
                        memberId: memberId,
                        roleId: roleId
                    }
                }
            });

        if (existingAssignment) {
            return res.status(409).json({
                success: false,
                message:
                    "This member already has this role."
            });
        }


        // ------------------------------------------
        // Assign role
        // ------------------------------------------

        const assignment =
            await prisma.serverMemberRole.create({
                data: {
                    memberId: memberId,
                    roleId: roleId
                },

                include: {
                    role: true,

                    member: {
                        include: {
                            user: {
                                select: {
                                    id: true,
                                    username: true,
                                    displayName: true,
                                    avatarUrl: true
                                }
                            }
                        }
                    }
                }
            });


        await createNotification({
            recipientId: assignment.member.userId,
            actorId: req.user.id,
            type: "ROLE_ASSIGNED",
            title: `You were given the ${role.name} role`,
            body: `A moderator assigned you the ${role.name} role.`,
            entityType: "ROLE",
            entityId: role.id
        });


        return res.status(201).json({
            success: true,
            message:
                "Role assigned successfully.",
            assignment: assignment
        });

    } catch (error) {

        console.error(
            "ASSIGN ROLE ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while assigning the role."
        });
    }
};

// ==================================================
// REMOVE ROLE FROM SERVER MEMBER
// DELETE /api/roles/:roleId/members/:memberId
// ==================================================

export const removeRoleFromMember = async (req, res) => {
    try {
        const { roleId, memberId } = req.params;


        // ------------------------------------------
        // Find role and its server
        // ------------------------------------------

        const role = await prisma.role.findUnique({
            where: {
                id: roleId
            },

            include: {
                server: true
            }
        });

        if (!role) {
            return res.status(404).json({
                success: false,
                message: "Role not found."
            });
        }


        // ------------------------------------------
        // Protect default Member role
        // ------------------------------------------

        if (role.isDefault) {
            return res.status(400).json({
                success: false,
                message:
                    "The default Member role cannot be removed from a member."
            });
        }


        // ------------------------------------------
        // Prevent unauthorized powerful-role removal
        // ------------------------------------------

        if (
            role.server.ownerId !==
            req.user.id
        ) {

            const actorPermissions =
                new Set();

            for (
                const assignment
                of req.serverMembership
                    ?.roleAssignments || []
            ) {
                for (
                    const permission
                    of assignment.role.permissions
                ) {
                    actorPermissions.add(
                        permission
                    );
                }
            }


            // Only server owner can remove
            // an Administrator role

            if (
                role.permissions.includes(
                    "ADMINISTRATOR"
                )
            ) {
                return res.status(403).json({
                    success: false,
                    message:
                        "Only the server owner can remove an Administrator role."
                });
            }


            // A non-owner cannot manage a role
            // containing permissions they do not have

            if (
                !actorPermissions.has(
                    "ADMINISTRATOR"
                )
            ) {

                const permissionsUserCannotManage =
                    role.permissions.filter(
                        (permission) =>
                            !actorPermissions.has(
                                permission
                            )
                    );

                if (
                    permissionsUserCannotManage.length > 0
                ) {
                    return res.status(403).json({
                        success: false,
                        message:
                            "You cannot remove a role containing permissions that you do not have."
                    });
                }
            }
        }


        // ------------------------------------------
        // Find assignment
        // ------------------------------------------

        const assignment =
            await prisma.serverMemberRole.findUnique({
                where: {
                    memberId_roleId: {
                        memberId: memberId,
                        roleId: roleId
                    }
                }
            });

        if (!assignment) {
            return res.status(404).json({
                success: false,
                message:
                    "This member does not have this role."
            });
        }


        // ------------------------------------------
        // Remove assignment
        // ------------------------------------------

        await prisma.serverMemberRole.delete({
            where: {
                id: assignment.id
            }
        });


        return res.json({
            success: true,
            message:
                "Role removed from member successfully."
        });

    } catch (error) {

        console.error(
            "REMOVE ROLE FROM MEMBER ERROR:",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while removing the role."
        });
    }
};
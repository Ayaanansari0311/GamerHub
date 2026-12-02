import bcrypt from "bcryptjs";
import prisma from "../lib/prisma.js";

export async function getMyProfile(req, res) {
    try {
        return res.status(200).json({
            success: true,
            user: req.user
        });

    } catch (error) {
        console.error("Get profile error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading your profile."
        });
    }
}

export async function updateMyProfile(req, res) {
    try {
        const {
            displayName,
            bio,
            avatarUrl
        } = req.body;

        if (displayName !== undefined) {
            const cleanDisplayName = displayName.trim();

            if (cleanDisplayName.length < 1 || cleanDisplayName.length > 50) {
                return res.status(400).json({
                    success: false,
                    message: "Display name must be between 1 and 50 characters."
                });
            }
        }

        if (bio !== undefined && bio.length > 500) {
            return res.status(400).json({
                success: false,
                message: "Bio cannot be longer than 500 characters."
            });
        }

        if (avatarUrl !== undefined && avatarUrl.length > 2048) {
            return res.status(400).json({
                success: false,
                message: "Avatar URL is too long."
            });
        }

        const updatedUser = await prisma.user.update({
            where: {
                id: req.user.id
            },
            data: {
                ...(displayName !== undefined && {
                    displayName: displayName.trim()
                }),

                ...(bio !== undefined && {
                    bio: bio.trim()
                }),

                ...(avatarUrl !== undefined && {
                    avatarUrl: avatarUrl.trim()
                })
            },
            select: {
                id: true,
                username: true,
                email: true,
                displayName: true,
                bio: true,
                avatarUrl: true,
                accountStatus: true,
                lastLoginAt: true,
                createdAt: true,
                updatedAt: true
            }
        });

        return res.status(200).json({
            success: true,
            message: "Profile updated successfully.",
            user: updatedUser
        });

    } catch (error) {
        console.error("Update profile error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating your profile."
        });
    }
}

export async function changePassword(req, res) {
    try {
        const {
            currentPassword,
            newPassword
        } = req.body;

        if (!currentPassword || !newPassword) {
            return res.status(400).json({
                success: false,
                message: "Current password and new password are required."
            });
        }

        if (newPassword.length < 8) {
            return res.status(400).json({
                success: false,
                message: "New password must be at least 8 characters long."
            });
        }

        if (currentPassword === newPassword) {
            return res.status(400).json({
                success: false,
                message: "New password must be different from your current password."
            });
        }

        const user = await prisma.user.findUnique({
            where: {
                id: req.user.id
            }
        });

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User account was not found."
            });
        }

        const currentPasswordMatches = await bcrypt.compare(
            currentPassword,
            user.passwordHash
        );

        if (!currentPasswordMatches) {
            return res.status(401).json({
                success: false,
                message: "Current password is incorrect."
            });
        }

        const newPasswordHash = await bcrypt.hash(
            newPassword,
            12
        );

        await prisma.user.update({
            where: {
                id: req.user.id
            },
            data: {
                passwordHash: newPasswordHash
            }
        });

        return res.status(200).json({
            success: true,
            message: "Password changed successfully."
        });

    } catch (error) {
        console.error("Change password error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while changing your password."
        });
    }
}

export async function deactivateMyAccount(req, res) {
    try {
        const {
            password
        } = req.body;

        if (!password) {
            return res.status(400).json({
                success: false,
                message: "Password is required to deactivate your account."
            });
        }

        const user = await prisma.user.findUnique({
            where: {
                id: req.user.id
            }
        });

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User account was not found."
            });
        }

        const passwordMatches = await bcrypt.compare(
            password,
            user.passwordHash
        );

        if (!passwordMatches) {
            return res.status(401).json({
                success: false,
                message: "Password is incorrect."
            });
        }

        await prisma.user.update({
            where: {
                id: req.user.id
            },
            data: {
                accountStatus: "DEACTIVATED"
            }
        });

        return res.status(200).json({
            success: true,
            message: "Account deactivated successfully."
        });

    } catch (error) {
        console.error("Deactivate account error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deactivating your account."
        });
    }
}
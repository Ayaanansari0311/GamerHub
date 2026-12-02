import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import os from "node:os";

import prisma from "../lib/prisma.js";


/*
    Find this machine's LAN address so reset links work on
    EVERY device in the network, no matter which device
    requested them (laptop request -> phone can still open it).

    Prefers real Wi-Fi adapters and skips virtual ones
    (VMware, VirtualBox, Bluetooth, WSL, Docker).
*/

function getLanIp() {
    const interfaces = os.networkInterfaces();
    const candidates = [];

    for (const [name, addresses] of Object.entries(interfaces)) {
        for (const address of addresses || []) {
            if (address.family !== "IPv4" || address.internal) {
                continue;
            }

            candidates.push({
                name,
                address: address.address
            });
        }
    }

    if (candidates.length === 0) {
        return null;
    }

    const isVirtual = (name) =>
        /virtual|vmware|vbox|bluetooth|wsl|docker|vethernet|loopback/i.test(
            name
        );

    const physical = candidates.filter(
        (candidate) => !isVirtual(candidate.name)
    );

    const pool = physical.length > 0 ? physical : candidates;

    const wifi = pool.find((candidate) =>
        /wi-?fi|wlan/i.test(candidate.name)
    );

    return (wifi || pool[0]).address;
}

import {
    sendPasswordResetEmail
} from "../lib/mailer.js";


function createToken(userId) {
    return jwt.sign(
        {
            userId: userId
        },
        process.env.JWT_SECRET,
        {
            expiresIn: "7d"
        }
    );
}


/* =====================================================
   REGISTER
===================================================== */

export async function registerUser(req, res) {
    try {

        const {
            username,
            email,
            password,
            displayName
        } = req.body;


        if (!username || !email || !password) {

            return res.status(400).json({
                success: false,
                message:
                    "Username, email and password are required."
            });

        }


        const cleanUsername =
            username
                .trim()
                .toLowerCase();


        const cleanEmail =
            email
                .trim()
                .toLowerCase();


        if (
            cleanUsername.length < 3 ||
            cleanUsername.length > 30
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "Username must be between 3 and 30 characters."
            });

        }


        const usernamePattern =
            /^[a-z0-9_]+$/;


        if (
            !usernamePattern.test(
                cleanUsername
            )
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "Username can contain only letters, numbers and underscores."
            });

        }


        const emailPattern =
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


        if (
            !emailPattern.test(
                cleanEmail
            )
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "Please enter a valid email address."
            });

        }


        if (password.length < 8) {

            return res.status(400).json({
                success: false,
                message:
                    "Password must be at least 8 characters long."
            });

        }


        const existingUsername =
            await prisma.user.findUnique({
                where: {
                    username:
                        cleanUsername
                }
            });


        if (existingUsername) {

            return res.status(409).json({
                success: false,
                message:
                    "Username is already taken."
            });

        }


        const existingEmail =
            await prisma.user.findUnique({
                where: {
                    email:
                        cleanEmail
                }
            });


        if (existingEmail) {

            return res.status(409).json({
                success: false,
                message:
                    "An account with this email already exists."
            });

        }


        const passwordHash =
            await bcrypt.hash(
                password,
                12
            );


        const user =
            await prisma.user.create({

                data: {
                    username:
                        cleanUsername,

                    email:
                        cleanEmail,

                    passwordHash:
                        passwordHash,

                    displayName:
                        displayName?.trim() ||
                        cleanUsername
                },

                select: {
                    id: true,
                    username: true,
                    email: true,
                    displayName: true,
                    bio: true,
                    avatarUrl: true,
                    accountStatus: true,
                    createdAt: true
                }

            });


        const token =
            createToken(
                user.id
            );


        return res.status(201).json({
            success: true,
            message:
                "Account created successfully.",
            token: token,
            user: user
        });


    } catch (error) {

        console.error(
            "Register error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while creating the account."
        });

    }
}


/* =====================================================
   LOGIN
===================================================== */

export async function loginUser(req, res) {
    try {

        const {
            email,
            password
        } = req.body;


        if (!email || !password) {

            return res.status(400).json({
                success: false,
                message:
                    "Email and password are required."
            });

        }


        const cleanEmail =
            email
                .trim()
                .toLowerCase();


        const user =
            await prisma.user.findUnique({
                where: {
                    email:
                        cleanEmail
                }
            });


        if (!user) {

            return res.status(401).json({
                success: false,
                message:
                    "Invalid email or password."
            });

        }


        if (
            user.accountStatus !==
            "ACTIVE"
        ) {

            return res.status(403).json({
                success: false,
                message:
                    "This account is currently unavailable."
            });

        }


        const passwordMatches =
            await bcrypt.compare(
                password,
                user.passwordHash
            );


        if (!passwordMatches) {

            return res.status(401).json({
                success: false,
                message:
                    "Invalid email or password."
            });

        }


        const updatedUser =
            await prisma.user.update({

                where: {
                    id:
                        user.id
                },

                data: {
                    lastLoginAt:
                        new Date()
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


        const token =
            createToken(
                user.id
            );


        return res.status(200).json({
            success: true,
            message:
                "Login successful.",
            token: token,
            user: updatedUser
        });


    } catch (error) {

        console.error(
            "Login error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while logging in."
        });

    }
}


/* =====================================================
   FORGOT PASSWORD
===================================================== */

export async function forgotPassword(req, res) {
    try {

        const {
            email,
            frontendUrl
        } = req.body;


        if (!email) {

            return res.status(400).json({
                success: false,
                message:
                    "Email is required."
            });

        }


        /*
            Presentation-day proofing: the frontend sends its own
            origin (window.location.origin) so the reset link works
            on whatever network/device is in use, with no .env edit.

            Strictly validated to allow ONLY local targets, so the
            link can never be steered to an attacker's site:
            localhost, 127.0.0.1 or private-range IPv4 + optional port.
        */

        let resetBaseUrl = process.env.FRONTEND_URL;

        if (
            frontendUrl !== undefined &&
            frontendUrl !== null &&
            String(frontendUrl).trim() !== ""
        ) {
            const candidate = String(frontendUrl).trim();

            const localOriginPattern =
                /^http:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d{1,5})?$/;

            if (!localOriginPattern.test(candidate)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid frontend address."
                });
            }

            /*
                Rewrite the host to this server's LAN address while
                keeping the request's port (Live Server's port).

                Result: the emailed link opens on the laptop AND on
                any phone/tablet sharing the network, regardless of
                which device requested it.
            */

            try {
                const originUrl = new URL(candidate);
                const lanIp = getLanIp();

                if (lanIp) {
                    originUrl.hostname = lanIp;
                    resetBaseUrl = originUrl.toString().replace(/\/$/, "");
                } else {
                    resetBaseUrl = candidate;
                }
            } catch (urlError) {
                resetBaseUrl = candidate;
            }
        }


        const cleanEmail =
            email
                .trim()
                .toLowerCase();


        const emailPattern =
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


        if (
            !emailPattern.test(
                cleanEmail
            )
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "Please enter a valid email address."
            });

        }


        /*
            We use the SAME success response for:

            - existing email
            - non-existing email
            - deactivated account

            This prevents people from discovering
            registered GamerHub email addresses.
        */

        const genericMessage =
            "If an active GamerHub account exists for this email, password reset instructions have been sent.";


        const user =
            await prisma.user.findUnique({
                where: {
                    email:
                        cleanEmail
                }
            });


        if (
            !user ||
            user.accountStatus !==
            "ACTIVE"
        ) {

            return res.status(200).json({
                success: true,
                message:
                    genericMessage
            });

        }


        /*
            Delete older reset tokens.

            Only the newest reset request should
            remain valid.
        */

        await prisma.passwordResetToken.deleteMany({
            where: {
                userId:
                    user.id
            }
        });


        /*
            Generate the real secret reset token.
        */

        const resetToken =
            crypto
                .randomBytes(32)
                .toString("hex");


        /*
            Store only its SHA-256 hash in Neon.
        */

        const tokenHash =
            crypto
                .createHash("sha256")
                .update(resetToken)
                .digest("hex");


        /*
            Reset link expires after 15 minutes.
        */

        const expiresAt =
            new Date(
                Date.now() +
                15 * 60 * 1000
            );


        const resetRecord =
            await prisma.passwordResetToken.create({

                data: {
                    tokenHash:
                        tokenHash,

                    expiresAt:
                        expiresAt,

                    userId:
                        user.id
                }

            });


        /*
            Send the REAL reset token through email.

            The raw token is never stored in Neon
            and is no longer printed in the terminal.
        */

        try {

            await sendPasswordResetEmail(
                user.email,
                resetToken,
                resetBaseUrl
            );


            console.log(
                `Password reset email sent successfully for user ID: ${user.id}`
            );


        } catch (emailError) {

            console.error(
                "Password reset email sending failed:",
                emailError.message
            );


            /*
                If Gmail fails, remove the reset
                token record so an unused token is
                not left behind in the database.
            */

            try {

                await prisma.passwordResetToken.delete({
                    where: {
                        id:
                            resetRecord.id
                    }
                });


            } catch (cleanupError) {

                console.error(
                    "Password reset token cleanup failed:",
                    cleanupError.message
                );

            }


            /*
                Still return the generic response.

                This avoids revealing whether the
                email belongs to a GamerHub account.
            */

            return res.status(200).json({
                success: true,
                message:
                    genericMessage
            });

        }


        return res.status(200).json({
            success: true,
            message:
                genericMessage
        });


    } catch (error) {

        console.error(
            "Forgot password error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while processing the password reset request."
        });

    }
}


/* =====================================================
   RESET PASSWORD
===================================================== */

export async function resetPassword(req, res) {
    try {

        const {
            token,
            newPassword
        } = req.body;


        if (!token || !newPassword) {

            return res.status(400).json({
                success: false,
                message:
                    "Reset token and new password are required."
            });

        }


        if (newPassword.length < 8) {

            return res.status(400).json({
                success: false,
                message:
                    "New password must be at least 8 characters long."
            });

        }


        /*
            Hash the token received from the
            reset link.

            We compare this hash with Neon.
        */

        const tokenHash =
            crypto
                .createHash("sha256")
                .update(token)
                .digest("hex");


        const resetRecord =
            await prisma.passwordResetToken.findUnique({

                where: {
                    tokenHash:
                        tokenHash
                },

                include: {
                    user: true
                }

            });


        /*
            Invalid, expired and already-used tokens
            all receive the same response.
        */

        if (!resetRecord) {

            return res.status(400).json({
                success: false,
                message:
                    "This password reset link is invalid or has expired."
            });

        }


        if (resetRecord.usedAt) {

            return res.status(400).json({
                success: false,
                message:
                    "This password reset link is invalid or has expired."
            });

        }


        if (
            resetRecord.expiresAt <=
            new Date()
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "This password reset link is invalid or has expired."
            });

        }


        if (
            resetRecord.user.accountStatus !==
            "ACTIVE"
        ) {

            return res.status(400).json({
                success: false,
                message:
                    "This password reset link is invalid or has expired."
            });

        }


        const newPasswordHash =
            await bcrypt.hash(
                newPassword,
                12
            );


        /*
            Update the password and mark the token
            as used in one Prisma transaction.
        */

        await prisma.$transaction([

            prisma.user.update({

                where: {
                    id:
                        resetRecord.userId
                },

                data: {
                    passwordHash:
                        newPasswordHash
                }

            }),


            prisma.passwordResetToken.update({

                where: {
                    id:
                        resetRecord.id
                },

                data: {
                    usedAt:
                        new Date()
                }

            })

        ]);


        return res.status(200).json({
            success: true,
            message:
                "Password reset successfully. You can now login with your new password."
        });


    } catch (error) {

        console.error(
            "Reset password error:",
            error
        );


        return res.status(500).json({
            success: false,
            message:
                "Something went wrong while resetting the password."
        });

    }
}
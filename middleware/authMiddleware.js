import jwt from "jsonwebtoken";
import prisma from "../lib/prisma.js";

export async function requireAuth(req, res, next) {
    try {
        const authorizationHeader = req.headers.authorization;

        if (!authorizationHeader) {
            return res.status(401).json({
                success: false,
                message: "Authentication token is required."
            });
        }

        const parts = authorizationHeader.split(" ");

        if (parts.length !== 2 || parts[0] !== "Bearer") {
            return res.status(401).json({
                success: false,
                message: "Invalid authentication format."
            });
        }

        const token = parts[1];

        let decodedToken;

        try {
            decodedToken = jwt.verify(
                token,
                process.env.JWT_SECRET
            );
        } catch (error) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired authentication token."
            });
        }

        const user = await prisma.user.findUnique({
            where: {
                id: decodedToken.userId
            },
            select: {
                id: true,
                username: true,
                email: true,
                displayName: true,
                bio: true,
                avatarUrl: true,
                accountStatus: true,
                presenceStatus: true,
                lastSeenAt: true,
                lastLoginAt: true,
                createdAt: true,
                updatedAt: true
            }
        });

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "User account was not found."
            });
        }

        if (user.accountStatus !== "ACTIVE") {
            return res.status(403).json({
                success: false,
                message: "This account is currently unavailable."
            });
        }

        req.user = user;

        next();

    } catch (error) {
        console.error("Authentication middleware error:", error);

        return res.status(500).json({
            success: false,
            message: "Authentication check failed."
        });
    }
}
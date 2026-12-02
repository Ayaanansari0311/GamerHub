import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";

import authRoutes from "./routes/authRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import serverRoutes from "./routes/serverRoutes.js";
import channelRoutes from "./routes/channelRoutes.js";
import roleRoutes from "./routes/roleRoutes.js";
import inviteRoutes from "./routes/inviteRoutes.js";
import categoryRoutes from "./routes/categoryRoutes.js";
import channelPermissionRoutes from "./routes/channelPermissionRoutes.js";
import channelNotificationRoutes from "./routes/channelNotificationRoutes.js";
import messageRoutes from "./routes/messageRoutes.js";
import socialRoutes from "./routes/socialRoutes.js";
import dmRoutes from "./routes/dmRoutes.js";
import communityRoutes from "./routes/communityRoutes.js";
import postRoutes from "./routes/postRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";


const app = express();


const PORT =
    process.env.PORT || 3000;


// ==================================================
// MIDDLEWARE
// ==================================================

app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "1mb" }));

// Generous global cap: polling clients hit the API every
// few seconds, so this only stops floods, not normal use.
const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 3000,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many requests. Slow down and try again shortly."
    }
});

app.use("/api/", globalLimiter);

// Stricter cap for auth endpoints (brute-force protection).
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
        success: false,
        message: "Too many auth attempts. Try again in 15 minutes."
    }
});

app.use("/api/auth/", authLimiter);


// ==================================================
// ROOT TEST ROUTE
// ==================================================

app.get(
    "/",
    (req, res) => {

        res.json({
            success: true,
            message:
                "GamerHub backend is running!"
        });

    }
);


// ==================================================
// API ROUTES
// ==================================================

app.use(
    "/api/auth",
    authRoutes
);

app.use(
    "/api/users",
    userRoutes
);

app.use(
    "/api/servers",
    serverRoutes
);

app.use(
    "/api/channels",
    channelRoutes
);

app.use(
    "/api/roles",
    roleRoutes
);

app.use(
    "/api/invites",
    inviteRoutes
);

app.use(
    "/api/categories",
    categoryRoutes
);

app.use(
    "/api/channel-permissions",
    channelPermissionRoutes
);

app.use(
    "/api/channel-notifications",
    channelNotificationRoutes
);

app.use(
    "/api/messages",
    messageRoutes
);

app.use(
    "/api/social",
    socialRoutes
);

app.use(
    "/api/social/dms",
    dmRoutes
);

app.use(
    "/api/communities",
    communityRoutes
);

app.use(
    "/api/posts",
    postRoutes
);

app.use(
    "/api/notifications",
    notificationRoutes
);


// ==================================================
// 404 + GLOBAL ERROR HANDLERS (no stack traces)
// ==================================================

app.use(
    (req, res) => {
        res.status(404).json({
            success: false,
            message: "Route was not found."
        });
    }
);

// eslint-disable-next-line no-unused-vars
app.use(
    (error, req, res, next) => {
        console.error("Unhandled server error:", error?.message || error);

        if (res.headersSent) {
            return next(error);
        }

        const status = error?.status || 500;

        res.status(status).json({
            success: false,
            message: status === 500
                ? "Something went wrong on the server."
                : error.message
        });
    }
);


// ==================================================
// START SERVER
// ==================================================

app.listen(
    PORT,
    () => {

        console.log(
            `GamerHub server running on http://localhost:${PORT}`
        );

    }
);
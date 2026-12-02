import prisma from "../lib/prisma.js";


// ==================================================
// SHARED HELPERS (duplicated small to avoid cycles)
// ==================================================

const publicUserSelect = {
    id: true,
    username: true,
    displayName: true,
    avatarUrl: true,
    bio: true,
    accountStatus: true,
    presenceStatus: true,
    lastSeenAt: true,
    createdAt: true
};


function orderPair(a, b) {
    return a < b ? [a, b] : [b, a];
}


function effectivePresence(user) {
    if (!user) {
        return "OFFLINE";
    }

    if (user.presenceStatus === "AWAY") {
        return "AWAY";
    }

    if (!user.lastSeenAt) {
        return "OFFLINE";
    }

    if (Date.now() - new Date(user.lastSeenAt).getTime() > 5 * 60 * 1000) {
        return "OFFLINE";
    }

    return "ONLINE";
}


function withPresence(user) {
    if (!user) {
        return user;
    }

    return {
        ...user,
        effectiveStatus: effectivePresence(user)
    };
}


async function isBlockedEitherWay(a, b) {
    const block = await prisma.block.findFirst({
        where: {
            OR: [
                { blockerId: a, blockedId: b },
                { blockerId: b, blockedId: a }
            ]
        },
        select: {
            id: true
        }
    });

    return Boolean(block);
}


async function getFriendIds(userId) {
    const rows = await prisma.friendship.findMany({
        where: {
            OR: [
                { user1Id: userId },
                { user2Id: userId }
            ]
        },
        select: {
            user1Id: true,
            user2Id: true
        },
        take: 1000
    });

    return rows.map(r =>
        r.user1Id === userId ? r.user2Id : r.user1Id
    );
}


async function getServerIds(userId) {
    const rows = await prisma.serverMember.findMany({
        where: {
            userId
        },
        select: {
            serverId: true
        },
        take: 500
    });

    return rows.map(r => r.serverId);
}


async function getGameIds(userId) {
    const rows = await prisma.userGame.findMany({
        where: {
            userId
        },
        select: {
            gameId: true
        },
        take: 200
    });

    return rows.map(r => r.gameId);
}


function slugify(name) {
    return String(name)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .substring(0, 100);
}


function parsePagination(query, defLimit = 20, maxLimit = 50) {
    let page = Number(query.page || 1);
    let limit = Number(query.limit || defLimit);

    if (!Number.isInteger(page) || page < 1) {
        page = 1;
    }

    if (!Number.isInteger(limit) || limit < 1) {
        limit = defLimit;
    }

    if (limit > maxLimit) {
        limit = maxLimit;
    }

    return {
        page,
        limit,
        skip: (page - 1) * limit
    };
}


// ==================================================
// MY GAMES + ADD / REMOVE
// ==================================================

export async function getMyGames(req, res) {
    try {
        const rows = await prisma.userGame.findMany({
            where: {
                userId: req.user.id
            },
            orderBy: {
                createdAt: "desc"
            },
            include: {
                game: true
            }
        });

        return res.status(200).json({
            success: true,
            games: rows.map(r => r.game)
        });

    } catch (error) {
        console.error("Get my games error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading games."
        });
    }
}


export async function addGameToProfile(req, res) {
    try {
        const { name, iconUrl } = req.body;

        if (!name || String(name).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Game name is required."
            });
        }

        const cleanName = String(name).trim().substring(0, 100);

        if (cleanName.length < 2) {
            return res.status(400).json({
                success: false,
                message: "Game name must be at least 2 characters."
            });
        }

        const slug = slugify(cleanName);

        if (!slug) {
            return res.status(400).json({
                success: false,
                message: "Invalid game name."
            });
        }

        let game = await prisma.game.findUnique({
            where: {
                slug
            }
        });

        if (!game) {
            game = await prisma.game.create({
                data: {
                    name: cleanName,
                    slug,
                    iconUrl:
                        iconUrl && String(iconUrl).trim()
                            ? String(iconUrl).trim().substring(0, 2048)
                            : null
                }
            });
        }

        const existing = await prisma.userGame.findUnique({
            where: {
                userId_gameId: {
                    userId: req.user.id,
                    gameId: game.id
                }
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "This game is already on your profile."
            });
        }

        await prisma.userGame.create({
            data: {
                userId: req.user.id,
                gameId: game.id
            }
        });

        return res.status(201).json({
            success: true,
            message: "Game added to your profile.",
            game
        });

    } catch (error) {
        console.error("Add game error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while adding the game."
        });
    }
}


export async function removeGameFromProfile(req, res) {
    try {
        const { gameId } = req.params;

        const link = await prisma.userGame.findUnique({
            where: {
                userId_gameId: {
                    userId: req.user.id,
                    gameId
                }
            }
        });

        if (!link) {
            return res.status(404).json({
                success: false,
                message: "Game was not found on your profile."
            });
        }

        await prisma.userGame.delete({
            where: {
                id: link.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "Game removed from your profile."
        });

    } catch (error) {
        console.error("Remove game error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while removing the game."
        });
    }
}


export async function getUserGames(req, res) {
    try {
        const { userId } = req.params;

        const user = await prisma.user.findUnique({
            where: {
                id: userId
            },
            select: {
                id: true,
                accountStatus: true
            }
        });

        if (!user || user.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (
            userId !== req.user.id &&
            await isBlockedEitherWay(req.user.id, userId)
        ) {
            return res.status(403).json({
                success: false,
                message: "You cannot view this user's games."
            });
        }

        const rows = await prisma.userGame.findMany({
            where: {
                userId
            },
            orderBy: {
                createdAt: "desc"
            },
            include: {
                game: true
            }
        });

        return res.status(200).json({
            success: true,
            games: rows.map(r => r.game)
        });

    } catch (error) {
        console.error("Get user games error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading games."
        });
    }
}


// ==================================================
// PUBLIC PROFILE WITH COUNTS + STATUS
// ==================================================

export async function getSocialProfile(req, res) {
    try {
        const { userId } = req.params;

        const user = await prisma.user.findUnique({
            where: {
                id: userId
            },
            select: publicUserSelect
        });

        if (!user || user.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        const blocked = userId !== req.user.id &&
            await isBlockedEitherWay(req.user.id, userId);

        if (blocked) {
            return res.status(403).json({
                success: false,
                message: "You cannot view this user's profile."
            });
        }

        const [friendCount, followerCount, followingCount, isFriend, isFollowing, mutualServersCount, mutualGamesCount] =
            await Promise.all([
                prisma.friendship.count({
                    where: {
                        OR: [
                            { user1Id: userId },
                            { user2Id: userId }
                        ]
                    }
                }),
                prisma.follow.count({
                    where: {
                        followingId: userId
                    }
                }),
                prisma.follow.count({
                    where: {
                        followerId: userId
                    }
                }),
                (async () => {
                    if (userId === req.user.id) {
                        return false;
                    }

                    const [low, high] = orderPair(req.user.id, userId);
                    const row = await prisma.friendship.findUnique({
                        where: {
                            user1Id_user2Id: {
                                user1Id: low,
                                user2Id: high
                            }
                        },
                        select: {
                            id: true
                        }
                    });

                    return Boolean(row);
                })(),
                prisma.follow.findUnique({
                    where: {
                        followerId_followingId: {
                            followerId: req.user.id,
                            followingId: userId
                        }
                    },
                    select: {
                        id: true
                    }
                }).then(Boolean),
                (async () => {
                    if (userId === req.user.id) {
                        return 0;
                    }

                    const [mine, theirs] = await Promise.all([
                        getServerIds(req.user.id),
                        getServerIds(userId)
                    ]);

                    const mineSet = new Set(mine);
                    return theirs.filter(id => mineSet.has(id)).length;
                })(),
                (async () => {
                    if (userId === req.user.id) {
                        return 0;
                    }

                    const [mine, theirs] = await Promise.all([
                        getGameIds(req.user.id),
                        getGameIds(userId)
                    ]);

                    const mineSet = new Set(mine);
                    return theirs.filter(id => mineSet.has(id)).length;
                })()
            ]);

        return res.status(200).json({
            success: true,
            user: withPresence(user),
            counts: {
                friends: friendCount,
                followers: followerCount,
                following: followingCount
            },
            isFriend,
            isFollowing,
            mutualServersCount,
            mutualGamesCount
        });

    } catch (error) {
        console.error("Get social profile error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading the profile."
        });
    }
}


// ==================================================
// MUTUAL SERVERS / GAMES
// ==================================================

export async function getMutualServers(req, res) {
    try {
        const { userId } = req.params;

        const user = await prisma.user.findUnique({
            where: {
                id: userId
            },
            select: {
                id: true,
                accountStatus: true
            }
        });

        if (!user || user.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (
            userId !== req.user.id &&
            await isBlockedEitherWay(req.user.id, userId)
        ) {
            return res.status(403).json({
                success: false,
                message: "You cannot view mutual servers with this user."
            });
        }

        const [mine, theirs] = await Promise.all([
            getServerIds(req.user.id),
            getServerIds(userId)
        ]);

        const mineSet = new Set(mine);
        const mutualIds = theirs.filter(id => mineSet.has(id));

        if (mutualIds.length === 0) {
            return res.status(200).json({
                success: true,
                servers: []
            });
        }

        const servers = await prisma.server.findMany({
            where: {
                id: {
                    in: mutualIds
                }
            },
            select: {
                id: true,
                name: true,
                iconUrl: true
            }
        });

        return res.status(200).json({
            success: true,
            servers
        });

    } catch (error) {
        console.error("Get mutual servers error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading mutual servers."
        });
    }
}


export async function getMutualGames(req, res) {
    try {
        const { userId } = req.params;

        const user = await prisma.user.findUnique({
            where: {
                id: userId
            },
            select: {
                id: true,
                accountStatus: true
            }
        });

        if (!user || user.accountStatus !== "ACTIVE") {
            return res.status(404).json({
                success: false,
                message: "User was not found."
            });
        }

        if (
            userId !== req.user.id &&
            await isBlockedEitherWay(req.user.id, userId)
        ) {
            return res.status(403).json({
                success: false,
                message: "You cannot view mutual games with this user."
            });
        }

        const [mine, theirs] = await Promise.all([
            getGameIds(req.user.id),
            getGameIds(userId)
        ]);

        const mineSet = new Set(mine);
        const mutualIds = theirs.filter(id => mineSet.has(id));

        if (mutualIds.length === 0) {
            return res.status(200).json({
                success: true,
                games: []
            });
        }

        const games = await prisma.game.findMany({
            where: {
                id: {
                    in: mutualIds
                }
            }
        });

        return res.status(200).json({
            success: true,
            games
        });

    } catch (error) {
        console.error("Get mutual games error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading mutual games."
        });
    }
}


// ==================================================
// RECENTLY MET + RECENTLY PLAYED
// ==================================================

export async function getRecentlyMet(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        const [rows, total] = await Promise.all([
            prisma.socialEncounter.findMany({
                where: {
                    userId: req.user.id
                },
                orderBy: {
                    lastMetAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    otherUser: {
                        select: publicUserSelect
                    },
                    server: {
                        select: {
                            id: true,
                            name: true,
                            iconUrl: true
                        }
                    }
                }
            }),
            prisma.socialEncounter.count({
                where: {
                    userId: req.user.id
                }
            })
        ]);

        return res.status(200).json({
            success: true,
            players: rows.map(r => ({
                ...r,
                otherUser: withPresence(r.otherUser)
            })),
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get recently met error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading recently met players."
        });
    }
}


export async function getRecentlyPlayed(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        // Recently played = encounters enriched with mutual context.
        const [rows, total] = await Promise.all([
            prisma.socialEncounter.findMany({
                where: {
                    userId: req.user.id
                },
                orderBy: {
                    lastMetAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    otherUser: {
                        select: publicUserSelect
                    },
                    server: {
                        select: {
                            id: true,
                            name: true
                        }
                    }
                }
            }),
            prisma.socialEncounter.count({
                where: {
                    userId: req.user.id
                }
            })
        ]);

        const [myServers, myGames] = await Promise.all([
            getServerIds(req.user.id),
            getGameIds(req.user.id)
        ]);

        const myServerSet = new Set(myServers);
        const myGameSet = new Set(myGames);

        const enriched = await Promise.all(
            rows.map(async (row) => {
                const [theirServers, theirGames] = await Promise.all([
                    getServerIds(row.otherUserId),
                    getGameIds(row.otherUserId)
                ]);

                return {
                    ...row,
                    otherUser: withPresence(row.otherUser),
                    mutualServersCount: theirServers.filter(id => myServerSet.has(id)).length,
                    mutualGamesCount: theirGames.filter(id => myGameSet.has(id)).length
                };
            })
        );

        return res.status(200).json({
            success: true,
            players: enriched,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get recently played error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading recently played players."
        });
    }
}


// ==================================================
// SUGGESTED FRIENDS (deterministic, explainable)
// Score = 3*mutualFriends + 2*mutualServers + 2*mutualGames
// ==================================================

export async function getSuggestedFriends(req, res) {
    try {
        let limit = Number(req.query.limit || 10);

        if (!Number.isInteger(limit) || limit < 1) {
            limit = 10;
        }

        if (limit > 25) {
            limit = 25;
        }

        const myFriendIds = await getFriendIds(req.user.id);
        const myFriendSet = new Set(myFriendIds);

        const [myServers, myGames] = await Promise.all([
            getServerIds(req.user.id),
            getGameIds(req.user.id)
        ]);

        const myServerSet = new Set(myServers);
        const myGameSet = new Set(myGames);

        // Candidate pool: members of my servers (capped) + friends-of-friends.
        const serverMembers = myServers.length > 0
            ? await prisma.serverMember.findMany({
                where: {
                    serverId: {
                        in: myServers.slice(0, 20)
                    },
                    NOT: {
                        userId: req.user.id
                    }
                },
                select: {
                    userId: true
                },
                take: 200
            })
            : [];

        const friendOfFriends = myFriendIds.length > 0
            ? await prisma.friendship.findMany({
                where: {
                    OR: [
                        { user1Id: { in: myFriendIds.slice(0, 50) } },
                        { user2Id: { in: myFriendIds.slice(0, 50) } }
                    ]
                },
                select: {
                    user1Id: true,
                    user2Id: true
                },
                take: 300
            })
            : [];

        const candidateIds = new Set();

        for (const m of serverMembers) {
            candidateIds.add(m.userId);
        }

        for (const f of friendOfFriends) {
            candidateIds.add(f.user1Id);
            candidateIds.add(f.user2Id);
        }

        candidateIds.delete(req.user.id);
        for (const id of myFriendSet) {
            candidateIds.delete(id);
        }

        if (candidateIds.size === 0) {
            return res.status(200).json({
                success: true,
                suggestions: []
            });
        }

        const candidates = [...candidateIds].slice(0, 60);

        const [users, blocks, pendingOut, pendingIn] = await Promise.all([
            prisma.user.findMany({
                where: {
                    id: {
                        in: candidates
                    },
                    accountStatus: "ACTIVE"
                },
                select: publicUserSelect,
                take: 60
            }),
            prisma.block.findMany({
                where: {
                    OR: [
                        {
                            blockerId: req.user.id,
                            blockedId: {
                                in: candidates
                            }
                        },
                        {
                            blockerId: {
                                in: candidates
                            },
                            blockedId: req.user.id
                        }
                    ]
                },
                select: {
                    blockerId: true,
                    blockedId: true
                }
            }),
            prisma.friendRequest.findMany({
                where: {
                    senderId: req.user.id,
                    receiverId: {
                        in: candidates
                    },
                    status: "PENDING"
                },
                select: {
                    receiverId: true
                }
            }),
            prisma.friendRequest.findMany({
                where: {
                    senderId: {
                        in: candidates
                    },
                    receiverId: req.user.id,
                    status: "PENDING"
                },
                select: {
                    senderId: true
                }
            })
        ]);

        const blockedIds = new Set();
        for (const b of blocks) {
            blockedIds.add(
                b.blockerId === req.user.id ? b.blockedId : b.blockerId
            );
        }

        const pendingIds = new Set([
            ...pendingOut.map(r => r.receiverId),
            ...pendingIn.map(r => r.senderId)
        ]);

        const eligible = users.filter(
            u => !blockedIds.has(u.id) && !pendingIds.has(u.id)
        );

        const scored = await Promise.all(
            eligible.map(async (user) => {
                const [theirFriends, theirServers, theirGames] = await Promise.all([
                    getFriendIds(user.id),
                    getServerIds(user.id),
                    getGameIds(user.id)
                ]);

                const mutualFriends = theirFriends.filter(id => myFriendSet.has(id));
                const mutualServers = theirServers.filter(id => myServerSet.has(id));
                const mutualGames = theirGames.filter(id => myGameSet.has(id));

                const score =
                    mutualFriends.length * 3 +
                    mutualServers.length * 2 +
                    mutualGames.length * 2;

                const reasons = [];

                if (mutualFriends.length > 0) {
                    reasons.push(
                        `${mutualFriends.length} mutual friend${mutualFriends.length === 1 ? "" : "s"}`
                    );
                }

                if (mutualServers.length > 0) {
                    reasons.push(
                        `${mutualServers.length} mutual server${mutualServers.length === 1 ? "" : "s"}`
                    );
                }

                if (mutualGames.length > 0) {
                    const gameRows = await prisma.game.findMany({
                        where: {
                            id: {
                                in: mutualGames.slice(0, 2)
                            }
                        },
                        select: {
                            name: true
                        }
                    });

                    if (gameRows.length > 0) {
                        reasons.push(
                            `Both play ${gameRows.map(g => g.name).join(", ")}`
                        );
                    } else {
                        reasons.push(
                            `${mutualGames.length} mutual game${mutualGames.length === 1 ? "" : "s"}`
                        );
                    }
                }

                return {
                    user: withPresence(user),
                    score,
                    mutualFriendsCount: mutualFriends.length,
                    mutualServersCount: mutualServers.length,
                    mutualGamesCount: mutualGames.length,
                    reasons
                };
            })
        );

        const ranked = scored
            .filter(s => s.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);

        return res.status(200).json({
            success: true,
            suggestions: ranked
        });

    } catch (error) {
        console.error("Get suggested friends error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading suggested friends."
        });
    }
}


// ==================================================
// CLOSE FRIEND GROUPS
// ==================================================

export async function createFriendGroup(req, res) {
    try {
        const { name } = req.body;

        if (!name || String(name).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Group name is required."
            });
        }

        const cleanName = String(name).trim().substring(0, 100);

        const existing = await prisma.closeFriendGroup.findUnique({
            where: {
                ownerId_name: {
                    ownerId: req.user.id,
                    name: cleanName
                }
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "You already have a group with this name."
            });
        }

        const group = await prisma.closeFriendGroup.create({
            data: {
                name: cleanName,
                ownerId: req.user.id
            },
            include: {
                _count: {
                    select: {
                        members: true
                    }
                }
            }
        });

        return res.status(201).json({
            success: true,
            message: "Friend group created successfully.",
            group
        });

    } catch (error) {
        console.error("Create friend group error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while creating the group."
        });
    }
}


export async function getFriendGroups(req, res) {
    try {
        const groups = await prisma.closeFriendGroup.findMany({
            where: {
                ownerId: req.user.id
            },
            orderBy: {
                createdAt: "desc"
            },
            include: {
                members: {
                    include: {
                        user: {
                            select: publicUserSelect
                        }
                    }
                },
                _count: {
                    select: {
                        members: true
                    }
                }
            }
        });

        return res.status(200).json({
            success: true,
            groups: groups.map(g => ({
                ...g,
                members: g.members.map(m => withPresence(m.user))
            }))
        });

    } catch (error) {
        console.error("Get friend groups error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading friend groups."
        });
    }
}


export async function updateFriendGroup(req, res) {
    try {
        const { groupId } = req.params;
        const { name } = req.body;

        const group = await prisma.closeFriendGroup.findFirst({
            where: {
                id: groupId,
                ownerId: req.user.id
            }
        });

        if (!group) {
            return res.status(404).json({
                success: false,
                message: "Friend group was not found."
            });
        }

        if (!name || String(name).trim().length === 0) {
            return res.status(400).json({
                success: false,
                message: "Group name is required."
            });
        }

        const cleanName = String(name).trim().substring(0, 100);

        const duplicate = await prisma.closeFriendGroup.findFirst({
            where: {
                ownerId: req.user.id,
                name: cleanName,
                NOT: {
                    id: groupId
                }
            }
        });

        if (duplicate) {
            return res.status(409).json({
                success: false,
                message: "You already have a group with this name."
            });
        }

        const updated = await prisma.closeFriendGroup.update({
            where: {
                id: groupId
            },
            data: {
                name: cleanName
            }
        });

        return res.status(200).json({
            success: true,
            message: "Friend group updated successfully.",
            group: updated
        });

    } catch (error) {
        console.error("Update friend group error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating the group."
        });
    }
}


export async function deleteFriendGroup(req, res) {
    try {
        const { groupId } = req.params;

        const group = await prisma.closeFriendGroup.findFirst({
            where: {
                id: groupId,
                ownerId: req.user.id
            }
        });

        if (!group) {
            return res.status(404).json({
                success: false,
                message: "Friend group was not found."
            });
        }

        await prisma.closeFriendGroup.delete({
            where: {
                id: groupId
            }
        });

        return res.status(200).json({
            success: true,
            message: "Friend group deleted successfully."
        });

    } catch (error) {
        console.error("Delete friend group error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while deleting the group."
        });
    }
}


export async function addGroupMember(req, res) {
    try {
        const { groupId } = req.params;
        const { userId } = req.body;

        if (!userId) {
            return res.status(400).json({
                success: false,
                message: "User ID is required."
            });
        }

        const group = await prisma.closeFriendGroup.findFirst({
            where: {
                id: groupId,
                ownerId: req.user.id
            }
        });

        if (!group) {
            return res.status(404).json({
                success: false,
                message: "Friend group was not found."
            });
        }

        // Only friends can be organized into groups.
        const [low, high] = orderPair(req.user.id, userId);
        const friendship = await prisma.friendship.findUnique({
            where: {
                user1Id_user2Id: {
                    user1Id: low,
                    user2Id: high
                }
            }
        });

        if (!friendship) {
            return res.status(400).json({
                success: false,
                message: "Only friends can be added to a group."
            });
        }

        const existing = await prisma.closeFriendGroupMember.findUnique({
            where: {
                groupId_userId: {
                    groupId,
                    userId
                }
            }
        });

        if (existing) {
            return res.status(409).json({
                success: false,
                message: "This friend is already in the group."
            });
        }

        const member = await prisma.closeFriendGroupMember.create({
            data: {
                groupId,
                userId
            },
            include: {
                user: {
                    select: publicUserSelect
                }
            }
        });

        return res.status(201).json({
            success: true,
            message: "Friend added to group successfully.",
            member: {
                ...member,
                user: withPresence(member.user)
            }
        });

    } catch (error) {
        console.error("Add group member error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while adding the friend."
        });
    }
}


export async function removeGroupMember(req, res) {
    try {
        const { groupId, userId } = req.params;

        const group = await prisma.closeFriendGroup.findFirst({
            where: {
                id: groupId,
                ownerId: req.user.id
            }
        });

        if (!group) {
            return res.status(404).json({
                success: false,
                message: "Friend group was not found."
            });
        }

        const member = await prisma.closeFriendGroupMember.findUnique({
            where: {
                groupId_userId: {
                    groupId,
                    userId
                }
            }
        });

        if (!member) {
            return res.status(404).json({
                success: false,
                message: "Friend was not found in this group."
            });
        }

        await prisma.closeFriendGroupMember.delete({
            where: {
                id: member.id
            }
        });

        return res.status(200).json({
            success: true,
            message: "Friend removed from group successfully."
        });

    } catch (error) {
        console.error("Remove group member error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while removing the friend."
        });
    }
}


// ==================================================
// FRIEND ACTIVITY FEED (friends + self, privacy-safe)
// ==================================================

export async function getActivityFeed(req, res) {
    try {
        const { page, limit, skip } = parsePagination(req.query);

        const friendIds = await getFriendIds(req.user.id);
        const visibleIds = [req.user.id, ...friendIds];

        const [rows, total] = await Promise.all([
            prisma.userActivity.findMany({
                where: {
                    userId: {
                        in: visibleIds
                    }
                },
                orderBy: {
                    createdAt: "desc"
                },
                skip,
                take: limit,
                include: {
                    user: {
                        select: publicUserSelect
                    }
                }
            }),
            prisma.userActivity.count({
                where: {
                    userId: {
                        in: visibleIds
                    }
                }
            })
        ]);

        // Enrich server activities only if viewer shares the server.
        const myServerIds = new Set(await getServerIds(req.user.id));

        const enriched = await Promise.all(
            rows.map(async (activity) => {
                let detail = null;

                if (
                    activity.type === "JOINED_SERVER" &&
                    activity.entityType === "SERVER" &&
                    activity.entityId
                ) {
                    if (myServerIds.has(activity.entityId)) {
                        const server = await prisma.server.findUnique({
                            where: {
                                id: activity.entityId
                            },
                            select: {
                                id: true,
                                name: true,
                                iconUrl: true
                            }
                        });

                        detail = server
                            ? {
                                server
                            }
                            : null;
                    } else {
                        // Hide private server names from non-members.
                        detail = null;
                    }
                }

                if (
                    (activity.type === "MADE_FRIEND" ||
                        activity.type === "FOLLOWED_USER") &&
                    activity.entityId
                ) {
                    const other = await prisma.user.findUnique({
                        where: {
                            id: activity.entityId
                        },
                        select: publicUserSelect
                    });

                    if (other && other.accountStatus === "ACTIVE") {
                        detail = {
                            user: withPresence(other)
                        };
                    }
                }

                return {
                    ...activity,
                    user: withPresence(activity.user),
                    detail
                };
            })
        );

        return res.status(200).json({
            success: true,
            activities: enriched,
            page,
            limit,
            total,
            hasMore: skip + rows.length < total
        });

    } catch (error) {
        console.error("Get activity feed error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while loading the activity feed."
        });
    }
}

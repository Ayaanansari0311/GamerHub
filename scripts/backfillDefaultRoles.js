import prisma from "../lib/prisma.js";

async function backfillDefaultRoles() {

    console.log(
        "Starting default Member role backfill..."
    );

    const servers =
        await prisma.server.findMany({
            include: {
                members: true,
                roles: true
            }
        });

    for (const server of servers) {

        let defaultRole =
            server.roles.find(
                role => role.isDefault
            );

        if (!defaultRole) {

            defaultRole =
                await prisma.role.create({
                    data: {
                        name: "Member",
                        permissions: [],
                        position: 0,
                        isDefault: true,
                        serverId: server.id
                    }
                });

            console.log(
                `Created Member role for: ${server.name}`
            );

        } else {

            console.log(
                `Member role already exists for: ${server.name}`
            );

        }

        for (const member of server.members) {

            await prisma.serverMemberRole.upsert({
                where: {
                    memberId_roleId: {
                        memberId: member.id,
                        roleId: defaultRole.id
                    }
                },

                update: {},

                create: {
                    memberId: member.id,
                    roleId: defaultRole.id
                }
            });

        }

        console.log(
            `Assigned Member role to ${server.members.length} member(s) in ${server.name}`
        );

    }

    console.log(
        "Default Member role backfill completed successfully."
    );

}

backfillDefaultRoles()
    .catch(
        error => {

            console.error(
                "Backfill failed:",
                error
            );

            process.exitCode = 1;

        }
    )
    .finally(
        async () => {

            await prisma.$disconnect();

        }
    );
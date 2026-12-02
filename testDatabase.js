import prisma from "./lib/prisma.js";

async function testDatabaseConnection() {
    try {
        const userCount = await prisma.user.count();

        console.log("Database connection successful!");
        console.log(`Users currently in database: ${userCount}`);
    } catch (error) {
        console.error("Database connection failed!");
        console.error(error.message);
    } finally {
        await prisma.$disconnect();
    }
}

testDatabaseConnection();
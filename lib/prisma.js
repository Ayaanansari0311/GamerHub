import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
    throw new Error("DATABASE_URL is missing from the .env file.");
}

const adapter = new PrismaPg({
    connectionString: connectionString
});

const prisma = new PrismaClient({
    adapter: adapter
});

export default prisma;